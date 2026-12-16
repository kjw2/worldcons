/** M4 entries 41 and 56. Compare both renderings of a single official HJ
 * response. This is not a publication, translation or equivalence approval. */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { select } from "./audit-germany-published-sources";
import { sha } from "./lib/germany-audit-official";
import { sha256Canonical } from "../lib/cloudflare/e2e/contracts";
import { assembleSpainSourceText } from "../lib/crawlee/spain-tribunal-constitucional-spider";
import { cleanText } from "../lib/ingest/extract-text";
import { readSpainOfficialAdvisorySnapshot } from "../workers/async-pipeline/src/native-crawler";

const cases = [
  {
    hj: 32109,
    no: 32,
    article: "448fa96e-7514-4684-8c15-f1f40c135797",
    version: "6d4b229a-5a59-5f36-a94f-36313f38d45a",
    job: "ed4ea97a-208c-480b-8616-32a42b9b3afe",
    stage: "public-judgment",
    code: "e2e.automatic_approval_review_required",
    artifact: "631c9db052d56d9b78ef2dee747fba39d97327e1f97548018a88c583a969b8fb",
    body: "a605a337c63589b51068ca4248337bc4d657b521377804534f9eb3cda42b0214",
    publicBody: "55b149b4ac9f05793c0e115201d7ad335a6951aa58dff4516543c8d55c82ec1a",
    summary: "1e1bc2ccc3629c9e483c01423f4078fe20bbecb1ed95ddf35eb40f10884a237e",
    pubSummary: "9eab27dc69c9ed6f4457390b3a485bbdfc3b5f71c7c56216e7a444cf238cf971",
  },
  {
    hj: 32110,
    no: 33,
    article: "23db1158-ec4f-4499-8000-cf4288f0a723",
    version: "d818bb79-da4b-562d-ad65-c77e433ad0bb",
    job: "27e1318f-77eb-425c-900b-f48572ba57db",
    stage: "translate",
    code: "ingest_stage.translate_skipped",
    artifact: "6b7136386d4e2364ff37b82b717b5e025da5ef22ed5ef780dfec98405bf835ff",
    body: "d8761f58041a88a15aad09bf4eb1915f989439ad8feda9955505107641253de2",
    publicBody: "829b04ef82818a1f35dad62fe3320af843a843362e0b56c7e2c45b8dfed88198",
    summary: "e5d4acbee1c18109c80490a63ffbff7e53ef09b119f320004c3ce2a66344d0e2",
    pubSummary: "ca212d9dece51c525d6e2b13e10c8864e186dba22c20cb1d991339fb4224f1c2",
  },
] as const;
const day = "2026-06-09";
const source = "es-tribunal-constitucional";
const origin = "https://hj.tribunalconstitucional.es";
type Row = typeof cases[number];
type Json = Parameters<typeof assembleSpainSourceText>[0];
type Stored = { body:string; published:string; summary:string; publicSummary:string; contentHash:string };

function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw Error("hj_compare." + code);
}

// Compare the entire order, including item numbers, with only whitespace folded.
// The independent byte-level checks for both complete renderings still apply.
export function sameOrder(published: string, order: string) {
  const marker = "Fallo/Dictamen\n\n";
  const parts = published.split("\n\n---\n\n").filter(p=>p.startsWith(marker));
  const compact = (s:string) => s.replace(/\s+/gu," ").trim();
  return parts.length === 1 && compact(order).length > 0 &&
    compact(parts[0].slice(marker.length)) === compact(order);
}

export function verifyRenderings(raw: Json, native: string, stored: Stored, expected: {
  hj:number; no:number; body:string; publicBody:string; summary:string; pubSummary:string;
}) {
  check(String(raw.ID) === String(expected.hj) && raw.TIPO_RESOLUCION === "AUTO" &&
    Number(raw.NUMERO_RESOLUCION) === expected.no && Number(raw.ANNO_RESOLUCION) === 2026 &&
    raw.CONTENIDO_IRRELEVANTE_PARA_INTERNET !== true, "identity");
  const full = assembleSpainSourceText(raw);
  const published = cleanText(full.text);
  check(full.hasSubstantiveSection && published === stored.published && sha(published) === expected.publicBody, "published");
  check(native.length > 0 && stored.body === native && sha(native) === expected.body &&
    sha(native.replace(/\s+/gu, " ").trim()) === stored.contentHash, "core");
  check(sha(stored.summary) === expected.summary && sha(stored.publicSummary) === expected.pubSummary, "summary");
  return { hj:expected.hj, coreChars:native.length, publishedChars:published.length,
    sectionCount:full.sections.length, summariesIdentical:stored.summary === stored.publicSummary };
}

async function storedPair(t: Row) {
  const url = origin + "/HJ/es/Resolucion/Show/" + t.hj;
  const [r] = await select<Stored>(`SELECT a.cleaned_text body,v.cleaned_text published,
    a.summary_json summary,v.summary_json publicSummary,a.content_hash contentHash
    FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published'
    JOIN article_content_versions_p3 v ON v.article_id=a.id AND v.id=p.version_id
    JOIN article_content_versions_p3 first ON first.article_id=a.id AND first.revision=1
    WHERE a.id='${t.article}' AND v.id='${t.version}' AND v.revision=2
      AND v.cleaned_text=first.cleaned_text AND v.summary_json=first.summary_json
      AND a.source_key='${source}' AND v.source_key=a.source_key
      AND v.canonical_url='${url}' AND a.canonical_url=v.canonical_url
      AND a.original_published_at='${day}T00:00:00.000Z' AND v.original_published_at=a.original_published_at
      AND json_extract(a.source_metadata,'$.dateBasis')='FECHA_REGISTRO'`);
  check(r, "version");
  return r;
}

// Only the SHA-pinned October 32110 crawl used this exact historical alias.
// Live, Core and P3 checks continue to require the canonical HJ identity.
export function matchesArchivedUrl(hj: number, url: unknown) {
  const base = origin + "/HJ/es/Resolucion/Show/";
  return (hj === 32109 && url === base + "32109") ||
    (hj === 32110 && url === base + "32110?ACTION=disposiciones-citadas");
}

async function checkArchive(t:Row, stored: Stored) {
  const ref = "stages/ingest-crawl/" + source + "/" + t.artifact + ".json";
  const [job] = await select<{id:string}>(`SELECT id FROM ingest_stage_jobs WHERE id='${t.job}'
    AND stage='${t.stage}' AND source_key='${source}' AND article_id='${t.article}'
    AND content_hash='${stored.contentHash}' AND source_version=content_hash AND payload_ref='${ref}'
    AND status='dead_letter' AND last_error_code='${t.code}'`, "worldcons_ingest");
  check(job, "job");
  const raw = execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js","r2","object","get",
    "worldcons-artifacts/" + ref,"--remote","--pipe","--config","workers/async-pipeline/wrangler.jsonc"],
    {timeout:60000,maxBuffer:2 * 1024 * 1024,windowsHide:true});
  const archive = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
  check(await sha256Canonical(archive) === t.artifact && archive.text === stored.body &&
    matchesArchivedUrl(t.hj,archive.canonicalUrl) && archive.candidate?.url === archive.canonicalUrl &&
    archive.candidate.sourceKey === source && String(archive.candidate.metadata?.hjId) === String(t.hj) &&
    archive.candidate.metadata?.caseNumber === t.no + "/2026", "artifact");
}

async function main() {
  check(process.argv.length === 3 && process.argv[2] === "--remote","arguments");
  const requestPacing = {robotsCache:new Map<string,string>(),lastRequest:new Map<string,number>()};
  const results = [];
  for (const t of cases) {
    const stored = await storedPair(t);
    await checkArchive(t,stored);
    const payloads:Json[] = [];
    // Feed the legacy renderer the same bytes consumed by the current crawler.
    const official = await readSpainOfficialAdvisorySnapshot(t.hj,{} as never,{
      requestPacing,includeDetailIdentity:true,
      fetch:async (input,init)=>{
        const response = await fetch(input,init);
        if (response.ok && ["/HJ",""].some(root=>String(input) === origin + root + "/Resolucion/Api/json/" + t.hj)) {
          check(new URL(response.url).origin === origin,"origin");
          payloads.push(await response.clone().json() as Json);
        }
        return response;
      },
    });
    check(payloads.length === 1 && official.candidate.url === origin + "/HJ/es/Resolucion/Show/" + t.hj &&
      official.detailIdentity?.decisionDate === day &&
      official.detailIdentity.ecli === "ECLI:ES:TC:2026:" + t.no + "A" && official.candidate.metadata.dateBasis === "FECHA_REGISTRO" &&
      official.candidate.publishedAt === day + "T00:00:00.000Z" && official.contentHash === stored.contentHash &&
      !official.explicitlyRestricted && !official.advisory && official.sections.disposition.length > 0 &&
      sameOrder(stored.published,official.sections.disposition), "official");
    const result = verifyRenderings(payloads[0],official.text,stored,t);
    check(await sha256Canonical(await storedPair(t)) === await sha256Canonical(stored), "changed");
    results.push({...result,decisionDate:day,dispositionChars:official.sections.disposition.length});
  }
  console.log(JSON.stringify({results,writes:0,approvalChecked:false}));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(e=>{
    console.error(/^hj_compare\.[a-z]+$/u.test(e?.message ?? "") ? e.message : "hj_compare.unavailable");
    process.exitCode=1;
  });
}
