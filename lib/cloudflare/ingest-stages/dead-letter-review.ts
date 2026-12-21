import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { sha256Canonical } from "../e2e/contracts";
import { e2eRows } from "../e2e/generation-state";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "../search-projection/d1-sync";
import type { IngestStage } from "./contracts";
import { digestText, discoveryRedriveGuard, readTerminal, type Terminal } from "./dead-letter-guard";
import { reviewArticle } from "./dead-letter-authority";

interface ReviewBindings {
  ingest: D1RuntimeDatabase;
  core: D1RuntimeDatabase | null;
  search: D1RuntimeDatabase | null;
}

interface Finding {
  reason: string;
  anchor?: Record<string, unknown>;
  reviewToken?: string;
}

// Unknown outcomes require an explicit review even if the article is visible.
export const reviewedCodes: Partial<Record<IngestStage, string[]>> = {
  translate: ["ingest_stage.translate_skipped"],
  "public-judgment": ["e2e.automatic_approval_review_required", "e2e.duplicate_official_case"],
  publish: ["ingest_stage.publish_ineligible", "e2e.staged_publication_failed"],
  search: ["e2e.staged_dead_letter", "e2e.public_api_unavailable"],
};

// The pre-snapshot crawler keyed its input by SHA-256(URL), not the
// normalized article hash. Require both original digests and an unbroken
// later successful crawl -> normalize -> current Core owner -> search chain.
async function legacyCrawl(ingest: D1RuntimeDatabase, core: D1RuntimeDatabase, job: Terminal): Promise<Finding> {
  const rows = await e2eRows(ingest, `SELECT c.id crawl,n.id normalized,c.result_ref url,n.result_ref article,
      s.id searched,s.completed_at,s.content_hash
    FROM ingest_stage_jobs c JOIN ingest_stage_jobs n ON n.article_id=c.article_id AND n.source_key=c.source_key
      AND n.stage='normalize' AND n.status='succeeded' AND n.created_at=c.completed_at
    JOIN ingest_stage_jobs s ON s.article_id=n.result_ref AND s.source_key=c.source_key AND s.stage='search'
      AND s.status='succeeded' AND s.source_version=s.content_hash AND s.completed_at>n.completed_at
    WHERE c.article_id=? AND c.source_key=? AND c.stage='crawl' AND c.status='succeeded'
      AND c.created_at>? ORDER BY c.completed_at DESC LIMIT 2`, job.article_id, job.source_key, job.completed_at);
  const r = rows[0];
  if (rows.length === 1 && typeof r.url === "string" && await digestText(r.url) === job.content_hash
      && "native:" + (await digestText(job.source_key + "\u001f" + r.url)).slice(0,32) === job.article_id) {
    const [owner] = await e2eRows(core, `SELECT a.id,p.version_id FROM articles a
      JOIN article_publications_p3 p ON p.article_id=a.id
      JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id
      WHERE a.id=? AND a.source_key=? AND a.canonical_url=? AND a.content_hash=?
        AND v.source_key=a.source_key AND v.canonical_url=a.canonical_url AND ${ELIGIBLE_PUBLISHED_PREDICATE}`,
      r.article, job.source_key, r.url, r.content_hash);
    if (owner) return { reason: "crawl_recovered", anchor: { crawlId: r.crawl, normalizeId: r.normalized,
      articleId: owner.id, versionId: owner.version_id, searchId: r.searched, contentHash: r.content_hash } };
  }
  return { reason: "crawl_unconfirmed" };
}

export async function assessDeadLetter({ ingest, core, search }: ReviewBindings, job: Terminal, now: string): Promise<Finding> {
  if (job.stage === "discovery") {
    const guard = await discoveryRedriveGuard(job, now);
    if (guard && (await e2eRows(ingest, guard.sql, ...guard.args)).length === 1)
      return { reason: "retryable_discovery", reviewToken: guard.token };
    return { reason: "window_unconfirmed" };
  }
  if (!core) return { reason: "authority_unavailable" };
  if (job.source_key === "de-bverfg" && job.article_id.startsWith("native:")) {
    if (job.stage === "crawl" && job.last_error_code === "crawler.source_unavailable_404"
        && /^discovery-request-v1:\d{4}-\d\d-\d\d$/.test(job.source_version))
      return legacyCrawl(ingest, core, job);
    if (job.stage === "crawl" && job.last_failure_retryable === 1 && /^neuris\.(?:(?:api_detail|court_robots|court_html)_)?http_525$/.test(job.last_error_code ?? "")) {
      const [item] = await e2eRows(ingest, `SELECT i.job_id FROM ingest_discovery_items_v1 i
        JOIN ingest_discovery_scans_v1 d ON d.job_id=i.job_id AND d.source_key=?
        WHERE i.crawl_job_id=? AND i.candidate_id=? AND i.snapshot_hash=? AND i.status='reserved'
          AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs j WHERE j.article_id=i.candidate_id
            AND j.stage='crawl' AND j.created_at>?) LIMIT 1`, job.source_key, job.id, job.article_id, job.content_hash, job.created_at);
      if (item) return { reason: "transport_wait", anchor: { discoveryId: item.job_id } };
    }
    if (job.stage === "translate" && job.source_version.startsWith("neuris-auto-v1:")) {
      const normalizeId = job.source_version.slice("neuris-auto-v1:".length);
      const [parent] = await e2eRows(ingest, `SELECT id FROM ingest_stage_jobs WHERE id=? AND stage='normalize'
        AND source_key=? AND article_id=? AND status='succeeded' AND content_hash=? AND result_ref=? AND completed_at=?`,
        normalizeId, job.source_key, job.article_id, job.content_hash, job.payload_ref, job.created_at);
      if (parent) {
        const [privateOwner] = await e2eRows(core, `SELECT a.id FROM bverfg_neuris_promotions_v1 p
          JOIN articles a ON a.id=p.article_id AND a.source_key='de-bverfg' AND a.canonical_url=p.canonical_url
          WHERE p.normalize_job_id=? AND json_extract(p.approval,'$.automationJobId')=?
            AND json_extract(a.source_metadata,'$.neurisPromotion.receiptHash')=?
            AND json_extract(a.source_metadata,'$.neurisPromotion.bodySha256')=a.content_hash
            AND a.status='metadata_only' AND a.lifecycle_review_state='closed_private'
            AND json_extract(a.source_metadata,'$.collection.publishable')=0
            AND NOT EXISTS (SELECT 1 FROM article_publications_p3 x WHERE x.article_id=a.id)
            AND NOT EXISTS (SELECT 1 FROM e2e_generation_heads_v1 h WHERE h.article_id=a.id)`, normalizeId, job.id, job.content_hash);
        if (privateOwner) return { reason: "closed_private", anchor: { normalizeId, articleId: privateOwner.id } };
        if (job.last_error_code === "neuris.identity_or_source_review_required" && job.last_error_summary === "official_source_unavailable")
          return { reason: "official_source_wait", anchor: { normalizeId } };
      }
    }
    return { reason: "identity_unconfirmed" };
  }
  if (!reviewedCodes[job.stage]?.includes(job.last_error_code!)) return { reason: "unknown_failure" };
  if (!search
      || !["fr-conseil-constitutionnel","es-tribunal-constitucional","de-bverfg"].includes(job.source_key!)
      || !/^[a-f0-9-]{36}$/.test(job.article_id)) return { reason: "authority_unavailable" };
  return reviewArticle(core, search, job);
}

export function disposition(reason: string) {
  switch (reason) {
    case "current_verified": case "crawl_recovered": return "success";
    case "verified_alias": case "verified_existing_publication": return "duplicate";
    case "withdrawal_verified": case "closed_private": return "policy_hold";
    case "awaiting_hj_full_text": case "official_source_wait": case "transport_wait": return "external_wait";
    default: return "unresolved";
  }
}

/** On-demand only. An observation is never a persisted override of job status. */
export async function reviewDeadLetter(db: ReviewBindings, stage: IngestStage, jobId: string, now: string) {
  const unavailable = { disposition: "unresolved", resolved: false, action: "investigate", reviewToken: null } as const;
  try {
    const job = await readTerminal(db.ingest, jobId);
    if (!job || job.stage !== stage || !(Date.parse(job.completed_at!) <= Date.parse(now)))
      return { ...unavailable, reason: "terminal_unconfirmed" };
    const result = await assessDeadLetter(db, job, now);
    if (await sha256Canonical(job) !== await sha256Canonical(await readTerminal(db.ingest, jobId)))
      return { ...unavailable, reason: "terminal_changed" };
    const kind = disposition(result.reason);
    const resolved = kind === "success" || kind === "duplicate";
    const action = result.reviewToken ? "redrive" : resolved ? "none" : kind === "external_wait" ? "observe"
      : kind === "policy_hold" ? "keep_private" : "investigate";
    return { ...result, disposition: kind, resolved, action, reviewToken: result.reviewToken ?? null,
      eventId: job.event_id, terminalAt: job.completed_at, sourceKey: job.source_key, articleId: job.article_id,
      sourceVersion: job.source_version, contentHash: job.content_hash, retryable: job.last_failure_retryable,
      errorCode: job.last_error_code, attempt: job.attempt_count, fencingToken: job.claimed_fencing_token };
  } catch {
    return { ...unavailable, reason: "review_unavailable" };
  }
}
