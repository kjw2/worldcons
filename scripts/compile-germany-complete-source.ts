/** Compile the three source replacements from read-only captures under .wrangler. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { load } from "cheerio";
import { SummarySchema, type SummarySchemaOutput } from "@/lib/ai/schema";
import { articleRawBlobStorageRef, encodeArticleRawText } from "@/lib/article-raw/codec";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { germanCompleteSummary } from "@/lib/ingest/germany-complete-source";
import {
  germanRawSnapshot, germanRowsHash, germanSnapshotTables, readGermanCompleteBody, verifyGermanArchives,
  type GermanRow, type GermanTarget,
} from "@/lib/ingest/germany-legacy-correction";
import { bverfgDecisionIdentity } from "@/lib/ingest/official-source-verify";
import { createContentHash, createHash } from "@/lib/utils/hash";
import { auditTextKey, inspectCourtText, inspectOfficialSections, officialMainText, sha } from "./lib/germany-audit-official";

const dir = ".wrangler/germany-complete-decisions";
const auditPath = "docs/operations/worldcons-germany-published-source-audit-20261206.json";
const targets = [
  { id: "1d3437dd-7523-4279-b478-c156bbe0409a", docket: "1 BvR 1473/25", oldDate: "2025-05-01", date: "2025-08-27", paragraphs: 27, orderBlocks: 2 },
  { id: "6d6a9c09-95f1-4dc3-a996-9f51c45a615f", docket: "1 BvR 573/25", oldDate: "2025-12-03", date: "2025-11-03", paragraphs: 64, orderBlocks: 5 },
  { id: "c6fe7795-1d90-4155-a82d-56c28761dc59", docket: "2 BvR 2270/22", oldDate: "2025-08-01", date: "2025-12-17", paragraphs: 40, orderBlocks: 3 },
] as const;

function correctedSummary(docket: (typeof targets)[number]["docket"], previous: unknown): SummarySchemaOutput {
  const result = SummarySchema.parse(JSON.parse(String(previous)));
  delete result.aiMetadata;
  const summary = result.summary;
  switch (docket) {
    case "1 BvR 1473/25":
      result.koreanTitle = "독일 연방헌법재판소, 거주지 지정권 임시처분에 대한 헌법소원 심리 불수리";
      summary.background = "청구인(어머니)과 아버지는 혼인하지 않은 상태에서 태어난 자녀의 양육권을 공동으로 행사해 왔으나, 별거 후 교섭권과 양육권을 둘러싼 가사소송이 이어짐. 가정법원은 임시처분으로 아버지에게 거주지 지정권을 단독 부여했고, 이후 심리를 거쳐 아버지가 자녀와 상대 부모의 유대를 더 잘 존중할 수 있다고 보아 임시 이전을 유지함.";
      summary.coreSummary[0] = "연방헌법재판소는 청구 이유가 기본권 침해 가능성을 충분히 소명하지 못해 헌법소원을 심리에 회부하지 않음. 이에 따라 임시명령 신청은 판단 대상이 없어짐(연방헌법재판소 사무규칙 제40조 제3항).";
      summary.coreSummary[1] = "청구인은 부모권(기본법 제6조 제2항)과 법적 청문권(제103조 제1항) 침해를 주장했으나, 연방헌법재판소는 그 침해 가능성이 헌법소원의 적법요건에 맞게 소명되지 않았다고 판단함.";
      summary.coreSummary[2] = "재판소는 임시처분에 관한 부모권 침해 가능성이 구체적으로 소명되지 않았다고 보았으며, 별도로 진행 중인 양육권 본안에서는 감정 방법과 판단 자료의 신뢰성에 의문을 제기함.";
      break;
    case "1 BvR 573/25":
      summary.caseStructure = "원고(와이어카드 관계자)가 언론사를 상대로 보도 금지 소송을 제기하여 뮌헨 제1지방법원에서 승소했고 뮌헨 고등법원은 언론사의 항소를 기각함. 연방헌법재판소는 뮌헨 고등법원의 2023년 1월 30일 결정만 취소하여 같은 법원에 환송함. 연방대법원의 2025년 2월 11일 결정은 판단 대상이 없어졌고, 나머지 헌법소원은 심리에 회부되지 않음.";
      summary.coreSummary = [
        "연방헌법재판소는 뮌헨 고등법원의 기사·사진 보도 금지 관련 결정이 슈피겔 발행사의 표현의 자유와 언론의 자유(기본법 제5조 제1항 제1문 및 제2문)를 침해했다고 판단함.",
        "첫 기사에 대해서는 의혹을 뒷받침할 최소한의 사실이 필요하지만, 취재 결과를 종합하고 공적 관심과 인격권 침해의 정도를 형량해야 한다고 봄. 둘째 기사에 대해서는 문맥을 고려하면 문제 된 표현이 전체적으로 가치판단이라고 봄. 사진 보도에서는 촬영·묘사 맥락에 관한 형량이 빠졌다고 지적함.",
        "바이에른 자유주는 헌법소원 절차의 필요비용을 상환해야 하며, 변호사 보수 산정의 기준이 되는 사건가액은 2만 5천 유로로 정해짐.",
      ];
      summary.implications = "경제범죄 의혹 보도에 필요한 사실적 근거의 정도는 인격권 침해의 강도와 공적 관심을 함께 고려해 정해야 함. 형사절차상 혐의 단계만으로 보도의 허용 여부를 결정할 수 없으며, 일반에 잘 알려지지 않은 인물도 직업상 지위와 사건과의 관련성에 따라 공적 관심의 대상이 될 수 있음.";
      summary.practicalNotes = "의혹 보도는 취재 결과를 종합해 최소한의 사실적 근거를 갖춰야 하며, 사진 보도에서는 촬영·묘사의 맥락, 보도의 공익적 가치와 인격권 침해 정도를 개별적으로 비교 형량해야 함.";
      break;
    case "2 BvR 2270/22":
      summary.background = "파산법원이 채권자집회의 특별파산관재인 선임 신청을 기각하자, 개별 채권자가 즉시항고를 제기함. 올덴부르크 지방법원 단독판사는 해당 항고를 부적법하다고 각하하고 재항고를 허가하지 않았으며, 근본적 의미가 있는 법률문제를 합의부에 이송하지 않았음.";
      summary.caseStructure = "연방헌법재판소는 올덴부르크 지방법원 단독판사의 2022년 12월 1일 결정을 취소하고 같은 법원의 단독판사에게 환송함. 2023년 1월 5일 결정은 연방대법원이 이미 취소한 부분을 제외한 범위에서 효력을 잃었고, 니더작센주는 청구인의 필요비용을 상환해야 함.";
      summary.coreSummary[0] = "단독판사가 근본적 의미가 있는 사건을 합의부에 이송하지 않은 것은 법정법관에게 재판받을 권리(기본법 제101조 제1항 제2문, 제19조 제3항과 결합)를 침해함.";
      summary.coreSummary.push("환송받은 단독판사는 합의부 이송을 검토해야 함. 재판소는 개별 채권자의 즉시항고 적법 여부를 판단하지 않았고, 별도로 주장된 실효적 권리구제 침해 여부는 열어 둠.");
      summary.practicalNotes = "법률문제가 근본적 의미를 갖거나 특별한 사실적·법률적 난점이 있는 경우 단독판사는 합의부로 이송해야 함. 이 사건에서는 최고법원이 명시적으로 유보한 쟁점에 관해 학설이 나뉘고 그 답이 사건의 결론을 좌우한다는 점이 중요했음.";
      summary.referencedProvisions.find(reference => reference.article === "§ 568 Satz 2 Nr. 2")!.description =
        "사건에 근본적 의미가 있는 경우 단독판사가 합의부로 이송해야 하는 규정";
      summary.referencedProvisions.push({
        jurisdiction: "Germany", lawName: "Grundgesetz (기본법)", article: "Art. 19 Abs. 3",
        description: "성질상 적용 가능한 기본권을 국내 법인에도 적용", confidence: "high",
      });
      break;
  }
  return result;
}

function paragraphText(text: string, count: number) {
  const parts = text.split(/^[ \t]*(\d+)[ \t]*\r?$/gmu);
  assert.deepEqual(parts.filter((_, index) => index % 2 === 1).map(Number),
    Array.from({ length: count }, (_, index) => index + 1));
  return parts.filter((_, index) => index % 2 === 0).map(auditTextKey);
}

async function main() {
  const auditBytes = await readFile(auditPath);
  const audit = JSON.parse(auditBytes.toString("utf8"));
  const { rows, auditSha256 } = JSON.parse(await readFile(join(dir, "rows.json"), "utf8")) as {
    rows: Record<string, GermanRow[]>; auditSha256: string;
  };
  assert.equal(auditSha256, sha(auditBytes));
  assert.equal(rows.article.length, targets.length);
  const manifest: GermanTarget[] = [];
  for (const { id, docket, oldDate, date, paragraphs, orderBlocks } of targets) {
    const record = audit.records.find((row: GermanRow) => row.id === id);
    const snapshot = Object.fromEntries(Object.entries(germanSnapshotTables).map(([key, [, column]]) => [
      key, rows[key].filter(row => row[column] === (key === "sourcePolicy" ? "de-bverfg" : id)),
    ]));
    const [article] = snapshot.article;
    const [publication] = snapshot.publication;
    const previous = snapshot.version.find(row => row.id === publication.version_id)!;
    const url = String(article.canonical_url);
    const identity = bverfgDecisionIdentity(url);
    assert.ok(identity);
    assert.equal(identity.publishedAt, date + "T00:00:00.000Z");
    assert.equal(record.identity.ecli, identity.ecli.toLowerCase());
    assert.equal(previous.id, record.version[0]);
    assert.equal(previous.content_hash, record.version[2]);
    assert.equal(previous.revision, "3");
    assert.equal(publication.revision, "3");
    assert.equal(publication.state, "published");
    assert.equal(previous.original_published_at, oldDate + "T00:00:00.000Z");
    assert.equal(article.original_published_at, previous.original_published_at);
    assert.equal(previous.canonical_url, url);
    assert.equal(record.identity.url, url);
    assert.equal(article.cleaned_text, previous.cleaned_text);
    assert.equal(sha(String(previous.cleaned_text)), record.text.sha256);
    assert.equal(article.summary_json, previous.summary_json);
    assert.equal(sha(String(previous.summary_json)), record.text.summarySha256);
    assert.equal(createContentHash(String(article.cleaned_text)), article.content_hash);
    for (const key of ["catalog", "generation", "generationHead", "neuris", "release", "sourcePolicy"]) assert.equal(snapshot[key].length, 0);

    const priorRef = String(previous.raw_text_storage_ref), priorHash = String(previous.raw_text_blob_hash);
    const oldRawBytes = await readFile(join(dir, priorHash + ".json"));
    const oldRaw: unknown = JSON.parse(oldRawBytes.toString("utf8"));
    assert.ok(typeof oldRaw === "string");
    assert.equal(oldRaw, previous.cleaned_text);
    const archives = [{ role: "public" as const, ref: priorRef, sha256: priorHash,
      size: oldRawBytes.length, textSha256: sha(oldRaw) }];

    const html = await readFile(join(dir, id + ".html"), "utf8");
    const capture = JSON.parse(await readFile(join(dir, id + ".proof.json"), "utf8"));
    assert.equal(capture.url, url);
    assert.equal(capture.sha256, sha(html));
    assert.equal(capture.bytes, Buffer.byteLength(html));
    assert.ok(capture.spacingMs >= 30_000 && /^[0-9a-f]{64}$/u.test(capture.robotsSha256));
    const main = officialMainText(html);
    assert.ok(main);
    const $ = load(html);
    const decision = $("main .c-decision");
    const reasons = decision.children(".c-decision__reasons");
    const tenor = decision.children(".c-decision__tenor");
    assert.equal(reasons.length, 1);
    assert.equal(tenor.length, 1);
    const orders = tenor.children().toArray().map(node => auditTextKey($(node).text()));
    assert.equal(orders.length, orderBlocks);
    assert.ok(orders.every(Boolean));
    const officialReasons = officialMainText("<html><main><div class='c-decision'>" + $.html(reasons) + "</div></main></html>");
    assert.ok(officialReasons);
    const officialParagraphs = paragraphText(officialReasons, paragraphs);
    assert.deepEqual(paragraphText(oldRaw, paragraphs), officialParagraphs);
    assert.equal(auditTextKey(officialReasons), auditTextKey(oldRaw));

    const header = main.search(/^[ \t]*BUNDESVERFASSUNGSGERICHT[ \t]*$/mu);
    const footerLink = `https://www.bverfg.de/e/${identity.ecli.split(":").at(-1)!.replace(".", "_")}`;
    const footerEnd = main.lastIndexOf(footerLink);
    assert.ok(header >= 0 && footerEnd > header && !main.slice(footerEnd + footerLink.length).trim());
    const title = String(article.original_title);
    assert.ok(auditTextKey(main.slice(0, header)).startsWith(title));
    const body = title + "\n\n" + main.slice(header, footerEnd + footerLink.length)
      .split("\n").map(line => line.trim()).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
    const markers = inspectCourtText(body), sections = inspectOfficialSections(html);
    const docketKey = docket.replaceAll(" ", "").toLowerCase();
    assert.equal(markers.ecli, identity.ecli.toLowerCase());
    assert.deepEqual(markers.headerDockets, [docketKey]);
    assert.deepEqual(markers.citationDockets, [docketKey]);
    assert.deepEqual(markers.dates, [date]);
    assert.equal(markers.announcedDate, date);
    assert.equal(markers.sequentialParagraphs, paragraphs);
    assert.equal(markers.citedLastParagraph, paragraphs);
    assert.equal(sections.reasonAnchors, paragraphs);
    assert.deepEqual(markers.dissentAt, []);
    assert.equal(sections.opinionCount, 0);
    assert.equal(markers.orderHash, sha(orders.join(" ")));
    assert.equal(markers.orderHash, sections.orderHash);
    assert.ok(markers.footer);
    assert.ok(body.includes(officialParagraphs.at(-1)!.slice(0, 25)));

    const raw = encodeArticleRawText(body);
    const replacement = {
      raw: { ref: articleRawBlobStorageRef("de-bverfg", raw.sha256), sha256: raw.sha256, size: raw.size, textSha256: sha(body) },
      html: { ref: `stages/bverfg-complete-source-v1/html/${capture.sha256}.html`, sha256: capture.sha256 as string, size: capture.bytes as number },
      capturedAt: String(capture.fetchedAt),
      contentHash: createContentHash(body)!,
      textPrefixHash: createHash(body.slice(0, 1500), 16),
      titleDateHash: createHash(title + "|" + identity.publishedAt, 16),
      summary: correctedSummary(docket, previous.summary_json),
    };
    assert.notEqual(replacement.contentHash, article.content_hash);
    const target: GermanTarget = {
      id, kind: "complete", versionId: String(previous.id), publicationId: String(publication.id),
      versionRevision: 3, publicationRevision: 3, previousDate: oldDate, date, url, ecli: identity.ecli, title,
      dockets: [docket], slug: String(article.slug), coreHash: String(article.content_hash),
      coreRawHash: await sha256Canonical(germanRawSnapshot(article)), coreBodyHash: sha(String(article.cleaned_text)),
      previousBodyHash: sha(String(previous.cleaned_text)), previousSummaryHash: sha(String(previous.summary_json)),
      revisedSummaryHash: sha(germanCompleteSummary(replacement)),
      history: Object.fromEntries(await Promise.all(snapshot.version.map(async row => [String(row.id), await sha256Canonical(row)]))),
      snapshots: Object.fromEntries(await Promise.all(Object.entries(snapshot).map(async ([key, values]) => [key, await germanRowsHash(values)]))),
      archives, replacement,
      evidence: {
        independentOfficial: { url, robotsSha256: capture.robotsSha256, spacingMs: capture.spacingMs,
          fetchedAt: capture.fetchedAt, markers, sections, orderBlocks },
        archivedReasons: { paragraphs, normalization: "NFC and whitespace", differences: [],
          textSha256: sha(auditTextKey(oldRaw)), numberedParagraphsSha256: sha(JSON.stringify(officialParagraphs)) },
      },
    };
    const asBuffer = (value: Buffer) => new Uint8Array(value).buffer;
    await verifyGermanArchives(target, async () => asBuffer(oldRawBytes), article, previous);
    assert.equal(await readGermanCompleteBody(replacement, async ref => asBuffer(ref === replacement.raw.ref ? raw.bytes : Buffer.from(html))), body);
    await writeFile(join(dir, raw.sha256 + ".json"), raw.bytes);
    manifest.push(target);
  }
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    auditHead: "1721235b054cd8746c074e23949cd2594127b384", auditSha256, targets: manifest,
  }, null, 2) + "\n");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
