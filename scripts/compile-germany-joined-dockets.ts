import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { caseNumberKey, canonicalArticleCaseNumber, normalizeCaseNumber } from "@/lib/search/case-number";
import { germanJoinedAnchors } from "@/lib/ingest/germany-joined-dockets";
import { germanJoinedOwnerConflict } from "@/lib/cloudflare/core-write/germany-joined-ownership";
import { joinedHistoryTables } from "@/lib/cloudflare/core-write/germany-legacy-correction";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import {
  germanCaseMetadata, germanCorrectionPolicy, germanJoinedIdentifier, germanObject, germanRawSnapshot, germanRowsHash,
  germanSnapshotTables, verifyGermanVersion, type GermanArchive, type GermanJoinedTarget, type GermanRow,
} from "@/lib/ingest/germany-legacy-correction";
import { bverfgDecisionIdentity } from "@/lib/ingest/official-source-verify";
import { auditPath, captureDir, missingOrderId, priorTargets } from "./capture-germany-joined-dockets";
import { select } from "./audit-germany-published-sources";
import { auditTextKey, inspectCourtText, officialMainText, sha } from "./lib/germany-audit-official";

const head = "06a56edd66970c821e2683bd64a476ba572ecee3";
const source = "de-bverfg";
const ledgerPath = "docs/operations/worldcons-germany-joined-dockets-20261207.json";
const manifestPath = "lib/ingest/germany-joined-docket-targets.json";
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));
const key = (value: unknown) => caseNumberKey(source, String(value ?? "")) ?? String(value ?? "").replace(/[\s/]/gu, "").toLowerCase();
const entries = (value: unknown): GermanRow[] => value ? JSON.parse(String(value)) : [];
const entryType = (row: GermanRow) => row.identifier_type ?? row.type;
const entryKey = (row: GermanRow) => key(row.normalized_value ?? row.normalizedValue ?? row.raw_value ?? row.value);
const tokens = (row: GermanRow | undefined) => String(row?.case_numbers ?? "").split("\n").filter(Boolean);
const fields = (row: GermanRow) => ({
  identifier_type: row.identifier_type, identifier_scope: row.identifier_scope, raw_value: row.raw_value,
  normalized_value: row.normalized_value, normalization_version: row.normalization_version,
  is_primary: Boolean(row.is_primary), provenance_url: row.provenance_url,
});
const sameDockets = (left: string[], right: string[]) => JSON.stringify(left) === JSON.stringify(right);

type Disposition = "verified_existing" | "no_change_false_positive" | "new_exact_correction" | "blocked";
type Review = GermanRow & { id: string; status: Disposition; reason: string; date: string; dockets: string[]; missingJoined: string[] };

async function confirmOfficial(anchors: NonNullable<ReturnType<typeof germanJoinedAnchors>>, url: string) {
  const receipt = await readJson(captureDir + "/focused-official.json");
  if (receipt.id !== missingOrderId || receipt.url !== url || !receipt.sections?.orderHash) return undefined;
  const html = await readFile(captureDir + "/" + missingOrderId + ".html", "utf8");
  const text = officialMainText(html);
  const current = text && germanJoinedAnchors(text);
  if (sha(html) !== receipt.sha256 || !current || !current.order || current.date !== anchors.date ||
      !sameDockets(current.dockets, anchors.dockets) || auditTextKey(current.header) !== auditTextKey(anchors.header)) return undefined;
  return { sha256: receipt.sections.orderHash, htmlSha256: receipt.sha256, robotsSha256: receipt.robotsSha256, fetchedAt: receipt.fetchedAt };
}

async function main() {
  const auditBytes = await readFile(auditPath);
  const audit = JSON.parse(auditBytes.toString("utf8"));
  const { capturedAt, auditSha256, rows } = await readJson(captureDir + "/rows.json") as {
    capturedAt: string; auditSha256: string; rows: Record<string, GermanRow[]>;
  };
  const { receipts, stage } = await readJson(captureDir + "/archives.json");
  const inventory = await readJson(captureDir + "/ownership.json") as Record<string, GermanRow[]>;
  if (auditSha256 !== sha(auditBytes) || priorTargets.length !== 19) throw Error("capture_scope");
  const cohort = audit.records.filter((row: { signals: string[] }) => row.signals.includes("stored_docket_set_partial"));
  if (cohort.length !== 99 || cohort.filter((row: { archive: { status: string } }) => row.archive.status === "no_raw").length !== 89) {
    throw Error("audit_cohort_changed");
  }
  const snapshotFor = (id: string) => Object.fromEntries(Object.keys(germanSnapshotTables).map(name => [
    name, rows[name].filter(row => name === "article" ? row.id === id : name === "sourcePolicy" ? true : row.article_id === id),
  ]));
  const currentFor = (id: string) => {
    const snapshot = snapshotFor(id);
    const [article] = snapshot.article;
    const [publication] = snapshot.publication;
    const previous = snapshot.version.find(row => row.id === publication?.version_id);
    if (!article || !previous || !publication || publication.state !== "published") throw Error("missing_published_capture:" + id);
    const search = rows.search.find(row => row.article_id === id);
    const fts = rows.searchFts.find(row => row.article_id === id);
    return { snapshot, article, previous, publication, search, fts };
  };
  const prior = await Promise.all(priorTargets.map(async target => {
    const { snapshot, previous, search, fts, publication } = currentFor(target.id);
    const predecessor = snapshot.version.find(row => row.id === target.versionId);
    const [generation] = snapshot.generation;
    const [generationHead] = snapshot.generationHead;
    const complete = rows.progress.some(row => row.generation_id === generation?.generation_id && row.state === "completed_verified");
    const versionVerified = Boolean(predecessor && await verifyGermanVersion(target, previous, predecessor));
    const requiredDockets = target.kind === "pepp" || target.kind === "ecli" ? target.dockets : target.dockets.slice(0, 1);
    const projected = requiredDockets.every(docket => tokens(search).includes(key(docket)) && tokens(fts).includes(key(docket)));
    if (!complete || !versionVerified || !projected || generation?.expected_version_id !== previous.id ||
        generation?.generation_id !== generationHead?.generation_id || generation?.policy_version !== germanCorrectionPolicy(target)) {
      throw Error(`prior_proof_changed:${target.id}:${complete}:${versionVerified}:${projected}:${generation?.expected_version_id === previous.id}`);
    }
    return { id: target.id, priorKind: target.kind, cohortMember: cohort.some((row: GermanRow) => row.id === target.id),
      publicationRevision: publication.revision, versionId: previous.id, generationId: generation.generation_id,
      priorProof: "completed_verified", previousPolicyDockets: target.dockets, currentSearchDockets: tokens(search) };
  }));
  const prepared: GermanJoinedTarget[] = [];
  const records: Review[] = [];
  const reviewedAnchors = [];
  for (const audited of cohort) {
    const id = String(audited.id);
    const { snapshot, article, previous, publication, search, fts } = currentFor(id);
    const oldVersion = snapshot.version.find(row => row.id === audited.version[0]);
    if (oldVersion?.content_hash !== audited.version[2] || sha(String(oldVersion?.cleaned_text)) !== audited.text.sha256) {
      throw Error("audit_version_changed:" + id);
    }
    const priorProof = prior.find(row => row.id === id);
    if (previous.id !== oldVersion!.id && !priorProof) throw Error("unexplained_successor:" + id);
    const body = String(previous.cleaned_text);
    const anchors = germanJoinedAnchors(body);
    reviewedAnchors.push({ id, versionId: previous.id, anchors });
    const markers = inspectCourtText(body);
    const url = String(previous.canonical_url);
    const date = String(previous.original_published_at).slice(0, 10);
    const identity = bverfgDecisionIdentity(url);
    const dockets = anchors?.dockets ?? [];
    const primary = canonicalArticleCaseNumber({ sourceKey: source, metadata: previous.source_metadata });
    const indexed = (docket: string) => tokens(search).includes(key(docket)) && tokens(fts).includes(key(docket));
    const missingJoined = dockets.slice(1).filter(docket => !indexed(docket));
    const structured = entries(previous.case_identifiers_snapshot);
    const missingSnapshot = dockets.filter(docket => !structured.some(row => entryType(row) === "docket" && entryKey(row) === key(docket)));
    const newIdentifiers = dockets.filter(docket => !snapshot.identifiers.some(row => row.identifier_type === "docket" && entryKey(row) === key(docket)));
    const [catalog] = snapshot.catalog;
    const officialOrder = anchors && !anchors.order && id === missingOrderId ? await confirmOfficial(anchors, url) : undefined;
    let status: Disposition = "new_exact_correction";
    let reason = "missing_joined_dockets";
    if (!anchors || (!anchors.order && !officialOrder) || anchors.date !== date || identity?.publishedAt.slice(0, 10) !== date ||
        normalizeCaseNumber(source, url) !== dockets[0] || primary !== dockets[0] ||
        canonicalArticleCaseNumber({ sourceKey: source, metadata: article.source_metadata }) !== primary ||
        article.canonical_url !== previous.canonical_url || article.original_published_at !== previous.original_published_at) {
      status = "blocked"; reason = "court_heading_order_date_url_or_primary_unresolved";
    } else if (!missingJoined.length && !missingSnapshot.length && !newIdentifiers.length && indexed(dockets[0])) {
      status = priorProof || dockets.length > 1 ? "verified_existing" : "no_change_false_positive";
      reason = dockets.length === 1 ? "single_court_docket_currently_complete" : "complete_current_structured_and_search_dockets";
    } else if (dockets.length < 2 || !indexed(dockets[0])) {
      status = "blocked"; reason = "primary_index_requires_separate_review";
    } else if (!missingJoined.length) {
      reason = "structured_docket_gap_search_already_complete";
    }
    const archives: GermanArchive[] = [];
    for (const [role, row] of [["public", previous], ["core", article]] as const) {
      const ref = row.raw_text_storage_ref;
      if (!ref) continue;
      const hash = String(row.raw_text_blob_hash);
      if (receipts[String(ref)] !== "verified") {
        status = "blocked"; reason = "archive_revalidation_failed"; continue;
      }
      const bytes = await readFile(captureDir + "/" + hash + ".json");
      const raw = JSON.parse(bytes.toString("utf8"));
      const sourceAnchors = typeof raw === "string" && germanJoinedAnchors(raw);
      if (sha(bytes) !== hash || bytes.length !== Number(row.raw_text_blob_size) || !sourceAnchors || !anchors ||
          sourceAnchors.date !== date || !sameDockets(sourceAnchors.dockets, dockets) ||
          auditTextKey(sourceAnchors.order) !== auditTextKey(anchors.order)) {
        status = "blocked"; reason = "archive_anchor_mismatch"; continue;
      }
      archives.push({ role, ref: String(ref), sha256: hash, size: bytes.length, textSha256: sha(raw) });
    }
    const stages = audit.stageEvidence.filter((row: GermanRow) => row.articleId === id);
    let staged: GermanJoinedTarget["stage"];
    const stageReads: Array<{ jobId: string; sha256: string; sameCourtAnchors: boolean }> = [];
    for (const archived of stages) {
      if (receipts[archived.ref] !== "verified") continue;
      const bytes = await readFile(captureDir + "/" + archived.sha256 + ".json");
      const payload = germanObject(JSON.parse(bytes.toString("utf8")));
      const sourceAnchors = germanJoinedAnchors(String(payload.text));
      const match = Boolean(sourceAnchors && anchors && sourceAnchors.date === date && sameDockets(sourceAnchors.dockets, dockets) &&
        auditTextKey(sourceAnchors.order) === auditTextKey(anchors.order));
      stageReads.push({ jobId: archived.jobId, sha256: archived.sha256, sameCourtAnchors: match });
      const job = stage.find((row: GermanRow) => row.id === archived.jobId);
      if (staged || !match || !job || job.result_ref !== id || job.stage !== "normalize" || job.status !== "succeeded" ||
          await sha256Canonical(payload) !== archived.canonicalHash) continue;
      staged = { id: archived.jobId, rowHash: await sha256Canonical(job), canonicalHash: archived.canonicalHash };
      archives.push({ role: "staged", ref: archived.ref, sha256: archived.sha256, size: bytes.length, textSha256: sha(String(payload.text)) });
    }
    const generationId = snapshot.generation[0]?.generation_id as string | undefined;
    const evidence = {
      scope: officialOrder ? "archived_header_official_order" as const : "archived_immutable_body" as const,
      headerSha256: anchors ? sha(anchors.header) : "",
      orderSha256: anchors ? sha(anchors.order) : "",
      citationDockets: markers.citationDockets,
      printedEcli: markers.ecli ?? markers.unlabeledEcli,
      ...(officialOrder ? { officialOrder } : {}),
    };
    const reviewFlags = [...audited.summary.flags, ...(audited.summary.mentionsDissent ? ["dissent_text_review"] : []),
      ...(officialOrder ? ["archived_source_missing_order", "summary_non_admission_rendered_as_dismissal"] : [])];
    records.push({
      id, status, reason, auditedVersion: oldVersion!.id, version: previous.id, revision: publication.revision, url, date, primary,
      dockets, missingJoined, missingSnapshot, missingCore: newIdentifiers, search: tokens(search), fts: tokens(fts),
      coreCaseKey: article.case_key, versionRole: previous.version_role, catalog: catalog ? [catalog.state, catalog.revision, catalog.source_anchor_version_id] : null,
      source: audited.archive.status, currentBodySha256: sha(body), currentSummarySha256: sha(String(previous.summary_json)),
      coreBodySha256: sha(String(article.cleaned_text)), coreSummarySha256: sha(String(article.summary_json)),
      searchChecksum: search?.checksum, searchGeneration: rows.searchGuard.find(row => row.article_id === id)?.generation_id,
      archives: archives.map(row => [row.role, row.sha256]), stageReads, ...evidence,
      auditHeaderExtra: audited.text.markers.headerDockets.filter((docket: string) => !dockets.some(current => key(docket) === key(current))),
      ...(reviewFlags.length ? { summaryOrSourceReview: reviewFlags } : {}),
      ...(priorProof ? { priorGenerationId: priorProof.generationId } : {}),
    });
    if (status !== "new_exact_correction") continue;
    const priorGenerationId = generationId ?? null;
    for (const name of Object.keys(joinedHistoryTables)) {
      snapshot[name] = priorGenerationId ? rows[name].filter(row => row.generation_id === priorGenerationId) : [];
    }
    snapshot.approval = rows.approval.filter(row => row.article_id === id);
    snapshot.publicationHistory = rows.publicationHistory.filter(row => row.article_id === id);
    const target: GermanJoinedTarget = {
      kind: "joined", id, url, date, previousDate: date, dockets, urlCandidateEcli: identity!.ecli,
      title: String(article.original_title), slug: String(article.slug), versionId: String(previous.id), publicationId: String(publication.id),
      versionRevision: Number(previous.revision), publicationRevision: Number(publication.revision),
      coreHash: article.content_hash as string | null, coreRawHash: await sha256Canonical(germanRawSnapshot(article)),
      coreBodyHash: sha(String(article.cleaned_text)), previousBodyHash: sha(body),
      previousSummaryHash: sha(String(previous.summary_json)), revisedSummaryHash: sha(String(previous.summary_json)),
      predecessorRole: previous.version_role as GermanJoinedTarget["predecessorRole"], priorGenerationId,
      newIdentifiers, retainedIdentifierIds: snapshot.identifiers.map(row => String(row.id)).sort(),
      identifierSnapshot: [], revisedCoreMetadataHash: "", archives, evidence,
      ...(staged ? { stage: staged } : {}),
      history: Object.fromEntries(await Promise.all(snapshot.version.map(async row => [row.id, await sha256Canonical(row)]))),
      snapshots: Object.fromEntries(await Promise.all(Object.entries(snapshot).map(async ([key, values]) => [key, await germanRowsHash(values)]))),
    };
    const retained = [...structured.filter(row => entryType(row) !== "docket")];
    for (const row of snapshot.identifiers.filter(row => row.identifier_type !== "docket")) {
      if (!retained.some(item => entryType(item) === row.identifier_type && entryKey(item) === entryKey(row))) retained.push(fields(row));
    }
    target.identifierSnapshot = [...retained, ...dockets.map(docket => germanJoinedIdentifier(target, docket))];
    target.revisedCoreMetadataHash = await sha256Canonical(germanCaseMetadata(target, article.source_metadata));
    prepared.push(target);
  }
  const preflightPath = captureDir + "/preflight-owners.json";
  if (process.argv.includes("--read-production-owners")) {
    console.log(JSON.stringify(records.filter(row => row.status !== "new_exact_correction")
      .map(row => [row.id, row.status, row.reason])));
    const matches: GermanRow[] = [];
    for (let i = 0; i < prepared.length; i += 3) {
      const queries = prepared.slice(i, i + 3).map(target => {
        const { sql, args } = germanJoinedOwnerConflict(target);
        let index = 0;
        const bound = sql.replace(/'[^']*'|\?/gu, token => token === "?" ? "'" + args[index++].replaceAll("'", "''") + "'" : token);
        if (index !== args.length) throw Error("owner_binding_arity");
        return `SELECT '${target.id}' candidate, id owner FROM (${bound})`;
      });
      const sql = queries.join(" UNION ALL ") + " LIMIT 500";
      const batch = await select<GermanRow>(sql).catch(async error => {
        if (!/7429/u.test(String(error.stderr ?? error.stdout ?? ""))) throw error;
        await delay(12_000);
        return select<GermanRow>(sql);
      });
      if (batch.length === 500) throw Error("owner_preflight_truncated");
      matches.push(...batch);
      console.log(`Read ownership for ${Math.min(i + 3, prepared.length)} / ${prepared.length}`);
      if (i + 3 < prepared.length) await delay(3000);
    }
    await writeFile(preflightPath, JSON.stringify({ targets: prepared.map(row => row.id), matches }));
  }
  const preflight = await readJson(preflightPath);
  if (!sameDockets(preflight.targets, prepared.map(row => row.id))) throw Error("owner_preflight_scope");
  const ownershipOverlaps = [];
  const inventoryKeys = new Map<string, Map<string, Set<string>>>();
  const register = (owner: string, date: string, values: unknown[]) => {
    for (const value of values.filter(Boolean)) {
      const docket = key(value);
      const owners = inventoryKeys.get(docket) ?? new Map<string, Set<string>>();
      const dates = owners.get(owner) ?? new Set<string>();
      if (date) dates.add(date);
      owners.set(owner, dates); inventoryKeys.set(docket, owners);
    }
  };
  for (const row of [...inventory.article, ...inventory.publication.filter(row => row.state === "published")]) {
    register(String(row.id), String(row.original_published_at ?? "").slice(0, 10), [row.case_key, row.case_number, row.docket_number,
      ...entries(row.joined), ...entries(row.case_identifiers_snapshot).filter(row => entryType(row) === "docket").map(entryKey)]);
  }
  const coreOwnerDates = new Map(inventory.article.map(row => [String(row.id), String(row.original_published_at ?? "").slice(0, 10)]));
  for (const row of inventory.identifiers.filter(row => row.identifier_type === "docket" || row.identifier_type === "case_key")) {
    register(String(row.article_id), coreOwnerDates.get(String(row.article_id)) ?? "", [row.normalized_value]);
  }
  for (const row of records) register(row.id, row.date, row.dockets);
  for (const row of records) {
    const existingConflicts = preflight.matches.filter((match: GermanRow) => match.candidate === row.id).map((match: GermanRow) => String(match.owner)).sort();
    const sameDate = new Set<string>();
    for (const docket of row.dockets) {
      for (const [owner, dates] of inventoryKeys.get(key(docket)) ?? []) {
        if (owner === row.id) continue;
        for (const date of dates) {
          if (date === row.date) sameDate.add(owner);
          else ownershipOverlaps.push([row.id, docket, owner, date]);
        }
      }
    }
    if (row.status === "new_exact_correction" && (existingConflicts.length || sameDate.size)) {
      row.status = "blocked";
      row.reason = "same_date_or_exact_identity_owner_conflict";
    }
    Object.assign(row, { ...(existingConflicts.length ? { existingConflicts } : {}), ...(sameDate.size ? { sameDateOwners: [...sameDate].sort() } : {}) });
  }
  const targets = prepared.filter(target => records.some(row => row.id === target.id && row.status === "new_exact_correction"));
  const counts = Object.fromEntries(["verified_existing", "no_change_false_positive", "new_exact_correction", "blocked"]
    .map(status => [status, records.filter(row => row.status === status).length]));
  const implementation = { counts, missingJoinedDockets: records.reduce((sum, row) => sum + row.missingJoined.length, 0),
    targetMissingJoinedDockets: records.filter(row => row.status === "new_exact_correction").reduce((sum, row) => sum + row.missingJoined.length, 0),
    newCoreDocketRows: targets.reduce((sum, row) => sum + row.newIdentifiers.length, 0), maxHeadingDockets: Math.max(...targets.map(row => row.dockets.length)) };
  const manifest = { auditHead: head, auditSha256, targets };
  await writeFile(captureDir + "/anchors.json", JSON.stringify(reviewedAnchors));
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(ledgerPath, JSON.stringify({ schema: "worldcons.bverfg-joined-docket-ledger.v1", head, auditSha256, capturedAt,
    ...implementation, productionProofBaseline: inventory.completedProofs, prior, ownershipOverlaps, records }, null, 2) + "\n");
  console.log(JSON.stringify(implementation));
}

main().catch(error => { console.error(error instanceof Error ? error.message : "joined_compile_failed"); process.exitCode = 1; });
