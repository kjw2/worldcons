/** Read-only completion audit for the exact reviewed Spain P3-3 cohort. */
import { execFile } from "node:child_process";
import { writeFile, rename } from "node:fs/promises";
import { promisify } from "node:util";
import bundle from "../docs/operations/worldcons-spain-p3-3-remaining-review.json";
import { readCore } from "./audit-spain-long-dispositions";

const POLICY = "worldcons.spain-p3-3-remaining-review.v1";
const quote = (v: string) => "'" + v.replaceAll("'", "''") + "'";
const list = (v: string[]) => v.map(quote).join(",");
const run = promisify(execFile);
type Row = Record<string, unknown>;
async function readSearch(sql: string): Promise<Row[]> {
  if (!/^SELECT\s/iu.test(sql)) throw Error("read_only");
  const { stdout } = await run(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "d1", "execute", "worldcons_search", "--remote", "--yes", "--json",
    "--config", "workers/async-pipeline/wrangler.jsonc", "--command", sql,
  ], { encoding: "utf8", timeout: 60000, maxBuffer: 24 * 1024 * 1024, windowsHide: true });
  for (const m of stdout.matchAll(/^[\[{]/gmu)) {
    try {
      const r = JSON.parse(stdout.slice(m.index));
      if (Array.isArray(r) && r.length === 1 && r[0].success === true && Array.isArray(r[0].results)) return r[0].results;
    } catch { /* Ignore Wrangler preamble. */ }
  }
  throw Error("search_read_failed");
}
const progressSql = `SELECT pr.state,count(*) n,sum(pr.last_error_code IS NOT NULL) errors,max(pr.verified_at) latest
  FROM e2e_generation_heads_v1 h JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id
  JOIN e2e_generation_progress_v1 pr ON pr.generation_id=g.generation_id
  WHERE g.policy_version=${quote(POLICY)} GROUP BY 1`;

async function main() {
  const targets = bundle.corrections.map(x => x.evidence);
  const keeps = bundle.ledger.rows.filter(x => x.decision === "keep");
  if (targets.length !== 114 || keeps.length !== 3 || bundle.ledger.rows.length !== 117) throw Error("unexpected_cohort");
  const deadline = Date.now() + 360000;
  for (;;) {
    const progress = await readCore(progressSql);
    console.log(JSON.stringify({ progress }));
    if (progress.some(r => Number(r.errors) !== 0 || !["completed_verified", "search_pending"].includes(String(r.state)))) throw Error("verification_failure");
    if (progress.some(r => r.state === "completed_verified" && Number(r.n) === targets.length)) break;
    if (Date.now() >= deadline) throw Error("verification_still_pending");
    await new Promise(resolve => setTimeout(resolve, 10000));
  }
  const [core, search] = await Promise.all([
    readCore(`SELECT g.article_id,g.generation_id,g.expected_version_id,g.expected_version_revision,g.expected_publication_revision,
      p.version_id,p.revision publication_revision,p.state publication_state,v.revision version_revision,v.parent_version_id,old.id archived_id,
      a.cleaned_text IS v.cleaned_text body_match,a.summary_json IS v.summary_json summary_match,h3.current_version_id p3_head,
      h4.current_version_id v4_head,json_extract(v.summary_json,'$.riskFlags') risks,
      json_extract(v.source_metadata,'$.spainRemainingCorrection.ledgerHash') ledger_hash,
      json_extract(v.source_metadata,'$.spainRemainingCorrection.correctedSummaryHash') corrected_summary_hash,
      json_extract(ap.evidence_document,'$.humanApproval') human_approval,json_extract(ap.evidence_document,'$.legalAccuracyVerified') legal_certified,
      pr.state,pr.last_error_code,pr.verified_at,o.status outbox_status,o.outbox_id,ev.result evidence_result,ev.evidence_id,
      ev.document_fingerprint,ev.fts_fingerprint
      FROM e2e_generation_heads_v1 h JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id
      JOIN e2e_generation_progress_v1 pr ON pr.generation_id=g.generation_id
      JOIN article_publications_p3 p ON p.article_id=g.article_id JOIN articles a ON a.id=g.article_id
      JOIN article_content_versions_p3 v ON v.id=p.version_id
      LEFT JOIN article_content_versions_p3 old ON old.id=v.parent_version_id AND old.article_id=v.article_id
      LEFT JOIN article_version_heads_p3 h3 ON h3.article_id=a.id LEFT JOIN article_revision_heads_v4 h4 ON h4.article_id=a.id
      LEFT JOIN e2e_approval_evidence_v1 ap ON ap.approval_key=g.approval_key
      LEFT JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=g.generation_id
      LEFT JOIN e2e_verification_evidence_v1 ev ON ev.generation_id=g.generation_id WHERE g.policy_version=${quote(POLICY)}`),
    readSearch(`SELECT sg.article_id,sg.generation_id,sg.version_id,sg.publication_revision,sg.publication_state,sg.tombstone,
      sg.document_fingerprint,sg.fts_fingerprint,CASE WHEN d.article_id IS NOT NULL AND d.publication_state='published' THEN 1 ELSE 0 END document_present,
      coalesce(f.n,0) fts_count FROM e2e_search_generation_guards_v1 sg LEFT JOIN search_documents d ON d.article_id=sg.article_id
      LEFT JOIN (SELECT article_id,count(*) n FROM search_fts GROUP BY article_id) f ON f.article_id=sg.article_id
      WHERE sg.policy_version=${quote(POLICY)}`),
  ]);
  if (core.length !== targets.length || search.length !== targets.length) throw Error("cohort_count_mismatch");
  const receipts = targets.map(t => {
    const c = core.find(r => r.article_id === t.id), s = search.find(r => r.article_id === t.id);
    if (!c || !s || c.parent_version_id !== t.versionId || c.archived_id !== t.versionId
      || c.version_id !== c.expected_version_id || c.version_id !== c.p3_head || c.version_id !== c.v4_head
      || Number(c.version_revision) !== t.versionRevision + 1 || Number(c.publication_revision) !== t.publicationRevision + 1
      || Number(c.expected_version_revision) !== t.versionRevision + 1 || Number(c.expected_publication_revision) !== t.publicationRevision + 1
      || c.publication_state !== "published" || c.body_match !== 1 || c.summary_match !== 1 || c.risks !== "[]"
      || c.ledger_hash !== bundle.ledgerHash || c.corrected_summary_hash !== t.correctedSummaryHash || c.human_approval !== 0 || c.legal_certified !== 0
      || c.state !== "completed_verified" || c.last_error_code != null || c.outbox_status !== "verified"
      || c.evidence_result !== "completed_verified" || !c.verified_at || !c.evidence_id
      || s.generation_id !== c.generation_id || s.version_id !== c.version_id || Number(s.publication_revision) !== t.publicationRevision + 1
      || s.publication_state !== "published" || s.tombstone !== 0 || s.document_present !== 1 || s.fts_count !== 1
      || s.document_fingerprint !== c.document_fingerprint || s.fts_fingerprint !== c.fts_fingerprint)
      throw Error("completion_mismatch:HJ " + t.hj);
    return { hj: t.hj, articleId: t.id, previousVersionId: t.versionId, versionId: c.version_id,
      versionRevision: Number(c.version_revision), publicationRevision: Number(c.publication_revision), generationId: c.generation_id,
      outboxId: c.outbox_id, verificationEvidenceId: c.evidence_id, verifiedAt: c.verified_at, status: c.state,
      documentFingerprint: c.document_fingerprint, ftsFingerprint: c.fts_fingerprint };
  });
  const kept = await readCore("SELECT article_id,version_id,state FROM article_publications_p3 WHERE article_id IN (" + list(keeps.map(r => r.id)) + ")");
  if (kept.length !== 3 || keeps.some(k => !kept.some(p => p.article_id === k.id && p.version_id === k.versionId && p.state === "published"))) throw Error("kept_version_changed");
  const aliases = targets.filter(t => t.alias).map(t => ({ hj: t.hj, id: t.alias!.id }));
  const aliasRows = await readCore("SELECT a.id,p.version_id,p.state FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.id IN (" + list(aliases.map(a => a.id)) + ")");
  const aliasSearch = await readSearch("SELECT (SELECT count(*) FROM search_documents WHERE article_id IN (" + list(aliases.map(a => a.id)) + ")) documents,(SELECT count(*) FROM search_fts WHERE article_id IN (" + list(aliases.map(a => a.id)) + ")) fts");
  if (aliasRows.length !== 7 || aliases.some(a => !aliasRows.some(r => r.id === a.id && (a.hj === 32086 ? r.state === null : r.state === "withdrawn"))) || aliasSearch[0].documents !== 0 || aliasSearch[0].fts !== 0) throw Error("alias_changed");
  const priorIds = targets.flatMap(t => t.priorGenerationId ? [t.priorGenerationId] : []);
  const [prior] = await readCore("SELECT count(*) n FROM e2e_generations_v1 g JOIN e2e_generation_progress_v1 pr ON pr.generation_id=g.generation_id JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=g.generation_id JOIN e2e_verification_evidence_v1 e ON e.generation_id=g.generation_id WHERE pr.state='completed_verified' AND o.status='verified' AND e.result='completed_verified' AND g.generation_id IN (" + list(priorIds) + ")");
  if (Number(prior.n) !== 25 || priorIds.length !== 25) throw Error("prior_evidence_missing");
  const preceding = await readCore("SELECT g.policy_version,pr.state,count(*) n FROM e2e_generation_heads_v1 h JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id JOIN e2e_generation_progress_v1 pr ON pr.generation_id=g.generation_id WHERE g.policy_version IN ('worldcons.spain-published-summary-correction.v1','worldcons.spain-p3-3-snapshot-correction.v1') GROUP BY 1,2");
  if (preceding.some(r => r.state !== "completed_verified") || preceding.reduce((n,r) => n + Number(r.n),0) !== 58) throw Error("preceding_cohort_changed");
  const counts = (await readCore("SELECT (SELECT count(*) FROM articles) articles,(SELECT count(*) FROM article_publications_p3 WHERE state='published') published"))[0];
  const searchCounts = (await readSearch("SELECT (SELECT count(*) FROM search_documents) documents,(SELECT count(*) FROM search_fts) fts"))[0];
  if (counts.published !== searchCounts.documents || counts.published !== searchCounts.fts) throw Error("publication_search_count_mismatch");
  const [clock] = await readCore("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') observed_at");
  const observedAt = String(clock.observed_at);
  if (!Number.isFinite(Date.parse(observedAt)) || receipts.some(r => Date.parse(String(r.verifiedAt)) > Date.parse(observedAt))) throw Error("completion_clock_mismatch");
  const result = { schema: "worldcons.spain-p3-3-production-completion.v1", observedAt,
    ledgerHash: bundle.ledgerHash, reviewCount: 117, correctedCount: 114, keptCount: 3, blockedCount: 0,
    completedVerifiedCount: receipts.length, previousCompletedVerifiedCount: 58, priorEvidencePreserved: Number(prior.n),
    allReviewedCount: 175, allCorrectedCount: 172, humanApproval: false, legalAccuracyVerified: false,
    kept: keeps.map(k => ({ hj: k.hj, articleId: k.id, versionId: k.versionId })),
    aliases: aliases.map(a => ({ ...a, state: aliasRows.find(r => r.id === a.id)?.state, searchDocuments: 0, searchFts: 0 })),
    counts, searchCounts, receipts };
  const out = process.argv[2];
  if (out) { await writeFile(out + ".tmp", JSON.stringify(result,null,2) + "\n"); await rename(out+".tmp",out); }
  console.log(JSON.stringify({ ...result, receipts: receipts.length, latestVerified: receipts.map(r => String(r.verifiedAt)).sort().at(-1) }));
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode=1; });
