/** Compile reviewed metadata and summaries from local production and court captures. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { load } from "cheerio";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { germanEcliSummary, type GermanOfficialArtifact } from "@/lib/ingest/germany-ecli-correction";
import {
  germanObject, germanRawSnapshot, germanRowsHash, germanSnapshotTables,
  type GermanEcliTarget, type GermanSnapshot,
} from "@/lib/ingest/germany-legacy-correction";
import { bverfgDecisionIdentity } from "@/lib/ingest/official-source-verify";
import { auditTextKey, inspectCourtText, inspectOfficialSections, officialMainText, sha } from "./lib/germany-audit-official";
import { reviewGermanEcliSummary } from "./lib/germany-ecli-summary";

const dir = ".wrangler/germany-ecli";
const diagnostics = "docs/operations/worldcons-germany-priority-diagnostics-20261206.md";
const auditPath = "docs/operations/worldcons-germany-published-source-audit-20261206.json";
const auditHead = "a28880d789487df969818b30200408dcd6df3424";
const cohort = [
  ["35bd5456-1428-4aa6-a42d-f761c6299aab", ["2 BvR 79/21", "2 BvR 1766/21"], 8],
  ["7e389ed4-651d-4c22-af28-69384ad3cb1e", ["2 BvR 823/24"], 7],
  ["a79ed654-6204-41da-b709-ac8252ea78f7", ["2 BvL 19/23"], 1],
  ["c7a66080-da18-446b-b0db-eb6618e01914", ["2 BvC 48/23"], 1],
  ["dd2fe5b3-5fb7-4960-b08c-5debf5d7b19b", ["1 BvR 1710/24"], 17],
  ["de7240c8-335d-4726-95ad-2601f3c62309", ["2 BvL 13/23"], 1],
] as const;
const token = /\bECLI:DE:BVerfG:\d{4}:[a-z]{2}\d{8}\.[a-z0-9]+\b/giu;
const normalizedDocket = (docket: string) => docket.replace(/\s+/gu, "").toLowerCase();
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));
const nonAdmissionTag = {
  previous: { tag_id: "df9a225c-fa7d-4c41-ba1a-2b27a027f6a1", slug: "7c7e3702", name: "헌법소원 각하",
    normalized_name: "헌법소원 각하", type: "topic" },
  revised: { tag_id: "01109227-dab2-4ada-a036-54c90770b1e7", slug: "ad96da01", name: "헌법소원 불수리",
    normalized_name: "헌법소원 불수리", type: "topic" },
};

function rulingBody(text: string) {
  const offset = text.search(/^[ \t]*BUNDESVERFASSUNGSGERICHT[ \t]*$/mu);
  assert.ok(offset >= 0);
  return auditTextKey(text.slice(offset));
}

async function artifact(id: string, format: "html" | "pdf", url: string) {
  const basename = join(dir, id);
  const bytes = await readFile(basename + "." + format);
  const receipt = await readJson(basename + (format === "pdf" ? ".pdf" : "") + ".proof.json");
  const hash = sha(bytes);
  assert.equal(receipt.sha256, hash);
  assert.equal(receipt.bytes, bytes.length);
  assert.equal(receipt.url, url);
  assert.match(receipt.robotsSha256, /^[a-f0-9]{64}$/u);
  assert.ok(receipt.spacingMs >= 30_000 && Number.isFinite(Date.parse(receipt.fetchedAt)));
  const result: GermanOfficialArtifact = {
    ref: `stages/bverfg-footer-provenance-v1/${format}/${hash}.${format}`,
    sha256: hash, size: bytes.length, url, fetchedAt: receipt.fetchedAt,
    robotsSha256: receipt.robotsSha256, spacingMs: receipt.spacingMs,
  };
  return { bytes, result };
}

async function main() {
  const audit = await readJson(auditPath);
  const { rows } = await readJson(join(dir, "rows.json")) as { rows: GermanSnapshot };
  assert.equal(rows.article.length, cohort.length);
  const targets: GermanEcliTarget[] = [];
  for (const [id, dockets, numberedReasons] of cohort) {
    const record = audit.records.find((row: { id: string }) => row.id === id);
    const snapshot = Object.fromEntries(Object.entries(germanSnapshotTables).map(([key, [, column]]) =>
      [key, rows[key].filter(row => row[column] === (key === "sourcePolicy" ? "de-bverfg" : id))]));
    const [article] = snapshot.article;
    const [publication] = snapshot.publication;
    const [catalog] = snapshot.catalog;
    const previous = snapshot.version.find(row => row.id === publication.version_id)!;
    const anchor = snapshot.version.find(row => row.id === catalog.source_anchor_version_id)!;
    const url = String(article.canonical_url);
    const identity = bverfgDecisionIdentity(url)!;
    const date = identity.publishedAt.slice(0, 10);
    const title = String(article.original_title);
    const body = String(previous.cleaned_text);
    const oldSummary = String(previous.summary_json);
    assert.equal(publication.state, "published");
    assert.equal(publication.revision, "1");
    assert.equal(previous.revision, "2");
    assert.equal(previous.id, record.version[0]);
    assert.equal(previous.content_hash, record.version[2]);
    assert.equal(previous.original_published_at, identity.publishedAt);
    assert.equal(article.original_published_at, identity.publishedAt);
    assert.equal(previous.canonical_url, url);
    assert.equal(record.identity.url, url);
    assert.equal(record.identity.ecli, identity.ecli.toLowerCase());
    assert.equal(germanObject(article.source_metadata).caseNumber, dockets[0]);
    assert.equal(article.cleaned_text, body);
    assert.equal(anchor.cleaned_text, body);
    assert.equal(anchor.version_role, "authoritative_source");
    assert.equal(catalog.state, "withdrawn");
    assert.equal(catalog.revision, "2");
    assert.equal(article.summary_json, oldSummary);
    assert.equal(sha(body), record.text.sha256);
    assert.equal(sha(oldSummary), record.text.summarySha256);
    assert.equal(article.content_hash, null);
    assert.equal(article.case_key, null);
    for (const row of [article, previous, anchor]) {
      assert.ok(Object.values(germanRawSnapshot(row)).every(value => value === null));
    }
    for (const key of ["generation", "generationHead", "neuris", "release", "sourcePolicy"]) {
      assert.equal(snapshot[key].length, 0);
    }

    const html = await artifact(id, "html", url);
    const markup = new TextDecoder("utf-8", { fatal: true }).decode(html.bytes);
    const mainText = officialMainText(markup);
    assert.ok(mainText);
    const markers = inspectCourtText(mainText);
    const oldMarkers = inspectCourtText(body);
    const sections = inspectOfficialSections(markup);
    const normalized = rulingBody(mainText);
    assert.equal(normalized, rulingBody(body)); // Includes the whole order, numbered reasons, signatures and footer.
    assert.ok(auditTextKey(mainText.slice(0, mainText.indexOf("BUNDESVERFASSUNGSGERICHT"))).startsWith(title));
    assert.equal(markers.announcedDate, date);
    assert.deepEqual(markers.headerDockets, dockets.map(normalizedDocket).sort());
    assert.deepEqual(markers.citationDockets, [normalizedDocket(dockets[0])]);
    assert.equal(markers.sequentialParagraphs, numberedReasons);
    assert.equal(markers.citedLastParagraph, numberedReasons);
    assert.equal(sections.reasonAnchors, numberedReasons);
    assert.equal(sections.opinionCount, 0);
    assert.ok(markers.decisionHash && markers.orderHash && markers.ecli);
    assert.equal(markers.decisionHash, oldMarkers.decisionHash);
    assert.equal(markers.orderHash, sections.orderHash);
    const archivedPrintedEcli = body.match(token)?.[0];
    const officialHtmlPrintedEcli = mainText.match(token)?.[0];
    assert.ok(archivedPrintedEcli && officialHtmlPrintedEcli);
    assert.equal(archivedPrintedEcli, officialHtmlPrintedEcli);
    assert.notEqual(officialHtmlPrintedEcli.toLowerCase(), identity.ecli.toLowerCase());
    const $ = load(markup);
    const shortLink = $("main a").filter((_, node) =>
      ($(node).attr("href") ?? "").startsWith("https://www.bverfg.de/e/")).attr("href");
    const pdfUrl = $("main a").filter((_, node) =>
      /\/SharedDocs\/Downloads\/.*\.pdf\?/u.test($(node).attr("href") ?? "")).attr("href");
    assert.ok(shortLink && normalized.endsWith(shortLink) && pdfUrl);
    assert.equal(new URL(pdfUrl).origin, new URL(url).origin);
    const pdf = await artifact(id, "pdf", pdfUrl);
    const pdfText = execFileSync("py", ["-c",
      "import fitz,sys; sys.stdout.buffer.write('\\n'.join(p.get_text() for p in fitz.open(sys.argv[1])).encode('utf8'))",
      join(dir, id + ".pdf")], { encoding: "utf8" });
    const pdfEclis = [...new Set(pdfText.match(token) ?? [])];
    assert.ok(pdfEclis.length <= 1);
    const pdfHeader = pdfText.slice(pdfText.indexOf("BUNDESVERFASSUNGSGERICHT"), pdfText.search(/\bbeschlossen\s*:/iu));
    assert.ok(pdfHeader.includes(title.replace(/^Beschluss vom /u, "")));
    for (const docket of dockets) assert.ok(auditTextKey(pdfHeader).includes(docket));
    const printedEcli = pdfEclis[0] ?? null;
    const verifiedEcli = printedEcli?.toLowerCase() === identity.ecli.toLowerCase() ? printedEcli : null;
    const summary = reviewGermanEcliSummary(dockets[0], oldSummary);
    const tagCorrection = dockets[0] === "1 BvR 1710/24" ? nonAdmissionTag : undefined;
    if (tagCorrection) {
      assert.ok(snapshot.tags.some(row => row.tag_id === tagCorrection.previous.tag_id));
      assert.ok(!snapshot.tags.some(row => row.tag_id === tagCorrection.revised.tag_id));
    }
    targets.push({
      id, kind: "ecli", date, previousDate: date, url, title, urlCandidateEcli: identity.ecli, verifiedEcli,
      slug: String(article.slug), versionId: String(previous.id), publicationId: String(publication.id),
      versionRevision: 2, publicationRevision: 1, dockets: [...dockets], coreHash: null, archives: [],
      coreRawHash: await sha256Canonical(germanRawSnapshot(article)), coreBodyHash: sha(body), previousBodyHash: sha(body),
      previousSummaryHash: sha(oldSummary), revisedSummaryHash: sha(summary ? germanEcliSummary(summary) : oldSummary), summary,
      ...(tagCorrection ? { tagCorrection } : {}),
      history: Object.fromEntries(await Promise.all(snapshot.version.map(async row => [row.id, await sha256Canonical(row)]))),
      snapshots: Object.fromEntries(await Promise.all(Object.entries(snapshot).map(async ([key, values]) => [key, await germanRowsHash(values)]))),
      evidence: {
        archivedPrintedEcli, officialHtmlPrintedEcli, citationDockets: [dockets[0]], shortLink,
        html: html.result, pdf: { ...pdf.result, printedEcli }, numberedReasons,
        decisionHash: markers.decisionHash, orderHash: markers.orderHash,
      },
    });
  }
  const manifest = { auditHead, auditSha256: sha(await readFile(diagnostics)), targets };
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
