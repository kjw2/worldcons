/** Read-only replay of the reviewed 2026-12-15 proposals. Never output case bodies. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { getObject, select } from "./audit-germany-published-sources";
import { sha } from "./lib/germany-audit-official";
import { reasonReview, verifyPinpointRelease } from "../lib/ingest/neuris-pinpoint";
import { parseNeurisDetail, type NeurisIdentity } from "../workers/async-pipeline/src/neuris-bverfg";
import { NEURIS_TEXT_POLICY } from "../workers/async-pipeline/src/neuris-text";

const ledger = "docs/operations/worldcons-neuris-pinpoint-candidates-20261215.jsonl";
const digest = "852d283ddf9e8ccc8e7fca497c9e4ad82c8d35958000705e3813b5773edaf5e6";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
type Candidate = {
  schema: string; textPolicy: string; approved: boolean; doc: string;
  articleId: string; versionId: string; normalizedRef: string; apiRef: string;
  beforeSha256: string; afterSha256: string; beforeLength: number; afterLength: number;
  unchangedSuffixLength: number; unchangedSuffixSha256: string | null;
  references: number; replacements: [number, number, string][];
};
type Published = { article: string; version: string; doc: string; ref: string; body: string };
function check(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}

export function verifyCandidate(row: Candidate, current: string, previous: string, corrected: string) {
  check(row.schema === "worldcons.neuris-pinpoint-candidate.v1" && row.textPolicy === NEURIS_TEXT_POLICY &&
    row.approved === false, "unexpected_policy");
  check(current.length === row.beforeLength && sha(current) === row.beforeSha256 &&
    current.startsWith(previous), "publication_changed");
  const suffix = current.slice(previous.length);
  check(suffix.length === row.unchangedSuffixLength && (suffix ? sha(suffix) : null) === row.unchangedSuffixSha256,
    "supplement_changed");
  check(row.references > 0 && row.replacements.length === row.references, "count_mismatch");
  let output = current;
  let boundary = previous.length;
  for (const [at, width, insert] of [...row.replacements].reverse()) {
    check(Number.isInteger(at) && at >= 0 && at < boundary && (width === 0 || width === 1) &&
      at + width <= boundary && current.slice(at, at + width) === " ".repeat(width) &&
      /^ *<(?:[A-D]|\d[0-9,. Rnf]*)> *$/u.test(insert), "invalid_edit");
    output = output.slice(0, at) + insert + output.slice(at + width);
    boundary = at;
  }
  check(output === corrected + suffix && output.length === row.afterLength && sha(output) === row.afterSha256,
    "replay_mismatch");
}

async function sealed<T>(ref: string): Promise<T> {
  const bytes = await getObject(ref);
  check(ref.endsWith("/" + sha(bytes) + ".json"), "archive_changed");
  return JSON.parse(bytes.toString("utf8"));
}

async function active(rows: Candidate[]) {
  const ids = rows.map(r => "'" + r.articleId + "'").join(",");
  const found = await select<Published>(`SELECT p.article_id article,p.version_id version,a.canonical_url doc,
    json_extract(a.source_metadata,'$.neurisPromotion.normalizedRef') ref,v.cleaned_text body
    FROM article_publications_p3 p JOIN articles a ON a.id=p.article_id
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
    WHERE p.state='published' AND a.source_key='de-bverfg' AND p.article_id IN (` + ids + ")");
  check(found.length === rows.length, "missing_publication");
  const snapshots: { version: string; body: string }[] = [];
  for (const r of rows) {
    const item = found.find(v => v.article === r.articleId);
    check(item && item.ref === r.normalizedRef && item.doc ===
      "https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/" + r.doc, "owner_changed");
    if (item.version === r.versionId) {
      check(sha(item.body) === r.beforeSha256, "publication_changed");
      snapshots.push({ version: item.version, body: item.body });
      continue;
    }
    // A correction must be the exact approved child of the pinned version.
    // Keep replaying edits against its immutable parent, never the new text.
    check(uuid.test(item.version) && sha(item.body) === (reasonReview(r.articleId)?.expected ?? r.afterSha256), "unrecognized_successor");
    const versions = await select<Record<string, unknown>>(`SELECT * FROM article_content_versions_p3
      WHERE article_id='${r.articleId}' AND id IN ('${r.versionId}','${item.version}')`);
    const parent = versions.find(v => v.id === r.versionId);
    const next = versions.find(v => v.id === item.version);
    const evidence = await select<Record<string, unknown>>(`SELECT e.* FROM article_publications_p3 p
      JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id
      JOIN e2e_generations_v1 g ON g.article_id=h.article_id AND g.generation_id=h.generation_id
        AND g.expected_version_id=p.version_id AND g.expected_publication_id=p.id
        AND g.expected_publication_revision=CAST(p.revision AS INTEGER)
        AND g.expected_version_revision=CAST(p.revision AS INTEGER) AND g.expected_publication_state=p.state
        AND g.approval_mode='automatic'
      JOIN e2e_approval_evidence_v1 e ON e.approval_key=g.approval_key AND e.article_id=p.article_id
        AND e.policy_version=g.policy_version AND e.evidence_ref=g.approval_evidence_ref
        AND e.source_artifact_ref=g.source_evidence_ref AND e.approval_snapshot_hash=g.approval_snapshot_hash
        AND e.source_content_hash=g.source_content_hash AND e.pipeline_run_id=g.pipeline_run_id
      JOIN e2e_generation_progress_v1 z ON z.generation_id=g.generation_id AND z.state='completed_verified'
      JOIN e2e_verification_evidence_v1 ev ON ev.generation_id=g.generation_id AND ev.result='completed_verified'
      WHERE p.article_id='${r.articleId}' AND p.version_id='${item.version}' AND p.state='published'`);
    check(parent && typeof parent.cleaned_text === "string" && next && next.cleaned_text === item.body &&
      evidence.length === 1 && await verifyPinpointRelease(parent, next, evidence[0]), "unverified_successor");
    snapshots.push({ version: item.version, body: parent.cleaned_text });
  }
  return snapshots;
}

async function main() {
  check(process.argv.length === 3 && process.argv[2] === "--remote", "expected_remote_flag");
  const data = (await readFile(ledger, "utf8")).replace(/\r\n/gu, "\n").trimEnd() + "\n";
  check(sha(data) === digest, "ledger_changed");
  const rows: Candidate[] = data.trim().split("\n").map(line => JSON.parse(line));
  check(rows.length === 8 && rows.every(r => uuid.test(r.articleId) && uuid.test(r.versionId)) &&
    new Set(rows.map(r => r.articleId)).size === rows.length, "invalid_ledger");
  const before = await active(rows);
  for (const [i, r] of rows.entries()) {
    const normalized = await sealed<{ identity: NeurisIdentity; rawRef: string }>(r.normalizedRef);
    check(normalized.rawRef === r.apiRef && normalized.identity.documentNumber === r.doc, "lineage_changed");
    const raw = await sealed<unknown>(r.apiRef);
    verifyCandidate(r, before[i].body, parseNeurisDetail(raw, normalized.identity, true, "legacy").body,
      parseNeurisDetail(raw, normalized.identity, true, NEURIS_TEXT_POLICY).body);
  }
  const after = await active(rows);
  check(before.every((v, i) => v.version === after[i].version && v.body === after[i].body), "publication_changed");
  const corrected = rows.filter((r, i) => r.versionId !== after[i].version);
  console.log(JSON.stringify({ ledgerSha256: digest, verified: rows.length, publishedChanges: 0,
    verifiedSuccessors: corrected.length, restoredReferences: corrected.reduce((n, r) => n + r.references, 0),
    references: rows.reduce((n, r) => n + r.references, 0),
    preservedSuffixChars: rows.reduce((n, r) => n + r.unchangedSuffixLength, 0) }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(e => {
    console.error(/^[a-z_]+$/u.test(e?.message ?? "") ? e.message : "remote_verification_failed");
    process.exitCode = 1;
  });
}
