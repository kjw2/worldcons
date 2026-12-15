import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { e2eRows, type GenerationRow } from "@/lib/cloudflare/e2e/generation-state";
import { digestText, type Terminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";

const spain = "es-tribunal-constitucional";
const france = "fr-conseil-constitutionnel";
const hjPrefix = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/";
const legacyActions = ["?ACTION=disposiciones-citadas", "?ACTION=disposiciones-con-fuerza-de-ley-impugnadas"];
const digest = /^[a-f0-9]{64}$/;

interface Candidate {
  job: Terminal;
  article: GenerationRow;
  receipt: GenerationRow;
}

// These are two distinct inputs. Never treat the old one as approved, or
// infer identity from a newer timestamp, a similar URL or an article ID alone.
function officialUrls({ job, article: a, receipt: r }: Candidate) {
  if (job.source_key !== a.source_key || r.source_key !== job.source_key
      || job.source_version !== job.content_hash || job.content_hash === a.content_hash
      || typeof a.content_hash !== "string" || !digest.test(a.content_hash)
      || a.id !== job.article_id || r.article_id !== a.id || a.generation_id !== r.generation_id
      || a.state !== "published" || a.history !== 1 || a.eligible !== 1 || !a.version_hash
      || r.result !== "completed_verified" || typeof a.canonical_url !== "string"
      || !(Date.parse(job.completed_at!) < Date.parse(String(r.approved_at))
        && Date.parse(String(r.approved_at)) <= Date.parse(String(r.created_at))
        && Date.parse(String(r.created_at)) <= Date.parse(String(r.verified_at)))) return [];
  if (job.source_key === spain && typeof a.hj_id === "string" && /^[1-9]\d{0,9}$/.test(a.hj_id)
      && a.canonical_url === hjPrefix + a.hj_id)
    return [a.canonical_url, ...legacyActions.map(action => a.canonical_url + action)];
  if (job.source_key === france && /^https:\/\/www\.conseil-constitutionnel\.fr\/decision\/(\d{4})\/\1\d+[A-Z]+\.htm$/.test(a.canonical_url))
    return [a.canonical_url];
  return [];
}

// Walk forward from an indexed native candidate. The job alone is
// insufficient, each transition must be the exact committed advance.
function edge(parent: string, child: string, stage: string, optional = false) {
  const join = optional ? "LEFT JOIN" : "CROSS JOIN";
  const event = parent + "ev";
  return `${join} ingest_stage_job_events ${event}
      ON ${event}.id='job-advanced:'||${parent}.id||':'||${parent}.claimed_fencing_token
      AND ${event}.event_type='job_stage_advanced' AND ${event}.job_id=${parent}.id
      AND ${event}.stage=${parent}.stage AND ${event}.fencing_token=${parent}.claimed_fencing_token
      AND ${event}.occurred_at=${parent}.completed_at AND ${parent}.status='succeeded'
      AND ${parent}.created_at<=${parent}.completed_at
      AND json_extract(${event}.safe_details,'$.nextStage')='${stage}'
    ${join} ingest_stage_jobs ${child}
      ON ${child}.idempotency_key=json_extract(${event}.safe_details,'$.nextKey')
      AND ${child}.stage='${stage}' AND ${child}.source_key=${parent}.source_key
      AND ${child}.created_at=${parent}.completed_at
      ${optional ? `AND ${child}.article_id=t.article_id AND ${child}.content_hash=t.content_hash
        AND ${child}.source_version=t.content_hash` : ""}`;
}

const pathSql = `SELECT json_extract(k.value,'$.job') job, c.id crawl, c.article_id candidate, c.result_ref url,
      c.created_at started, n.id normalized, t.id translated, t.payload_ref artifact, t.content_hash hash,
      t.status, t.result_ref owner, t.completed_at finished, j.id judgment, s.id searched
    FROM json_each(?) k
    CROSS JOIN ingest_stage_jobs c ON c.article_id=json_extract(k.value,'$.candidate') AND c.stage='crawl'
      AND c.source_key=json_extract(k.value,'$.source') AND c.result_ref=json_extract(k.value,'$.url')
    ${edge("c", "n", "normalize")}
    ${edge("n", "t", "translate")}
    ${edge("t", "j", "public-judgment", true)}
    ${edge("j", "p", "publish", true)}
    ${edge("p", "s", "search", true)}
    WHERE n.article_id=c.article_id AND n.result_ref=t.article_id AND n.payload_ref=t.payload_ref
      AND json_extract(nev.safe_details,'$.fromArticleId')=c.article_id
      AND json_extract(nev.safe_details,'$.resolvedArticleId')=t.article_id
      AND t.article_id=json_extract(k.value,'$.article') AND t.source_version=t.content_hash
      AND t.content_hash IN (json_extract(k.value,'$.before'),json_extract(k.value,'$.after'))
    ORDER BY job, c.id, n.id LIMIT 193`;

function provesSuccessor({ job, article: a, receipt: r }: Candidate, paths: GenerationRow[]) {
  if (paths.length !== 2) return false;
  const old = paths.find(p => p.hash === job.content_hash);
  const next = paths.find(p => p.hash === a.content_hash);
  if (!old || !next || old.artifact === next.artifact || next.url !== a.canonical_url
      || next.status !== "succeeded" || next.owner !== job.article_id
      || !(Date.parse(String(next.started)) > Date.parse(job.completed_at!)
        && Date.parse(String(next.started)) <= Date.parse(String(next.finished))
        && Date.parse(String(next.finished)) <= Date.parse(String(r.approved_at)))) return false;
  const terminal = job.stage === "translate" ? old.translated
    : job.stage === "public-judgment" ? old.judgment : job.stage === "search" ? old.searched : null;
  if (terminal !== job.id || typeof r.source_artifact_hash !== "string" || !digest.test(r.source_artifact_hash)) return false;
  const prefix = "stages/ingest-crawl/" + job.source_key + "/";
  for (const p of paths) {
    if (typeof p.artifact !== "string" || !p.artifact.startsWith(prefix)
        || !/^[a-f0-9]{64}\.json$/.test(p.artifact.slice(prefix.length))) return false;
  }
  if (r.policy_version === "worldcons.fr-es-staged-approval.v1")
    return r.discovery_candidate_id === next.candidate && r.source_evidence_ref === next.artifact
      && next.artifact === prefix + r.source_artifact_hash + ".json";
  return job.source_key === spain && r.policy_version === "worldcons.spain-p3-3-remaining-review.v1"
    && r.discovery_candidate_id === "hj-remaining:" + a.hj_id
    && r.source_evidence_ref === "core:spain-remaining-source:" + r.source_artifact_hash;
}

// Input is restricted to valid, matched terminal events and known errors by
// the caller. Keep both path observations bounded by the inventory cap.
export async function readSuccessors(ingest: D1RuntimeDatabase, candidates: Candidate[]) {
  const requests = [];
  const confirmed = new Set<string>();
  for (const item of candidates) {
    const { job, article } = item;
    for (const url of officialUrls(item)) {
      requests.push({ job: job.id, source: job.source_key, article: job.article_id,
        candidate: "native:" + (await digestText(job.source_key + "\u001f" + url)).slice(0, 32),
        url, before: job.content_hash, after: article.content_hash });
    }
  }
  if (!requests.length) return confirmed;
  const payload = JSON.stringify(requests);
  const paths = await e2eRows(ingest, pathSql, payload);
  if (paths.length > 192 || JSON.stringify(paths) !== JSON.stringify(await e2eRows(ingest, pathSql, payload)))
    throw Error("health.successor_changed");
  for (const item of candidates) {
    if (provesSuccessor(item, paths.filter(p => p.job === item.job.id))) confirmed.add(item.job.id);
  }
  return confirmed;
}
