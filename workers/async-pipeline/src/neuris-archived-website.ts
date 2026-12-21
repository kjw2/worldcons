import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { sha256Canonical } from "../../../lib/cloudflare/e2e/contracts";
import { digestText } from "../../../lib/cloudflare/ingest-stages/dead-letter-guard";
import { bverfgOfficialDecisionUrl, verifyBverfgOfficialText } from "../../../lib/ingest/official-source-verify";
import { normalizeNativeSourceText } from "./native-crawler";
import { parseNeurisDetail, NEURIS_POLICY } from "./neuris-bverfg";
import { sha256Bytes, type verifyArchivedNeuris } from "./neuris-bverfg-stage";
import type { NeurisBindings } from "./neuris-core-promotion";

// This older acquisition kept rendered court text, not HTML. Use the reviewed
// rendering only for duplicate attribution. It cannot admit or publish a record.
export const priorTextReceipt = "cdd98ab966c27ce9cd6531959621be70688db5bc5621c17ad893d559c88b7b9e";
const detailDigest = "2046ce5d2fe0d49909dc231e8e8ace764df2d4b1a23a55dfbb55978dc732025d";
const renderedDigest = "212bf02fcfb257a42fa5e32c003373ef7c109ff5a21a0deb9c6837222c69e600";
const publishedDigest = "d5416b99a4dcabe0df2d0833416740627ccc3c96fc77327e6aaaa1c68a04b921";

async function json(bindings:NeurisBindings, key:string, hash:string) {
  const obj=await bindings.bucket.get(key);
  if (!obj || ("size" in obj && Number(obj.size)>100_000)) throw Error("neuris.archive_missing");
  const bytes=await obj.arrayBuffer();
  if (bytes.byteLength>100_000 || await sha256Bytes(bytes)!==hash) throw Error("neuris.invalid_archive_digest");
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)) as Record<string,unknown>;
}

export async function archivedWebsiteOwner(bindings:NeurisBindings, checked:Awaited<ReturnType<typeof verifyArchivedNeuris>>) {
  const {identity,receiptHash}=checked.lineage;
  if(receiptHash!==priorTextReceipt || checked.reviewReasons.join(",")!=="official_source_unavailable" ||
     identity.documentNumber!=="KVRE467562601" || identity.dockets.join(",")!=="1 BvR 548/26") return;
  const url=bverfgOfficialDecisionUrl(identity.ecli,identity.decisionDate);
  if(!url) return;
  const [row]=await e2eRows(bindings.ingestDb,`SELECT n.payload_ref,n.result_ref FROM ingest_stage_jobs n
    JOIN ingest_stage_jobs c ON c.article_id=n.article_id AND c.source_key=n.source_key AND c.result_ref=?
      AND c.stage='crawl' AND c.status='succeeded' AND c.completed_at=n.created_at
    WHERE n.stage='normalize' AND n.status='succeeded' AND n.source_key='de-bverfg' AND n.id=?`,
    url,"64499c9a-95fe-4cb8-a30b-b378a6ab0a91");
  if(row?.payload_ref!=="stages/ingest-crawl/de-bverfg/825a085afa4d8c3b484b544f289baabde51a0f76a1d601723debc1d672367880.json") return;
  const court=await json(bindings,row.payload_ref,renderedDigest);
  const detail=await json(bindings,"stages/private-neuris/"+NEURIS_POLICY+"/detail/"+detailDigest+".json",detailDigest);
  if(parseNeurisDetail(detail,identity,true).content!=="body" || typeof court.text!=="string" ||
    court.canonicalUrl!==url || verifyBverfgOfficialText(court.text,url,url)?.ecli.toLowerCase()!==identity.ecli) return;
  // The two API snapshots differ only in their encoding links.
  const withoutEncoding=(data:Record<string,unknown>)=>Object.fromEntries(Object.entries(data).filter(([k])=>k!=="encoding"));
  if(await sha256Canonical(withoutEncoding(detail))!==await sha256Canonical(withoutEncoding(checked.rawDetail as Record<string,unknown>))) return;
  const [published]=await e2eRows(bindings.coreDb,`SELECT a.id,p.version_id,v.content_hash,v.cleaned_text
    FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published'
    JOIN article_content_versions_p3 v ON v.article_id=a.id AND v.id=p.version_id
    WHERE a.id=? AND a.source_key='de-bverfg' AND v.source_key=a.source_key AND v.cleaned_text=a.cleaned_text
      AND v.canonical_url=a.canonical_url AND a.canonical_url=? AND a.original_published_at=v.original_published_at
      AND substr(a.original_published_at,1,10)=? AND lower(json_extract(a.source_metadata,'$.ecli'))=?
      AND json_extract(a.source_metadata,'$.officialIdentityVerification')='bverfg-ecli-exact-v1'
      AND json_extract(a.source_metadata,'$.collection.sourceUrlVerified')=1 AND a.collection_publishable=1`,
    row.result_ref,url,identity.decisionDate,identity.ecli);
  if(!published || published.cleaned_text!==normalizeNativeSourceText(court.text) ||
    await digestText(String(published.cleaned_text))!==publishedDigest) return;
  return {owner:String(published.id),url,version:String(published.version_id),hash:String(published.content_hash)};
}
