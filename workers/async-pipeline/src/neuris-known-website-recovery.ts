import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { getIngestStageJobById, type IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";
import { isOfficialHost, verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import { runNeurisCorePromotion, type NeurisBindings } from "./neuris-core-promotion";
import { verifyArchivedNeuris } from "./neuris-bverfg-stage";
import { compareChurchBurdenDecision } from "./neuris-source-integrity";

export const WEBSITE_DUPLICATE_JOB="4336833d-770c-4c12-95d9-04c8dfc14b45";
const OWNER="65c31d36-ebbe-4d49-bdd7-6ee83f3bb343";
const VERSION="8144ef8c-cc1a-50c3-ae60-c6374da12fc6";
const VERSION_HASH="01d957b4fa6d23809a6f8976eff79ba131cd651e4bb8a1c156a88c63aaccbfff";
const NORMALIZE_JOB="972a7357-b0c3-4779-869f-4e6f05fc5c77";
const SOURCE="de-bverfg";
const SOURCE_URL="https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/rk20261008_2bvr052424.html?nn=68112";
const API_URL="https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE467432601";
const WEB_HASH="90a5a9bbb0fe6c76ac3ea7a1db4ff2c96d1f97f8b94fa1db37b5da882481a7c5";
const ARCHIVE_HASH="3d54a0a6ba797c3ac1eb0fcb0a707d537b6b41e3d624fe9c6dbf95524ee221bf";
const API_HASH="07d4659f3262c56e2a63af2cf99b7986fcb6269de38a15b297bcb4c6b8380dd1";
const REASON_HASH="1ced9cfc6e2783f43ba7b41593cd7689a5ecd466db63c3d3bc1d429d14fd1ba4";
const REF="stages/ingest-crawl/de-bverfg/"+ARCHIVE_HASH+".json";
const sha=async(s:string)=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))].map(x=>x.toString(16).padStart(2,"0")).join("");
type Row=Record<string,unknown>;
const obj=(v:unknown):Row=>v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
export async function verifyKnownWebsiteDuplicate(bindings:NeurisBindings,job:IngestStageJobRow) {
  if(job.id!==WEBSITE_DUPLICATE_JOB||job.source_key!==SOURCE||job.stage!=="normalize"||
    !["dead_letter","leased"].includes(job.status)||job.article_id!=="native:091aeed2d388b69ab11f5b2070d0e424"||
    job.source_version!=="2026-10-08T00:00:00.000Z"||job.payload_ref!==REF||job.content_hash!==WEB_HASH)
    throw Error("neuris.known_duplicate_job_mismatch");
  const archive=await bindings.bucket.get(REF);
  if(!archive)throw Error("neuris.known_duplicate_archive_missing");
  const bytes=await archive.arrayBuffer();
  if(bytes.byteLength>1_000_000)throw Error("neuris.known_duplicate_archive_bound");
  const a=obj(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
  const c=obj(a.candidate),m=obj(c.metadata);
  if(await sha256Canonical(a)!==ARCHIVE_HASH||typeof a.text!=="string"||await sha(a.text)!==WEB_HASH||
    c.sourceKey!==SOURCE||c.url!==SOURCE_URL||a.canonicalUrl!==SOURCE_URL||
    c.publishedAt!==job.source_version||m.bverfgOfficialSupplement!==true||m.officialIdentityVerification!=="bverfg-ecli-exact-v1"||
    obj(m.collection).sourceUrlVerified!==true||!isOfficialHost(SOURCE,SOURCE_URL)||
    verifyBverfgOfficialText(a.text,SOURCE_URL,SOURCE_URL)?.ecli.toLowerCase()!=="ecli:de:bverfg:2026:rk20261008.2bvr052424")
    throw Error("neuris.known_duplicate_archive_mismatch");
  const oldJob=await getIngestStageJobById(bindings.ingestDb,NORMALIZE_JOB);
  if(!oldJob||oldJob.status!=="succeeded")throw Error("neuris.known_duplicate_owner_job_missing");
  const promoted=await runNeurisCorePromotion(bindings,NORMALIZE_JOB,new Date().toISOString());
  if(promoted.state!=="promoted_private"||promoted.articleId!==OWNER||!promoted.replay)
    throw Error("neuris.known_duplicate_owner_unverified");
  const raw=await verifyArchivedNeuris({job:oldJob,ingestDb:bindings.ingestDb},bindings.bucket);
  if(raw.bodySha256!==API_HASH||raw.lineage.canonicalUrl!==API_URL||raw.reviewReasons.length)
    throw Error("neuris.known_duplicate_source_changed");
  const rows=await e2eRows(bindings.coreDb,"SELECT a.id,a.canonical_url,a.content_hash,a.status,a.lifecycle_attention_state,v.cleaned_text,v.content_hash AS version_hash,p.version_id,r.version_id AS released_version,g.expected_version_id,z.state AS search_state FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published' JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id JOIN e2e_generation_heads_v1 h ON h.article_id=a.id JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id JOIN e2e_generation_progress_v1 z ON z.generation_id=g.generation_id WHERE a.id=? AND a.source_key=?",OWNER,SOURCE);
  const o=rows[0];
  if(rows.length!==1||o.canonical_url!==API_URL||o.content_hash!==API_HASH||o.status!=="summarized"||
    o.lifecycle_attention_state!=="clear"||o.version_id!==VERSION||o.released_version!==VERSION||o.expected_version_id!==VERSION||
    o.search_state!=="completed_verified"||o.version_hash!==VERSION_HASH||o.cleaned_text!==raw.body||await sha(raw.body)!==API_HASH)
    throw Error("neuris.known_duplicate_public_snapshot_changed");
  const equal=compareChurchBurdenDecision(a.text,obj(raw.rawDetail));
  if(!equal||await sha(equal.reasonText)!==REASON_HASH)throw Error("neuris.known_duplicate_reasons_mismatch");
  return {policy:"bverfg-verified-website-duplicate-v1",articleId:OWNER,versionId:VERSION,normalizeJobId:job.id,
    ownerNormalizeJobId:NORMALIZE_JOB,archiveRef:REF,webBodyHash:WEB_HASH,apiBodyHash:API_HASH,ecli:equal.ecli,
    reasonHash:REASON_HASH,reasonChars:equal.reasonText.length,paragraphs:equal.paragraphs,tenorHash:await sha(equal.tenorText)};
}
