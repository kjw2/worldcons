/** Offline compiler. Input case bodies stay in the scratch directory. */
import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import audit from "../docs/operations/worldcons-spain-p3-3-disposition-audit-20261204.json";
import batch1 from "../docs/operations/worldcons-spain-p3-3-batch1-source-recheck-20261204.json";
import batch2 from "../docs/operations/worldcons-spain-p3-3-batch2-source-recheck-20261205.json";
import six from "../docs/operations/worldcons-spain-p3-3-priority-six-evidence-20261205.json";
import {
  hashSpainSnapshot, spainRemainingAliases, type SpainSnapshot, type SpainSnapshotRow as Row,
} from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { compactSpanish, cleanSpainStructuredOrder, spainCorrectionSha } from "@/lib/ingest/spain-published-correction";
import type { SpainPriorityOfficial } from "@/lib/ingest/spain-priority-correction";
import {
  buildSpainRemainingSummary, inspectSpainRemainingSource, SPAIN_REMAINING_BASE, SPAIN_REMAINING_BUNDLE_SCHEMA,
  SPAIN_REMAINING_COHORT_HASH, SPAIN_REMAINING_HJ32134,
  SpainRemainingReviewSchema, spainRemainingOldSummaries, validateSpainRemainingAlias, validateSpainRemainingCore,
  type SpainRemainingBundle, type SpainRemainingEntry, type SpainRemainingLedgerRow, type SpainRemainingReview,
  type SpainRemainingSource,
} from "@/lib/ingest/spain-remaining-review";

const earlier = new Set([...batch1.records, ...batch2.records, ...six.records].map(row => row.id));
const targets = audit.rows.filter(row => !earlier.has(row.id)).sort((a, b) => Number(a.hj) - Number(b.hj));
type Target = typeof targets[number];
type Read = (name: string) => Promise<unknown>;
type Issue = { file: string; hj?: number; id?: string; error: string };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 600);
const artifact = "docs/operations/worldcons-spain-p3-3-remaining-review.json";
const bodyHash = (value: unknown) => {
  if (typeof value !== "string" || !value) throw Error("Missing exact body or summary bytes");
  return spainCorrectionSha(value);
};
const object = (value: unknown): Row => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Missing or invalid object");
  return value as Row;
};
const array = (value: unknown) => {
  if (!Array.isArray(value)) throw Error("Expected an array");
  return value as unknown[];
};

async function hashFieldsMatch(row: Row, fields: Record<string, unknown>) {
  for (const [key, value] of Object.entries(fields)) {
    if (await sha256Canonical(row[key]) !== await sha256Canonical(value)) throw Error("source-index mismatch:" + key);
  }
}

export async function compileSpainRemainingCase(read: Read, target: Target, cohort: Row, index: Row, review: SpainRemainingReview, shard: number) {
  const { id, version_id: versionId } = target;
  const hj = Number(target.hj);
  if (cohort.id !== id || cohort.hj !== hj || cohort.versionId !== versionId || review.id !== id
    || review.hj !== hj || review.versionId !== versionId || index.hj !== hj || index.id !== id || index.versionId !== versionId) {
    throw Error("Reviewed version or target differs from the tracked cohort");
  }
  if (review.decision !== "correct" && (review.draft || review.orderReconciliation)) {
    throw Error("Only a correction can carry a draft or order reconciliation");
  }
  if (review.decision === "correct" && !review.draft) throw Error("Correction draft missing");
  if (review.decision !== "blocked" && !review.orderKo) throw Error("Reviewed operative order missing");

  const [coreInput, officialInput] = await Promise.all([read("core-" + hj), read("official-" + hj)]);
  const core = object(coreInput) as SpainSnapshot & { owners: Row[] };
  const official = object(officialInput) as unknown as SpainPriorityOfficial;
  const { a, p, v, priorPolicy } = await validateSpainRemainingCore(core, id, hj, versionId);
  const currentSummaries = spainRemainingOldSummaries(a, v);
  const [archivedBodyHash, archivedSummaryHash, coreBodyHash, coreSummaryHash, officialBodyHash] = await Promise.all([
    bodyHash(v.cleaned_text), bodyHash(v.summary_json), bodyHash(a.cleaned_text), bodyHash(a.summary_json), bodyHash(official.text),
  ]);
  if (archivedBodyHash !== target.bodyHash || archivedSummaryHash !== target.summaryHash || v.content_hash !== target.version_hash
    || String(p.revision) !== target.pub_revision || (core.gh?.generation_id ?? null) !== target.generation_id) {
    throw Error("Immutable snapshot or publication/generation revision differs from the tracked audit");
  }
  if (cohort.bodySame !== (a.cleaned_text === v.cleaned_text) || cohort.summarySame !== (a.summary_json === v.summary_json)
    || cohort.managed !== Boolean(core.gh) || cohort.priorPolicy !== priorPolicy
    || cohort.priorState !== (core.pr?.state ?? null) || cohort.published !== true || cohort.currentHeads !== true) {
    throw Error("Cohort state does not match the captured Core snapshot");
  }
  for (const [key, value] of Object.entries(cohort)) {
    if (await sha256Canonical(index[key]) !== await sha256Canonical(value)) throw Error("source-index cohort mismatch:" + key);
  }
  await hashFieldsMatch(index, {
    state: "fetched", officialTitle: official.candidate.title, officialDate: official.candidate.publishedAt,
    ecli: official.detailIdentity?.ecli, restricted: official.explicitlyRestricted, bodyHash: archivedBodyHash,
    coreBodyHash, officialBodyHash, summaryHash: archivedSummaryHash, coreSummaryHash,
    officialOrderHash: await spainCorrectionSha(compactSpanish(cleanSpainStructuredOrder(official.sections.disposition))),
    currentExact: a.cleaned_text === official.text, archivedExact: v.cleaned_text === official.text,
    officialSectionChars: Object.fromEntries(Object.entries(official.sections).map(([key, value]) => [key, value.length])),
    coreRiskFlags: currentSummaries.core.riskFlags, publishedRiskFlags: currentSummaries.archived.riskFlags,
  });

  const aliasId = spainRemainingAliases[hj];
  const owners = array(core.owners).map(object);
  const expectedOwners = [id, ...(aliasId ? [aliasId] : [])].sort();
  if (cohort.owners !== owners.length || JSON.stringify(owners.map(row => row.id).sort()) !== JSON.stringify(expectedOwners)) {
    throw Error("Unexpected official owner set");
  }
  const owner = owners.find(row => row.id === id)!;
  if (owner.state !== "published" || owner.version_id !== versionId || Number(owner.revision) !== Number(p.revision)
    || owner.original_url !== a.original_url || owner.canonical_url !== a.canonical_url || owner.content_hash !== a.content_hash) {
    throw Error("Public owner snapshot mismatch");
  }
  let alias: SpainRemainingEntry["evidence"]["alias"] = null;
  if (aliasId) {
    const captured = object(await read("alias-" + hj));
    const snapshot = object(captured.snapshot) as SpainSnapshot;
    validateSpainRemainingAlias(snapshot, aliasId, hj);
    const counts = object(captured.search);
    const observed = owners.find(row => row.id === aliasId)!;
    if (counts.docs !== 0 || counts.fts !== 0 || observed.state !== (snapshot.p?.state ?? null)
      || observed.version_id !== (snapshot.v?.id ?? null) || observed.revision !== (snapshot.p?.revision ?? null)
      || observed.content_hash !== snapshot.a?.content_hash || observed.canonical_url !== snapshot.a?.canonical_url
      || observed.original_url !== snapshot.a?.original_url) throw Error("Alias owner or Search observation mismatch");
    alias = { id: aliasId, snapshots: await hashSpainSnapshot(snapshot), search: { docs: 0, fts: 0 } };
  }
  let orderReconciliation = review.orderReconciliation;
  const observedOrder = SPAIN_REMAINING_HJ32134;
  if (!orderReconciliation && hj === observedOrder.hj && review.decision === "correct") {
    for (const reason of review.findings) {
      if (await sha256Canonical(reason) === observedOrder.findingHash) {
        orderReconciliation = { archivedOrderHash: observedOrder.archivedOrderHash, officialOrderHash: observedOrder.officialOrderHash, reason };
        break;
      }
    }
  }
  const anchors = {
    reasonAnchors: review.reasonAnchors ?? [], opinionAnchors: review.opinionAnchors ?? [],
    ...(orderReconciliation ? { orderReconciliation } : {}),
  };
  const reviewHash = await sha256Canonical(review);
  let source: SpainRemainingSource | null = null;
  let sourceException: string | null = null;
  try {
    source = await inspectSpainRemainingSource(hj, a, v, official, anchors);
  } catch (error) {
    // Editorial blocks can explicitly record unresolved source evidence.
    // Malformed or inexact anchors supplied by a reviewer are still errors.
    if (review.decision !== "blocked" || /anchor_mismatch/u.test(message(error))) throw error;
    sourceException = message(error);
  }
  if (source) await hashFieldsMatch(index, {
    sourceIdentity: true, archiveOrder: source.archivedOrderHash === source.officialOrderHash,
    format: source.archivedFormat === "html" ? "html" : "api",
  });
  let correction: SpainRemainingEntry | null = null;
  if (review.decision === "correct" && source && review.draft) {
    const draft = { ...review.draft, ...anchors };
    const summary = await buildSpainRemainingSummary(a, v, draft);
    correction = { evidence: {
      id, hj, versionId, versionRevision: Number(v.revision), publicationId: String(p.id), publicationRevision: Number(p.revision),
      reviewHash, priorPolicy, priorGenerationId: core.gh ? String(core.gh.generation_id) : null,
      snapshots: await hashSpainSnapshot(core), alias, source, correctedSummaryHash: await sha256Canonical(summary),
    }, draft };
  }
  const row: SpainRemainingLedgerRow = {
    id, hj, versionId, shard, decision: review.decision, reviewHash,
    coreHash: await sha256Canonical(coreInput), officialHash: await sha256Canonical(officialInput),
    sourceIndexHash: await sha256Canonical(index), sourceProofHash: source ? await sha256Canonical(source) : null,
    correctionHash: correction ? await sha256Canonical(correction) : null,
    findings: review.findings, orderKo: review.orderKo ?? null, sourceException,
  };
  return { row, correction };
}

export async function compileSpainRemainingReview(read: Read): Promise<{ bundle: SpainRemainingBundle | null; issues: Issue[] }> {
  if (targets.length !== 117 || new Set(targets.map(row => row.id)).size !== 117
    || new Set(targets.map(row => row.hj)).size !== 117
    || await sha256Canonical(targets.map(row => ({ id: row.id, hj: Number(row.hj), versionId: row.version_id })))
      !== SPAIN_REMAINING_COHORT_HASH) throw Error("Tracked cohort differs from the pinned 117-case audit");
  const issues: Issue[] = [];
  const get = async (file: string) => {
    try { return await read(file); } catch (error) { issues.push({ file, error: message(error) }); return null; }
  };
  const files = await Promise.all(["cohort", "source-index", ...Array.from({ length: 9 }, (_, i) => "review-shard-" + (i + 1))].map(get));
  function indexTargets(input: unknown, file: string) {
    const byHj = new Map<number, Row>();
    if (input === null) return byHj;
    try {
      const rows = array(input);
      if (rows.length !== 117) issues.push({ file, error: "Expected exactly 117 rows" });
      for (const raw of rows) {
        const row = object(raw), hj = Number(row.hj);
        const target = targets.find(target => Number(target.hj) === hj);
        if (!target || row.id !== target.id || byHj.has(hj)) {
          issues.push({ file, hj, error: "Unknown, mismatched or repeated target" });
        } else byHj.set(hj, row);
      }
    } catch (error) { issues.push({ file, error: message(error) }); }
    return byHj;
  }
  const cohort = indexTargets(files[0], "cohort");
  const index = indexTargets(files[1], "source-index");
  const rows: SpainRemainingLedgerRow[] = [];
  const corrections: SpainRemainingEntry[] = [];
  for (const [i, input] of files.slice(2).entries()) {
    const shard = i + 1, file = "review-shard-" + shard;
    const assigned = targets.slice(i * 13, shard * 13);
    const reviews = new Map<number, SpainRemainingReview>();
    try {
      const shardInput = object(input);
      const records = array(shardInput.records);
      if (shardInput.shard !== shard || records.length !== 13) issues.push({ file, error: "Expected shard number and exactly 13 reviews" });
      for (const raw of records) {
        const parsed = SpainRemainingReviewSchema.safeParse(raw);
        if (!parsed.success) {
          issues.push({ file, hj: Number((raw as Row | null)?.hj), error: "Review schema:" + parsed.error.issues
            .map(issue => issue.path.join(".") + "=" + issue.code).join(",") });
          continue;
        }
        const review = parsed.data;
        if (!assigned.some(target => target.id === review.id && Number(target.hj) === review.hj) || reviews.has(review.hj)) {
          issues.push({ file, hj: review.hj, id: review.id, error: "Unexpected or repeated review in shard" });
        } else reviews.set(review.hj, review);
      }
    } catch (error) {
      if (input !== null) issues.push({ file, error: message(error) });
    }
    for (const target of assigned) {
      const hj = Number(target.hj), id = target.id;
      const row = cohort.get(hj), source = index.get(hj), review = reviews.get(hj);
      if (!row || !source || !review) {
        issues.push({ file, hj, id, error: "Missing " + [!row && "cohort", !source && "source-index", !review && "review"]
          .filter(Boolean).join(", ") + " row" });
        continue;
      }
      try {
        const result = await compileSpainRemainingCase(read, target, row, source, review, shard);
        rows.push(result.row);
        if (result.correction) corrections.push(result.correction);
      } catch (error) { issues.push({ file, hj, id, error: message(error) }); }
    }
  }
  if (issues.length || rows.length !== 117) return { bundle: null, issues };
  const ledger = {
    cohortHash: await sha256Canonical(files[0]), sourceIndexHash: await sha256Canonical(files[1]),
    shardHashes: await Promise.all(files.slice(2).map(sha256Canonical)), rows,
  };
  return { bundle: {
    schema: SPAIN_REMAINING_BUNDLE_SCHEMA, base: SPAIN_REMAINING_BASE, ledgerHash: await sha256Canonical(ledger), ledger, corrections,
  }, issues };
}

async function main() {
  const [directory, mode, extra] = process.argv.slice(2);
  if (!directory || (mode !== undefined && mode !== "--write") || extra) {
    throw Error("Usage: node --import tsx scripts/compile-spain-remaining-review.ts <fixture-directory> [--write]");
  }
  const read: Read = async name => {
    const file = await readFile(join(directory, name + ".json"));
    if (file.length > 8_000_000) throw Error("Fixture exceeds size bound:" + name);
    return JSON.parse(file.toString("utf8").replace(/^\uFEFF/u, ""));
  };
  const { bundle, issues } = await compileSpainRemainingReview(read);
  for (const issue of issues) console.error(JSON.stringify(issue));
  if (!bundle) { process.exitCode = 1; return; }
  const output = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(output) > 1_500_000) throw Error("Compiled bundle exceeds size bound");
  if (mode === "--write") {
    const temp = artifact + "." + process.pid + ".tmp";
    await writeFile(temp, output, { flag: "wx" });
    await rename(temp, artifact);
  }
  const blocked = bundle.ledger!.rows.filter(row => row.decision === "blocked");
  for (const { hj, id, findings, sourceException } of blocked) console.log(JSON.stringify({ hj, id, blocked: true, findings, sourceException }));
  console.log(JSON.stringify({
    ledgerHash: bundle.ledgerHash, kept: 117 - blocked.length - bundle.corrections.length,
    corrected: bundle.corrections.length, blocked: blocked.length, written: mode === "--write",
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(message(error)); process.exitCode = 1; });
}
