/** Compile a candidate manifest from the production read-only capture. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { germanRawSnapshot, germanRowsHash, germanSnapshotTables, germanSummary, verifyGermanArchives,
  type GermanArchive, type GermanRow, type GermanTarget } from "@/lib/ingest/germany-legacy-correction";
import { auditTextKey, inspectCourtText, sha } from "./lib/germany-audit-official";

const dir = ".wrangler/germany-legacy-corrections";
const auditPath = "docs/operations/worldcons-germany-published-source-audit-20261206.json";
const dateTargets: Record<string, string> = {
  "08c8abf4": "2025-11-26", "6834d643": "2025-11-25", "81f88e04": "2025-11-14", "c57f69c4": "2025-10-01",
  "d308396a": "2025-11-14", "e546789e": "2025-11-20", "f091e598": "2025-11-26",
};
const docketNames: Record<string, string[]> = {
  "08c8abf4": ["1 BvR 2124/25"], "6834d643": ["1 BvR 2317/25"], "81f88e04": ["2 BvR 334/25"],
  "c57f69c4": ["1 BvR 1236/25"], "d308396a": ["1 BvR 2182/25"], "e546789e": ["1 BvR 1440/25", "1 BvR 1441/25"],
  "f091e598": ["2 BvR 1743/25"], "83efc521": ["2 BvE 7/20", "2 BvR 420/21"],
  "e57b654b": ["1 BvR 2098/26"], "c5ad4bb4": ["1 BvL 10/20"],
};

function peppArchiveLabels(core: string, previous: string) {
  const decisionTokens = (text: string) => {
    const start = text.indexOf("Leitsatz"), end = text.indexOf("European Case Law Identifier (ECLI):");
    assert.ok(start >= 0 && end > start);
    return auditTextKey(text.slice(start, end)).split(" ");
  };
  const greek = decisionTokens(core), latin = decisionTokens(previous);
  assert.equal(greek.length, latin.length);
  const differences = greek.flatMap((label, index) => label === latin[index] ? [] : [[label, latin[index]]]);
  const labels: Record<string, string> = { "(α)": "(a)", "(β)": "(b)", "(γ)": "(g)" };
  assert.equal(differences.length, 9);
  assert.ok(differences.every(([label, rendered]) => labels[label] === rendered));
  return { labelSubstitutions: differences.length, coreToPriorPublicLabels: labels };
}

async function main() {
  const [auditBytes, capture, freshDissent] = await Promise.all([
    readFile(auditPath), readFile(join(dir, "rows.json"), "utf8"),
    readFile(".wrangler/germany-legacy-dissent-official.json", "utf8"),
  ]);
  const audit = JSON.parse(auditBytes.toString("utf8"));
  const { rows, auditSha256 } = JSON.parse(capture) as { rows: Record<string, GermanRow[]>; auditSha256: string };
  assert.equal(auditSha256, sha(auditBytes));
  assert.equal(rows.article.length, Object.keys(docketNames).length);
  const targets: GermanTarget[] = [];
  for (const article of rows.article) {
    const id = String(article.id), prefix = id.slice(0, 8);
    const kind = dateTargets[prefix] ? "date" : prefix === "83efc521" ? "pepp" : prefix === "e57b654b" ? "docket" : "dissent";
    assert.ok(docketNames[prefix]);
    const record = audit.records.find((row: { id: string }) => row.id === id);
    const snapshot = Object.fromEntries(Object.entries(germanSnapshotTables).map(([key, [, column]]) => [
      key, rows[key].filter(row => row[column] === (key === "sourcePolicy" ? "de-bverfg" : id)),
    ]));
    const [publication] = snapshot.publication;
    const previous = snapshot.version.find(row => row.id === publication.version_id)!;
    assert.equal(previous.id, record.version[0]);
    assert.equal(previous.content_hash, record.version[2]);
    assert.equal(sha(String(previous.cleaned_text)), record.text.sha256);
    assert.equal(sha(String(previous.summary_json)), record.text.summarySha256);
    assert.equal(sha(String(article.cleaned_text)), record.core.sha256);
    assert.equal(sha(String(article.summary_json)), record.core.summarySha256);
    assert.equal(previous.canonical_url, record.identity.url);
    const stage = audit.stageEvidence.find((row: { articleId: string }) => row.articleId === id && kind === "docket");
    const archives: GermanArchive[] = [];
    for (const [role, archive] of [["public", record.archive], ["core", record.coreArchive], ["staged", stage]] as const) {
      if (!archive || archive.status !== "archive_verified") continue;
      const bytes = await readFile(join(dir, archive.sha256 + ".json"));
      archives.push({ role, ref: archive.ref, sha256: archive.sha256, size: bytes.length, textSha256: archive.textSha256 });
    }
    const official = kind === "pepp" ? record.live : kind === "dissent" ? JSON.parse(freshDissent).records[0].live : null;
    const date = dateTargets[prefix] ?? record.identity.date;
    const marker = inspectCourtText(String(previous.cleaned_text));
    const dockets = docketNames[prefix];
    assert.deepEqual(marker.headerDockets, dockets.map(docket => docket.replaceAll(" ", "").toLowerCase()).sort());
    assert.ok(marker.dates.includes(date) || marker.announcedDate === date);
    const titleDate = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "UTC" }).format(new Date(date));
    assert.equal(previous.original_title, "Beschluss vom " + titleDate);
    if (kind === "date") {
      assert.notEqual(date, record.identity.date);
      assert.equal(record.archive.cleanedExact, true);
      assert.equal(article.cleaned_text, previous.cleaned_text);
      assert.equal(article.summary_json, previous.summary_json);
      assert.equal(article.raw_text_storage_ref, previous.raw_text_storage_ref);
      assert.equal(article.raw_text_blob_size, previous.raw_text_blob_size);
    }
    if (official) {
      assert.equal(official.status, "fetched_identity_verified");
      assert.equal(official.markers.ecli, record.identity.ecli);
      assert.ok(official.markers.dates.includes(date));
    }
    let renderComparison;
    if (kind === "pepp") {
      assert.deepEqual(official.markers.headerDockets, marker.headerDockets);
      assert.deepEqual(official.markers.citationDockets, ["2bve7/20"]);
      assert.equal(official.markers.sequentialParagraphs, 157);
      assert.equal(marker.sequentialParagraphs, 157);
      assert.equal(record.coreArchive.markers.sequentialParagraphs, 157);
      assert.equal(record.archive.markers.orderHash, record.coreArchive.markers.orderHash);
      const renders = [record.archive, record.coreArchive].map(row => row.markers.citationDockets);
      assert.deepEqual(renders, [["2bve5/26", "2bvr420/21"], ["2bve5/26", "2bvr420/21"]]);
      const [publicRaw, coreRaw] = await Promise.all(archives.map(async archive =>
        JSON.parse(await readFile(join(dir, archive.sha256 + ".json"), "utf8")) as string));
      renderComparison = peppArchiveLabels(coreRaw, publicRaw);
      assert.deepEqual(peppArchiveLabels(String(article.cleaned_text), String(previous.cleaned_text)), renderComparison);
    }
    if (kind === "dissent") {
      assert.equal(official.markers.decisionHash, marker.decisionHash);
      assert.equal(official.sectionExact && official.coreSectionExact && official.orderExact, true);
      assert.deepEqual(official.sections.opinionAnchors, [21]);
      assert.equal(official.sections.reasonAnchors, 103);
      assert.match(auditTextKey(String(previous.cleaned_text)).split("European Case Law Identifier")[0].trimEnd().slice(-60), /Ott Eifert Meßling$/u);
    }
    const target: GermanTarget = {
      id, kind, versionId: String(previous.id), publicationId: String(publication.id), versionRevision: Number(previous.revision),
      publicationRevision: Number(publication.revision), previousDate: record.identity.date,
      date, url: record.identity.url, ecli: record.identity.ecli.replace("bverfg", "BVerfG").replace("ecli:de", "ECLI:DE"),
      title: String(previous.original_title), dockets, slug: String(article.slug),
      coreHash: article.content_hash as string | null, coreBodyHash: record.core.sha256,
      coreRawHash: await sha256Canonical(germanRawSnapshot(article)),
      previousBodyHash: record.text.sha256, previousSummaryHash: record.text.summarySha256,
      revisedSummaryHash: sha(germanSummary(kind, String(previous.summary_json))),
      history: Object.fromEntries(await Promise.all(snapshot.version.map(async row => [String(row.id), await sha256Canonical(row)]))),
      snapshots: Object.fromEntries(await Promise.all(Object.entries(snapshot).map(async ([key, values]) => [key, await germanRowsHash(values)]))),
      archives,
      ...(stage ? { stage: { id: stage.jobId, canonicalHash: stage.canonicalHash,
        rowHash: await sha256Canonical(rows.stage.find(row => row.id === stage.jobId)) } } : {}),
      evidence: {
        archivedDecision: marker,
        ...(record.coreArchive ? { coreArchiveDecision: record.coreArchive.markers } : {}),
        ...(renderComparison ? { renderComparison, archivedCitationTypo: "2 BvE 5/26" } : {}),
        ...(official ? { independentOfficial: official } : {}),
        ...(kind === "docket" ? { erroneousDocket: "1 BvR 1090/24" } : {}),
        ...(kind === "date" ? { review: "All Korean summary fields checked. No incorrect decision date stated." } : {}),
      },
    };
    await verifyGermanArchives(target, async ref => {
      const archive = archives.find(row => row.ref === ref)!;
      return new Uint8Array(await readFile(join(dir, archive.sha256 + ".json"))).buffer;
    }, article, previous);
    targets.push(target);
  }
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    auditHead: "12e622e956fd0e951dd5ed10f75a59f349e02075", auditSha256, targets,
  }, null, 2) + "\n");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
