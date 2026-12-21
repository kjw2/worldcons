import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { NEURIS_RECOVERY_MANIFEST, NEURIS_VERIFIED_RECOVERY_JOB } from "../../../lib/ops/watchdog-staged";
import { sha256Canonical } from "../../../lib/cloudflare/e2e/contracts";
import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { readDiscoverySnapshot } from "../../../lib/cloudflare/ingest-stages/discovery-coverage";
import { getIngestStageJobById } from "../../../lib/cloudflare/ingest-stages/repository";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";
import { NEURIS_POLICY, neurisDailyWindow, parseNeurisSearchPage } from "./neuris-bverfg";
import { archivedWebsiteOwner } from "./neuris-archived-website";
import { NEURIS_ARCHIVE_RECHECK } from "./neuris-bverfg-stage";
import { verifyNeurisDelayComplaintAlias } from "./neuris-vz-identity";
import { normalizeNativeSourceText, verifyBverfgOfficialText } from "./native-crawler";
import { suspectNeurisDissentHeadingOnly } from "./neuris-source-integrity";
import {
  BVERFG_SOURCE, NEURIS_PROCESSING_POLICY, compareNeurisCore, compareNeurisInventory, neurisIdentityDocketKeys,
  readBverfgCoreIdentities, readNeurisAcquisitionArtifact, readNeurisNormalized, verifyArchivedNeuris,
} from "./neuris-bverfg-stage";

export const NEURIS_CORE_POLICY = "bverfg-neuris-core-private-v1";
export const NEURIS_METADATA_ADMISSION_POLICY = "bverfg-neuris-technical-metadata-v1";
type TechnicalAdmission = { evidenceHash: string; workflowInstanceId?: string; automationJobId?: string };
type Lineage = Awaited<ReturnType<typeof verifyArchivedNeuris>>["lineage"];
export type NeurisBindings = { coreDb: D1RuntimeDatabase; ingestDb: D1RuntimeDatabase; bucket: IngestStageRawBucket };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("neuris.invalid_artifact");
  return value as Record<string, unknown>;
}

async function verifyDiscovery({ ingestDb, bucket }: NeurisBindings, evidence: Lineage, candidateId: string) {
  const crawl = await getIngestStageJobById(ingestDb, evidence.crawlJobId);
  if (!crawl) throw Error("neuris.invalid_discovery_lineage");
  const items = await e2eRows(ingestDb, `SELECT i.job_id,d.result_ref,d.source_version
    FROM ingest_discovery_items_v1 i JOIN ingest_stage_jobs d ON d.id=i.job_id
    WHERE i.candidate_id=? AND i.snapshot_hash=? AND i.artifact_ref=? AND i.canonical_url=?
      AND (i.source_version=? OR i.crawl_job_id=?) AND i.status='reserved'
      AND d.stage='discovery' AND d.status='succeeded' AND d.source_key=?
    ORDER BY (i.crawl_job_id=?) DESC,d.completed_at,d.id LIMIT 1`,
    candidateId, crawl.content_hash, crawl.payload_ref, evidence.canonicalUrl,
    crawl.source_version, crawl.id, BVERFG_SOURCE, crawl.id);
  const discovery = items[0];
  if (!discovery) throw Error("neuris.invalid_discovery_lineage");
  const discoveryJobId = String(discovery.job_id);
  const snapshot = await readDiscoverySnapshot(ingestDb, bucket, discoveryJobId);
  const item = snapshot?.items.find(item => item.candidateId === candidateId && item.snapshotHash === crawl.content_hash);
  const manifestRef = snapshot?.scope.evidenceRef;
  // The verified 2026-12-01 recovery predates explicit coverage markers.
  // Admit only that immutable manifest and exact recovery job, then verify
  // the complete original page inventory below just as for new snapshots.
  const firstRecovery = discoveryJobId === NEURIS_VERIFIED_RECOVERY_JOB
    && discovery.source_version === "operator-neuris-transport-recovery-v1:2026-12-01"
    && manifestRef === NEURIS_RECOVERY_MANIFEST
    && discovery.result_ref === manifestRef && snapshot?.scope.coverage === undefined;
  const explicitCoverage = snapshot?.scope.coverage === "api-window" && discovery.result_ref === `neuris:api-window:${manifestRef}`;
  if (!item || await sha256Canonical(item.candidate) !== crawl.content_hash ||
      item.artifactRef !== crawl.payload_ref || !manifestRef ||
      (!explicitCoverage && !firstRecovery)) throw Error("neuris.invalid_discovery_lineage");
  const inventory = await verifyNeurisInventory(bucket, discoveryJobId, manifestRef, String(discovery.source_version).split(":").at(-1) ?? "");
  const identity = inventory.find(row => row.documentNumber === evidence.identity.documentNumber);
  if (!identity || await sha256Canonical(identity) !== await sha256Canonical(evidence.identity)) {
    throw Error("neuris.invalid_discovery_inventory");
  }
  return { discoveryJobId, manifestRef, inventoryConflicts: compareNeurisInventory(identity, inventory) };
}

export async function verifyNeurisInventory(bucket: IngestStageRawBucket, discoveryJobId: string, manifestRef: string, day: string) {
  const manifest = record(await readNeurisAcquisitionArtifact(bucket, "manifest", manifestRef));
  const window = neurisDailyWindow(day);
  if (manifest.policy !== NEURIS_POLICY || manifest.jobId !== discoveryJobId || manifest.mode !== "primary" ||
      manifest.inventoryComplete !== true || await sha256Canonical(manifest.window) !== await sha256Canonical(window) ||
      !Array.isArray(manifest.pageRefs) || manifest.pageRefs.length < 1 || manifest.pageRefs.length > 4) {
    throw Error("neuris.invalid_discovery_manifest");
  }
  const inventory = [];
  let previous: ReturnType<typeof parseNeurisSearchPage> | undefined;
  for (const [index, ref] of manifest.pageRefs.entries()) {
    if (typeof ref !== "string" || (previous && !previous.more)) throw Error("neuris.invalid_discovery_pages");
    previous = parseNeurisSearchPage(await readNeurisAcquisitionArtifact(bucket, "page", ref), window, index, 50, previous);
    inventory.push(...previous.rows);
  }
  if (!previous || previous.more || previous.total !== manifest.total || inventory.length !== manifest.total) {
    throw Error("neuris.invalid_discovery_inventory");
  }
  return inventory;
}

async function coreEpoch(db: D1RuntimeDatabase) {
  const [row] = await e2eRows(db, "SELECT revision FROM bverfg_identity_epoch_v1 WHERE singleton=1");
  if (!Number.isSafeInteger(row?.revision)) throw Error("neuris.identity_guard_unavailable");
  return Number(row.revision);
}

function approvalFor(value: unknown, evidenceHash: string, completedAt: string | null, now: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("neuris.invalid_private_approval");
  const approval = value as Record<string, unknown>;
  const { policy, scope, decision, operatorId, reviewRef, reason, reviewedAt, expiresAt, piiReviewed, dataSafetyReviewed } = approval;
  const validDate = (value: unknown): value is string => typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
  const validText = (value: unknown, max: number): value is string => typeof value === "string" &&
    value === value.trim() && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
  if (policy !== NEURIS_CORE_POLICY || scope !== "private_core" || decision !== "approve" ||
      approval.evidenceHash !== evidenceHash || piiReviewed !== true || dataSafetyReviewed !== true ||
      !validText(operatorId, 160) || !validText(reviewRef, 500) || !validText(reason, 1000) ||
      !validDate(reviewedAt) || !validDate(expiresAt) || !validDate(completedAt) || !validDate(now) ||
      Date.parse(reviewedAt) < Date.parse(completedAt) || Date.parse(reviewedAt) > Date.parse(now) ||
      Date.parse(expiresAt) <= Date.parse(now)) throw Error("neuris.invalid_private_approval");
  return { policy, scope, decision, operatorId, reviewRef, reason, reviewedAt, expiresAt, piiReviewed, dataSafetyReviewed, evidenceHash };
}

export async function runNeurisCorePromotion(
  bindings: NeurisBindings, jobId: string, now: string, options: { approval?: unknown; privateEnabled?: boolean; technicalAdmission?: TechnicalAdmission; forDownstream?: boolean } = {},
) {
  const { coreDb, ingestDb, bucket } = bindings;
  const job = await getIngestStageJobById(ingestDb, jobId);
  if (!job || job.stage !== "normalize" || job.status !== "succeeded" || !job.result_ref) {
    throw Error("neuris.invalid_successful_normalize_job");
  }
  const normalized = record(await readNeurisNormalized(bucket, job.result_ref));
  const checkedArchive = await verifyArchivedNeuris({ job, ingestDb }, bucket);
  const { lineage, body, bodySha256, reviewReasons, receiptCoreStatus, receiptCoreArticleIds, rawDetail, verifiedHtml, shortForm } = checkedArchive;
  for (const [key, value] of Object.entries(lineage)) {
    if (!Object.hasOwn(normalized, key) || await sha256Canonical(normalized[key]) !== await sha256Canonical(value)) {
      throw Error("neuris.invalid_normalized_lineage");
    }
  }
  const discovery = await verifyDiscovery(bindings, lineage, job.article_id);
  const archivedCore = record(normalized.core);
  const historicalCoreConflict = archivedCore.status === "review";
  const expectedReasons = [...reviewReasons, ...(historicalCoreConflict ? ["core_identity_conflict"] : [])];
  const expectedState = expectedReasons.length ? "needs_review" : archivedCore.status === "existing" ? "existing_owner" : "held_for_approval";
  if (!["review", "existing", "additional_candidate"].includes(String(archivedCore.status)) ||
      !["review", "existing", "additional_candidate"].includes(String(receiptCoreStatus)) ||
      normalized.state !== expectedState || normalized.collectionPublishable !== false ||
      !Array.isArray(normalized.reviewReasons) ||
      await sha256Canonical(normalized.reviewReasons) !== await sha256Canonical(expectedReasons) ||
      (expectedState === "held_for_approval" && (normalized.collectionState !== "source_text_ready" ||
        normalized.body !== body || normalized.bodySha256 !== bodySha256))) {
    throw Error("neuris.invalid_normalized_content");
  }
  const docketKeys = [...new Set(neurisIdentityDocketKeys(lineage.identity.dockets))];
  const ecliDocket = /^([12]bv[a-z]+)(\d{1,7})(\d{2})$/.exec(lineage.identity.ecli?.split(".").at(-1) ?? "");
  const ecliDocketMatches = ecliDocket && docketKeys.includes(`${ecliDocket[1]}${Number(ecliDocket[2])}${ecliDocket[3]}`);
  // Short and operative-only official decisions are genuine court records.
  // Resolve only the length/content-form exception; keep every identity,
  // archive and ownership check, and leave historical v1 artifacts intact.
  const acceptedShort = expectedReasons.length === 1 && shortForm === expectedReasons[0] && !!body.trim();
  if (job.source_version===NEURIS_ARCHIVE_RECHECK && expectedReasons.join(",")==="official_source_unavailable" &&
      !discovery.inventoryConflicts.length && ecliDocketMatches && receiptCoreStatus!=="review") {
    const current=compareNeurisCore(lineage.identity,await readBverfgCoreIdentities(coreDb));
    const websiteOwner=await archivedWebsiteOwner(bindings,checkedArchive);
    if (websiteOwner && current.status==="existing" && current.articleIds.length===1 && current.articleIds[0]===websiteOwner.owner)
      return {state:"existing_owner" as const,articleIds:current.articleIds,websiteOwner};
  }
  if (historicalCoreConflict && receiptCoreStatus==="review" && !reviewReasons.length &&
      !discovery.inventoryConflicts.length && ecliDocketMatches && lineage.identity.documentType==="Beschwerdekammerbeschluss") {
    const ownership=compareNeurisCore(lineage.identity,await readBverfgCoreIdentities(coreDb));
    if(ownership.status==="review"&&ownership.articleIds.length===1&&
      await sha256Canonical(archivedCore.articleIds)===await sha256Canonical(ownership.articleIds)&&
      await sha256Canonical(receiptCoreArticleIds??[])===await sha256Canonical(ownership.articleIds)){
      const [owner]=await e2eRows(coreDb,`SELECT a.id,a.canonical_url,a.original_published_at,a.source_metadata,a.cleaned_text,a.status,
        v.cleaned_text AS version_text,p.version_id,p.state AS publication_state FROM articles a
        JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published'
        JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id WHERE a.id=? AND a.source_key=?`,ownership.articleIds[0],BVERFG_SOURCE);
      if(owner){
        const proof=await verifyNeurisDelayComplaintAlias(lineage.identity,rawDetail,owner as unknown as Parameters<typeof verifyNeurisDelayComplaintAlias>[2]);
        if(proof)return {state:"existing_owner" as const,articleIds:ownership.articleIds,aliasEvidence:{...proof,normalizeJobId:job.id,receiptRef:lineage.receiptRef,normalizedRef:job.result_ref}};
      }
    }
  }
  if ((!acceptedShort && expectedReasons.length) || discovery.inventoryConflicts.length || receiptCoreStatus === "review" || !ecliDocketMatches) {
    return { state: "conflict" as const, reviewReasons: [...expectedReasons,
      ...(receiptCoreStatus === "review" ? ["receipt_core_identity_conflict"] : []),
      ...(!ecliDocketMatches && lineage.identity.ecli ? ["ecli_docket_mismatch"] : []),
      ...(discovery.inventoryConflicts.length && !expectedReasons.includes("inventory_conflict") ? ["inventory_conflict"] : [])] };
  }
  const evidence = { ...lineage, ...discovery, bodySha256, normalizeJobId: job.id, normalizedRef: job.result_ref,
    ...(acceptedShort ? { sourceTextKind: shortForm } : {}),
    policy: NEURIS_CORE_POLICY, court: "BVerfG" };
  const evidenceHash = await sha256Canonical(evidence);
  if (options.technicalAdmission && (options.approval !== undefined ||
      options.technicalAdmission.evidenceHash !== evidenceHash ||
      (Boolean(options.technicalAdmission.workflowInstanceId) === Boolean(options.technicalAdmission.automationJobId)) ||
      !/^[a-zA-Z0-9_-]{1,100}$/u.test(options.technicalAdmission.workflowInstanceId ?? options.technicalAdmission.automationJobId ?? ""))) {
    throw Error("neuris.technical_admission_evidence_mismatch");
  }
  const epoch = await coreEpoch(coreDb);
  const replayed = (articleId: string) => ({
    state: "promoted_private" as const, articleId, evidenceHash, replay: true as const,
    ...(options.forDownstream ? {
      verifiedNormalizedRef: job.result_ref, officialSourceVerified: Boolean(lineage.officialSource),
      ...(acceptedShort ? { verifiedShortBody: body } : {}),
    } : {}),
  });
  const existingOwner = async (articleIds: string[]) => {
    if (lineage.officialSource) {
      const [published] = await e2eRows(coreDb, `SELECT v.cleaned_text,v.id version_id,v.content_hash,v.canonical_url,
          a.cleaned_text=v.cleaned_text AND a.canonical_url=v.canonical_url AND a.source_key=v.source_key
          AND a.original_published_at=v.original_published_at AND substr(a.original_published_at,1,10)=?
          AND json_extract(a.source_metadata,'$.officialIdentityVerification')='bverfg-ecli-exact-v1'
          AND lower(json_extract(a.source_metadata,'$.ecli'))=?
          AND json_extract(a.source_metadata,'$.collection.sourceUrlVerified')=1
          AND json_extract(a.source_metadata,'$.collection.publishable')=1 AS verified_website
        FROM article_publications_p3 p JOIN articles a ON a.id=p.article_id AND a.source_key='de-bverfg'
        JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
        WHERE p.article_id=? AND p.state='published'`, lineage.identity.decisionDate,lineage.identity.ecli,articleIds[0]);
      // The website renderer includes navigation and citation text. Compare both
      // representations against the SAME authenticated bytes, never strip text.
      const court=lineage.officialSource;
      if (articleIds.length===1 && verifiedHtml && court.state==="fetched" && court.comparison==="equal"
          && published?.verified_website===1 && published.canonical_url===court.url && published.cleaned_text) {
        let replay;
        try { replay=verifyBverfgOfficialText(verifiedHtml,court.url,court.url); }
        catch { return { state:"conflict" as const, articleIds, reviewReasons:["existing_owner_source_mismatch"] }; }
        if (replay.ecli.toLowerCase()===lineage.identity.ecli && normalizeNativeSourceText(replay.text)===published.cleaned_text) {
          return {state:"existing_owner" as const,articleIds,websiteOwner:{
            owner:articleIds[0],url:court.url,version:String(published.version_id),hash:String(published.content_hash),
          }};
        }
      }
      if (published?.cleaned_text !== body) {
        return { state: "conflict" as const, articleIds, reviewReasons: ["existing_owner_source_mismatch"] };
      }
    }
    return { state: "existing_owner" as const, articleIds };
  };
  const ownership = compareNeurisCore(lineage.identity, await readBverfgCoreIdentities(coreDb));
  if (ownership.status === "review") return { state: "conflict" as const, articleIds: ownership.articleIds };
  if (ownership.status === "existing") {
    const [audit] = await e2eRows(coreDb, "SELECT article_id FROM bverfg_neuris_promotions_v1 WHERE normalize_job_id=? AND evidence_hash=?", job.id, evidenceHash);
    return audit?.article_id === ownership.articleIds[0]
      ? replayed(String(audit.article_id))
      : existingOwner(ownership.articleIds);
  }
  if (expectedState !== "held_for_approval" && !acceptedShort) return { state: "conflict" as const, reviewReasons: ["archived_owner_missing"] };
  // A title-only dissent must not be treated as a complete new source.
  // Leave historical published receipts intact; recovery is a separate action.
  if (!lineage.officialSource)
    return { state: "conflict" as const, reviewReasons: [suspectNeurisDissentHeadingOnly(record(rawDetail).abweichendeMeinung)
      ? "dissent_heading_only" : "official_proof_required"] };
  if (options.approval === undefined && !options.technicalAdmission) return { state: "held_for_approval" as const, evidence, evidenceHash };
  if (!options.technicalAdmission && !options.privateEnabled) throw Error("neuris.private_promotion_disabled");
  // Technical admission records only official identifiers and references.
  // Never represent it as human review or as permission for AI/public release.
  const approval = options.technicalAdmission ? {
    policy: NEURIS_METADATA_ADMISSION_POLICY, scope: "private_metadata", decision: "admit_metadata",
    operatorId: options.technicalAdmission.automationJobId ? "worldcons-neuris-scheduled-pipeline" : "operator:cloudflare-iam-neuris-metadata",
    ...(options.technicalAdmission.automationJobId ? { authorizationKind: "scheduled_pipeline", automationJobId: options.technicalAdmission.automationJobId }
      : { workflowInstanceId: options.technicalAdmission.workflowInstanceId }),
    admittedAt: now, evidenceHash, humanApproval: false, piiReviewed: false, dataSafetyReviewed: false,
    reviewDecision: "pending", aiAuthorized: false, publicationAuthorized: false,
  } : approvalFor(options.approval, evidenceHash, job.completed_at, now);
  if (!coreDb.batch) throw Error("neuris.core_batch_unavailable");

  const articleId = crypto.randomUUID();
  const { canonicalUrl, identity } = lineage;
  const metadata = {
    ecli: identity.ecli, dockets: identity.dockets, caseNumber: identity.dockets[0], documentType: identity.documentType,
    neurisPromotion: { ...evidence, evidenceHash },
    collection: { strategy: "official-neuris-api", source: canonicalUrl, sourceUrlVerified: true,
      sourceTextAvailable: false, publishable: false },
  };
  const audit = JSON.stringify(approval);
  const statements = [
    coreDb.prepare(`SELECT CASE WHEN EXISTS (SELECT 1 FROM bverfg_identity_epoch_v1 WHERE singleton=1 AND revision=?)
      THEN 1 ELSE json('neuris_identity_epoch_changed') END AS assertion`).bind(epoch),
    coreDb.prepare(`INSERT INTO articles
      (id,source_id,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,
      original_title,original_published_at,discovered_at,fetched_at,status,slug,translation_status,content_hash,source_metadata,
      review_state,lifecycle_collection_state,lifecycle_processing_state,lifecycle_review_state,lifecycle_attention_state,created_at,updated_at)
      VALUES (?,(SELECT id FROM sources WHERE source_key=? LIMIT 1),?,'Germany','Federal Constitutional Court of Germany','decision',
      ?,?,'de',?,?,?,?,'metadata_only',?,'not_required',?,?,'closed_private','metadata_only','not_ready','closed_private','clear',?,?)`)
      .bind(articleId, BVERFG_SOURCE, BVERFG_SOURCE, canonicalUrl, canonicalUrl, identity.dockets.join("; "),
        identity.decisionDate + "T00:00:00.000Z", job.created_at, job.completed_at, `germany-neuris-${identity.documentNumber.toLowerCase()}`,
        bodySha256, JSON.stringify(metadata), now, now),
    coreDb.prepare(`INSERT INTO bverfg_neuris_promotions_v1
      (article_id,normalize_job_id,canonical_url,ecli,decision_date,docket_keys,evidence_hash,approval,promoted_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(articleId, job.id, canonicalUrl, identity.ecli!.toLowerCase(), identity.decisionDate,
        JSON.stringify(docketKeys), evidenceHash, audit, now),
  ];
  try {
    const results = await coreDb.batch(statements);
    if (results.length !== statements.length || results.some(result => result.success === false || result.error)) {
      throw Error("neuris.core_batch_failed");
    }
  } catch (error) {
    // Resolve a lost response, competing write, or trigger conflict using the
    // committed owner. Never retry against the stale ownership snapshot.
    const [prior] = await e2eRows(coreDb, "SELECT article_id FROM bverfg_neuris_promotions_v1 WHERE normalize_job_id=? AND evidence_hash=?", job.id, evidenceHash);
    if (prior) return replayed(String(prior.article_id));
    const current = compareNeurisCore(identity, await readBverfgCoreIdentities(coreDb));
    if (current.status === "existing") return existingOwner(current.articleIds);
    if (current.status === "review" || String(error).includes("bverfg_neuris_identity_conflict")) {
      return { state: "conflict" as const, articleIds: current.articleIds };
    }
    if (await coreEpoch(coreDb) !== epoch) throw Error("neuris.identity_changed_retry");
    throw Error("neuris.core_batch_failed");
  }
  return { state: "promoted_private" as const, articleId, evidenceHash, replay: false as const };
}
