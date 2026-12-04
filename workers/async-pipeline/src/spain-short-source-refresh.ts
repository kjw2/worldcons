import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { buildIngestStageIdempotencyKey, INGEST_STAGE_NEXT, type IngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { dispatchIngestStagePass, type IngestStageQueueSender } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { getIngestStageJobById, getIngestStageJobByIdempotencyKey, registerIngestStageJob, type IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";
import { nativeStageCandidateId, parseNativeStageCandidate, type NativeStageCandidate } from "./native-crawler";
import { SPAIN_INCREMENTAL_SOURCE } from "./spain-incremental-recovery";
import { isSpainPendingBodyReview } from "@/lib/ingest/spain-short-source";

export const SPAIN_SHORT_SOURCE_REFRESH_POLICY = "spain-short-source-refresh-v1" as const;
const STRICT_SOURCE_REVIEW_REASON = "strict_source_text_gate_failed";
const COMMAND_KEYS = ["mode", "sourceKey", "articleId", "hjId", "expectedContentHash", "operatorId", "requestId"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/i;

export interface SpainShortSourceRefreshCommand {
  mode: "refresh-short-source";
  sourceKey: typeof SPAIN_INCREMENTAL_SOURCE;
  articleId: string;
  hjId: string;
  expectedContentHash: string;
  operatorId: string;
  requestId: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** IAM is the caller boundary; this payload carries identity and intent, never approval. */
export function parseSpainShortSourceRefreshCommand(input: unknown):
  { ok: true; value: SpainShortSourceRefreshCommand } | { ok: false; reason: string } {
  if (!record(input) || !exactKeys(input, COMMAND_KEYS)
    || input.mode !== "refresh-short-source" || input.sourceKey !== SPAIN_INCREMENTAL_SOURCE
    || typeof input.articleId !== "string" || !UUID.test(input.articleId)
    || typeof input.hjId !== "string" || !/^[1-9][0-9]{0,8}$/.test(input.hjId)
    || typeof input.expectedContentHash !== "string" || !HASH.test(input.expectedContentHash)
    || typeof input.operatorId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(input.operatorId)
    || typeof input.requestId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(input.requestId)) {
    return { ok: false, reason: "spain_short_refresh.invalid_contract" };
  }
  return { ok: true, value: {
    mode: "refresh-short-source", sourceKey: SPAIN_INCREMENTAL_SOURCE,
    articleId: input.articleId.toLowerCase(), hjId: input.hjId,
    expectedContentHash: input.expectedContentHash.toLowerCase(),
    operatorId: input.operatorId, requestId: input.requestId,
  } };
}

export class SpainShortSourceRefreshRejected extends Error {
  constructor(reason: string) {
    super(`spain_short_refresh.${reason}`);
    this.name = "SpainShortSourceRefreshRejected";
  }
}

function reject(reason: string): never {
  throw new SpainShortSourceRefreshRejected(reason);
}

function rows<T>(result: { success?: boolean; error?: string | null; results?: T[] }): T[] {
  if (result.success === false || result.error || !result.results) throw new Error("spain_short_refresh.query_failed");
  return result.results;
}

function strictSourceReview(value: unknown): boolean {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return false; }
  }
  return record(value) && exactKeys(value, ["required", "reason"])
    && value.required === true && (value.reason === STRICT_SOURCE_REVIEW_REASON || isSpainPendingBodyReview(value));
}

interface RefreshPlan {
  command: SpainShortSourceRefreshCommand;
  canonicalUrl: string;
  candidateId: string;
  requestHash: string;
  sourceVersion: string;
  payloadRef: string;
  idempotencyKey: string;
}

async function planRefresh(command: SpainShortSourceRefreshCommand): Promise<RefreshPlan> {
  const canonicalUrl = `https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/${command.hjId}`;
  const requestSlot = await sha256Canonical({ policy: SPAIN_SHORT_SOURCE_REFRESH_POLICY, requestId: command.requestId });
  const requestHash = await sha256Canonical({ policy: SPAIN_SHORT_SOURCE_REFRESH_POLICY, command });
  const sourceVersion = `${SPAIN_SHORT_SOURCE_REFRESH_POLICY}:${requestSlot}`;
  const candidateId = await nativeStageCandidateId(SPAIN_INCREMENTAL_SOURCE, canonicalUrl);
  return {
    command, canonicalUrl, candidateId, requestHash, sourceVersion,
    payloadRef: `stages/ingest-source-refresh/${SPAIN_INCREMENTAL_SOURCE}/${requestSlot}.json`,
    idempotencyKey: buildIngestStageIdempotencyKey({
      articleId: candidateId, stage: "crawl", sourceVersion, contentHash: requestHash,
    }),
  };
}

type BoundJob = Pick<IngestStageJobRow,
  "id" | "idempotency_key" | "stage" | "article_id" | "source_key" | "source_version" | "content_hash" | "payload_ref">;

function assertJobBinding(job: BoundJob, plan: RefreshPlan): void {
  if (job.stage !== "crawl" || job.source_key !== SPAIN_INCREMENTAL_SOURCE
    || job.article_id !== plan.candidateId || job.source_version !== plan.sourceVersion
    || job.content_hash !== plan.requestHash || job.payload_ref !== plan.payloadRef
    || job.idempotency_key !== plan.idempotencyKey) reject("job_binding_conflict");
}

async function existingRequestJob(db: D1RuntimeDatabase, plan: RefreshPlan): Promise<BoundJob | null> {
  // The request slot is independent of article/hash/operator. A conflicting
  // replay is still found when its original R2 artifact is missing.
  const found = rows(await db.prepare(
    `SELECT id,idempotency_key,stage,article_id,source_key,source_version,content_hash,payload_ref
       FROM ingest_stage_jobs WHERE stage='crawl' AND source_key=? AND source_version=? LIMIT 2`,
  ).bind(SPAIN_INCREMENTAL_SOURCE, plan.sourceVersion).all<BoundJob>());
  if (found.length > 1) reject("request_has_multiple_jobs");
  if (found[0]) assertJobBinding(found[0], plan);
  return found[0] ?? null;
}

async function readBoundCandidate(raw: IngestStageRawBucket, plan: RefreshPlan): Promise<NativeStageCandidate | null> {
  const object = await raw.get(plan.payloadRef);
  if (!object) return null;
  const bytes = await object.arrayBuffer();
  if (bytes.byteLength > 16_384) reject("artifact_invalid");
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch { reject("artifact_invalid"); }
  if (!record(value) || !Object.keys(value).every(key =>
    ["sourceKey", "url", "title", "publishedAt", "contentType", "metadata"].includes(key))) reject("artifact_invalid");
  const candidate = parseNativeStageCandidate(value);
  if (!candidate || candidate.sourceKey !== SPAIN_INCREMENTAL_SOURCE
    || !candidate.title.trim() || candidate.title.length > 1_000
    || (candidate.publishedAt !== undefined && !Number.isFinite(Date.parse(candidate.publishedAt)))
    || !exactKeys(candidate.metadata, ["hjId", "review", "sourceRefresh"])
    || !strictSourceReview(candidate.metadata.review)) reject("artifact_invalid");
  const binding = candidate.metadata.sourceRefresh;
  if (!record(binding) || !exactKeys(binding, ["policy", "command", "requestHash", "requestedAt"])
    || binding.policy !== SPAIN_SHORT_SOURCE_REFRESH_POLICY || typeof binding.requestedAt !== "string"
    || !Number.isFinite(Date.parse(binding.requestedAt))) reject("artifact_invalid");
  const parsed = parseSpainShortSourceRefreshCommand(binding.command);
  if (!parsed.ok || typeof binding.requestHash !== "string") reject("artifact_invalid");
  const storedHash = await sha256Canonical({ policy: SPAIN_SHORT_SOURCE_REFRESH_POLICY, command: parsed.value });
  if (binding.requestHash !== storedHash) reject("artifact_invalid");
  if (storedHash !== plan.requestHash) reject("request_payload_conflict");
  if (candidate.url !== plan.canonicalUrl || candidate.metadata.hjId !== plan.command.hjId) reject("artifact_invalid");
  return candidate;
}

interface EligibleArticle {
  id: string;
  source_key: string;
  canonical_url: string;
  original_title: string;
  original_published_at: string | null;
  content_type: string;
  status: string;
  review_state: string | null;
  lifecycle_collection_state: string | null;
  lifecycle_processing_state: string | null;
  lifecycle_review_state: string | null;
  lifecycle_attention_code: string | null;
  content_hash: string | null;
  hj_id: string | null;
  source_review: unknown;
  summary_present: number;
  version_present: number;
  publication_present: number;
  generation_present: number;
}

async function eligibleArticle(core: D1RuntimeDatabase, plan: RefreshPlan): Promise<EligibleArticle> {
  const found = rows(await core.prepare(
    `SELECT a.id,a.source_key,a.canonical_url,a.original_title,a.original_published_at,a.content_type,
            a.status,a.review_state,a.lifecycle_collection_state,a.lifecycle_processing_state,
            a.lifecycle_review_state,a.lifecycle_attention_code,a.content_hash,
            CAST(json_extract(CASE WHEN json_valid(a.source_metadata) THEN a.source_metadata ELSE '{}' END,'$.hjId') AS TEXT) AS hj_id,
            json_extract(CASE WHEN json_valid(a.source_metadata) THEN a.source_metadata ELSE '{}' END,'$.review') AS source_review,
            (a.summary_json IS NOT NULL) AS summary_present,
            EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AS version_present,
            EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AS publication_present,
            EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AS generation_present
       FROM articles a WHERE a.id=? LIMIT 1`,
  ).bind(plan.command.articleId).all<EligibleArticle>());
  const article = found[0];
  if (!article) reject("article_not_found");
  if (article.source_key !== SPAIN_INCREMENTAL_SOURCE || article.canonical_url !== plan.canonicalUrl
    || article.hj_id !== plan.command.hjId) reject("article_identity_mismatch");
  if (article.content_hash !== plan.command.expectedContentHash) reject("stale_content_hash");
  if (article.status !== "metadata_only" || article.review_state !== "needs_triage"
    || article.lifecycle_collection_state !== "metadata_only" || article.lifecycle_processing_state !== "not_ready"
    || article.lifecycle_review_state !== "needs_review" || article.lifecycle_attention_code !== "collection.metadata_only"
    || !strictSourceReview(article.source_review)
    || article.summary_present !== 0 || article.version_present !== 0
    || article.publication_present !== 0 || article.generation_present !== 0) {
    reject("article_protected");
  }
  if (typeof article.original_title !== "string" || !article.original_title.trim() || article.original_title.length > 1_000
    || !["decision", "opinion", "order"].includes(article.content_type)
    || (article.original_published_at !== null && !Number.isFinite(Date.parse(article.original_published_at)))) {
    reject("article_metadata_invalid");
  }
  const owners = rows(await core.prepare(
    `SELECT id FROM articles WHERE canonical_url=? OR (source_key=? AND
       CAST(json_extract(CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END,'$.hjId') AS TEXT)=?) LIMIT 2`,
  ).bind(plan.canonicalUrl, SPAIN_INCREMENTAL_SOURCE, plan.command.hjId).all<{ id: string }>());
  if (owners.length !== 1 || owners[0].id !== article.id) reject("article_owner_conflict");
  return article;
}

export interface SeedSpainShortSourceRefreshInput {
  coreDb: D1RuntimeDatabase;
  ingestDb: D1RuntimeDatabase;
  rawBucket: IngestStageRawBucket;
  command: SpainShortSourceRefreshCommand;
  now: string;
}

/**
 * Freeze one IAM request, then register one ordinary crawl. This never fetches
 * a body, updates Core, resets a job, or authorizes summary/publication.
 * R2's conditional create binds a requestId even across concurrent Workflows.
 */
export async function seedSpainShortSourceRefresh(input: SeedSpainShortSourceRefreshInput) {
  const parsed = parseSpainShortSourceRefreshCommand(input.command);
  if (!parsed.ok) reject("invalid_contract");
  if (!Number.isFinite(Date.parse(input.now))) reject("invalid_time");
  const plan = await planRefresh(parsed.value);
  let [candidate, existing] = await Promise.all([
    readBoundCandidate(input.rawBucket, plan), existingRequestJob(input.ingestDb, plan),
  ]);
  const result = (job: BoundJob, created: boolean) => ({
    sourceKey: SPAIN_INCREMENTAL_SOURCE, articleId: plan.command.articleId, hjId: plan.command.hjId,
    candidateId: plan.candidateId, requestId: plan.command.requestId, jobId: job.id, created,
  });
  // A successful replay must not re-evaluate the old Core content hash: the
  // ordinary crawl may already have replaced it and completed downstream work.
  if (existing) {
    if (!candidate) reject("registered_artifact_missing");
    return result(existing, false);
  }
  if (!candidate) {
    const article = await eligibleArticle(input.coreDb, plan);
    candidate = {
      sourceKey: SPAIN_INCREMENTAL_SOURCE, url: plan.canonicalUrl,
      title: article.original_title, contentType: article.content_type as NativeStageCandidate["contentType"],
      ...(article.original_published_at ? { publishedAt: article.original_published_at } : {}),
      metadata: {
        hjId: plan.command.hjId,
        review: typeof article.source_review === "string" ? JSON.parse(article.source_review) : article.source_review,
        sourceRefresh: {
          policy: SPAIN_SHORT_SOURCE_REFRESH_POLICY, command: plan.command,
          requestHash: plan.requestHash, requestedAt: input.now,
        },
      },
    };
    await input.rawBucket.put(plan.payloadRef, new TextEncoder().encode(JSON.stringify(candidate)), {
      httpMetadata: { contentType: "application/json" }, onlyIf: { etagDoesNotMatch: "*" },
    });
    // A losing conditional write must adopt and validate the stored winner.
    candidate = await readBoundCandidate(input.rawBucket, plan);
    if (!candidate) throw new Error("spain_short_refresh.artifact_not_persisted");
  }
  existing = await existingRequestJob(input.ingestDb, plan);
  if (existing) return result(existing, false);
  // An orphan request artifact is resumable only while its original Core
  // preconditions still hold. The final native persistence path also uses CAS.
  await eligibleArticle(input.coreDb, plan);
  const registered = await registerIngestStageJob(input.ingestDb, {
    stage: "crawl", articleId: plan.candidateId, sourceKey: SPAIN_INCREMENTAL_SOURCE,
    sourceVersion: plan.sourceVersion, contentHash: plan.requestHash,
    payloadRef: plan.payloadRef, now: input.now,
  });
  assertJobBinding(registered.job, plan);
  return result(registered.job, registered.created);
}

export interface SpainShortSourceRefreshContinuationInput {
  ingestDb: D1RuntimeDatabase;
  rawBucket: IngestStageRawBucket;
  command: SpainShortSourceRefreshCommand;
  queueFor: (stage: IngestStage) => IngestStageQueueSender | undefined;
  stageEnabled: (stage: IngestStage) => boolean;
  workerId: string;
  now: string;
}

interface RefreshCompletionEvent {
  id: string;
  event_type: string;
  stage: IngestStage;
  attempt_id: string | null;
  fencing_token: string | null;
  safe_details: string;
}

const REFRESH_STAGES: readonly IngestStage[] = ["crawl", "normalize", "translate", "public-judgment", "publish", "search"];

function assertLineageJob(job: IngestStageJobRow, plan: RefreshPlan): void {
  const expectedArticleId = job.stage === "crawl" || job.stage === "normalize" ? plan.candidateId : plan.command.articleId;
  if (!REFRESH_STAGES.includes(job.stage) || job.source_key !== SPAIN_INCREMENTAL_SOURCE
    || job.article_id !== expectedArticleId
    || (job.stage === "normalize" && job.source_version !== plan.sourceVersion)
    || job.idempotency_key !== buildIngestStageIdempotencyKey({
      articleId: job.article_id, stage: job.stage, sourceVersion: job.source_version, contentHash: job.content_hash,
    })) reject("lineage_job_mismatch");
}

async function lineageNextJob(db: D1RuntimeDatabase, job: IngestStageJobRow, plan: RefreshPlan): Promise<IngestStageJobRow | null> {
  const events = rows(await db.prepare(
    `SELECT id,event_type,stage,attempt_id,fencing_token,safe_details FROM ingest_stage_job_events
      WHERE job_id=? AND event_type IN ('job_succeeded','job_stage_advanced') LIMIT 4`,
  ).bind(job.id).all<RefreshCompletionEvent>());
  const succeeded = events.filter(event => event.event_type === "job_succeeded");
  const advanced = events.filter(event => event.event_type === "job_stage_advanced");
  const matchesFence = (event: RefreshCompletionEvent, prefix: string) =>
    !!job.claimed_fencing_token && !!job.claimed_attempt_id
    && event.id === `${prefix}:${job.id}:${job.claimed_fencing_token}`
    && event.stage === job.stage && event.fencing_token === job.claimed_fencing_token
    && event.attempt_id === job.claimed_attempt_id;
  if (succeeded.length !== 1 || !matchesFence(succeeded[0], "job-succeeded") || advanced.length > 1) {
    reject("lineage_completion_invalid");
  }
  // registerNext=false is a durable policy stop, and search is terminal.
  // Neither absence is permission to synthesize or reset a downstream job.
  if (advanced.length === 0) return null;
  const advance = advanced[0];
  if (!matchesFence(advance, "job-advanced") || advance.safe_details.length > 8_192) reject("lineage_advance_invalid");
  let details: unknown;
  try { details = JSON.parse(advance.safe_details); } catch { reject("lineage_advance_invalid"); }
  const expectedNextStage = INGEST_STAGE_NEXT[job.stage];
  const adoptsIdentity = job.stage === "normalize";
  if (!record(details) || !exactKeys(details, adoptsIdentity
    ? ["nextStage", "nextKey", "fromArticleId", "resolvedArticleId"] : ["nextStage", "nextKey"])
    || !expectedNextStage || details.nextStage !== expectedNextStage
    || typeof details.nextKey !== "string" || !details.nextKey || details.nextKey.length > 2_048
    || (adoptsIdentity && (details.fromArticleId !== plan.candidateId || details.resolvedArticleId !== plan.command.articleId))) {
    reject("lineage_advance_invalid");
  }
  const child = await getIngestStageJobByIdempotencyKey(db, details.nextKey);
  if (!child || child.stage !== expectedNextStage || child.idempotency_key !== details.nextKey) reject("lineage_child_missing");
  assertLineageJob(child, plan);
  return child;
}

/** One ordinary dispatch from the frozen request's durable forward lineage. */
export async function dispatchSpainShortSourceRefreshContinuation(input: SpainShortSourceRefreshContinuationInput) {
  const parsed = parseSpainShortSourceRefreshCommand(input.command);
  if (!parsed.ok) reject("invalid_contract");
  if (!Number.isFinite(Date.parse(input.now))) reject("invalid_time");
  const plan = await planRefresh(parsed.value);
  const [candidate, root] = await Promise.all([
    readBoundCandidate(input.rawBucket, plan), existingRequestJob(input.ingestDb, plan),
  ]);
  if (!root || !candidate) reject("continuation_request_missing");
  let current = await getIngestStageJobById(input.ingestDb, root.id);
  if (!current) reject("continuation_request_missing");
  assertJobBinding(current, plan);
  const visited = new Set<string>();
  for (let followedEdges = 0; followedEdges <= 7; followedEdges += 1) {
    if (visited.has(current.id)) reject("lineage_cycle");
    visited.add(current.id);
    assertLineageJob(current, plan);
    const result = (outcome: string, enqueued = 0, failed = 0, deadLettered = 0) => ({
      rootJobId: root.id, targetJobId: current!.id, targetStage: current!.stage,
      observedStatus: current!.status, followedEdges, outcome, enqueued, failed, deadLettered,
    });
    if (current.status === "succeeded") {
      const next = await lineageNextJob(input.ingestDb, current, plan);
      if (!next) return result(current.stage === "search" ? "terminal" : "stopped_without_child");
      if (followedEdges === 7) reject("lineage_limit");
      current = next;
      continue;
    }
    if (["failed", "dead_letter", "cancelled"].includes(current.status)) return result("terminal");
    if (current.status !== "pending" && current.status !== "leased") reject("lineage_status_invalid");
    if (current.attempt_count >= current.max_attempts) return result("attempt_budget_exhausted");
    if (!input.stageEnabled(current.stage)) return result("stage_disabled");
    const queue = input.queueFor(current.stage);
    if (!queue) reject("stage_queue_unavailable");
    const dispatched = await dispatchIngestStagePass({
      ingestDb: input.ingestDb, queue, stage: current.stage,
      workerId: input.workerId, limit: 1, leaseSeconds: 300, now: input.now, jobId: current.id,
    });
    return result(dispatched.enqueued > 0 ? "dispatched" : dispatched.failed > 0 ? "dispatch_failed" : "waiting",
      dispatched.enqueued, dispatched.failed, dispatched.deadLettered);
  }
  return reject("lineage_limit");
}
