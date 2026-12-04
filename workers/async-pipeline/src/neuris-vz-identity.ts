import { bverfgDecisionIdentity, isOfficialHost } from "@/lib/ingest/official-source-verify";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import type { NeurisIdentity } from "./neuris-bverfg";

const normalized=(s:string)=>s.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g,"-")
  .replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g,'"').replace(/[\u2018\u2019]/g,"'")
  .replace(/\s+/g," ").replace(/;\s*/g,"; ").trim();

/** NeuRIS can identify a delay complaint by the underlying constitutional
 * complaint, while the court identifies the decision by its separate Vz file.
 * This exception resolves duplicates only: it never admits a new article or
 * replaces the court's ECLI. Compare the actual complete reasons and tenor,
 * not topic similarity or matching case/date alone. */
export async function verifyNeurisDelayComplaintAlias(identity:NeurisIdentity,raw:unknown,owner:{
  id:string;canonical_url:string;original_published_at:string;source_metadata:unknown;
  cleaned_text:string;version_text:string;version_id:string;publication_state:string;status:string;
}) {
  if(identity.documentType!=="Beschwerdekammerbeschluss"||identity.dockets.length!==1||!identity.ecli||
    !raw||typeof raw!=="object"||Array.isArray(raw)||!isOfficialHost("de-bverfg",owner.canonical_url)||
    owner.status!=="summarized"||owner.publication_state!=="published"||!owner.version_id||
    owner.cleaned_text!==owner.version_text||owner.original_published_at.slice(0,10)!==identity.decisionDate)return null;
  const docket=identity.dockets[0].match(/^([12]) BvR ([1-9]\d{0,6})\/(\d{2})\s*-\s*Vz ([1-9]\d{0,3})\/(\d{2})$/);
  if(!docket)return null;
  const day=identity.decisionDate.replace(/-/g,""),year=day.slice(0,4);
  const provider="ecli:de:bverfg:"+year+":rk"+day+"."+docket[1]+"bvr"+docket[2].padStart(4,"0")+docket[3];
  const court="ecli:de:bverfg:"+year+":vb"+day+".vz"+docket[4].padStart(4,"0")+docket[5];
  const official=bverfgDecisionIdentity(owner.canonical_url);
  let metadata:Record<string,unknown>;
  try { metadata=typeof owner.source_metadata==="string"?JSON.parse(owner.source_metadata):owner.source_metadata as Record<string,unknown>; }
  catch {return null;}
  if(identity.ecli!==provider||official?.ecli.toLowerCase()!==court||
    String(metadata?.ecli??"").toLowerCase()!==court||metadata?.officialIdentityVerification!=="bverfg-ecli-exact-v1")return null;
  const source=raw as Record<string,unknown>;
  if(typeof source.tenor!=="string"||typeof source.gruende!=="string"||!source.tenor.trim()||!source.gruende.trim()||
    ["leitsatz","tatbestand","entscheidungsgruende","abweichendeMeinung","sonstigerLangtext"]
      .some(k=>typeof source[k]==="string"&&String(source[k]).trim()))return null;
  const lines=owner.cleaned_text.split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
  const start=lines.findIndex(s=>/^G\s*r\s*ü\s*n\s*d\s*e\s*:\s*$/iu.test(s));
  const end=lines.findIndex((s,i)=>i>start&&s==="European Case Law Identifier (ECLI):");
  if(start<1||end<=start||lines[end+1]?.toLowerCase()!==court)return null;
  const header=normalized(lines.slice(0,start).join(" "));
  if(!header.includes(normalized(identity.dockets[0]))||!header.includes("Beschwerdekammer")||
    normalized(lines[start-1])!==normalized(source.tenor))return null;
  const reasons=lines.slice(start+1,end);
  // Court website appends signatures after the last numbered paragraph. Require
  // each removed signature to be a name also appearing in the decision heading.
  const judges=header.match(/durch\s+(.+?)\s+am\s+\d{1,2}\./u)?.[1]??"";
  let signatures=0;
  while(reasons.length&&signatures<12&&/^[\p{L}\p{M}'’-]+$/u.test(reasons.at(-1)!)&&
    judges.split(/[\s,]+/u).includes(reasons.at(-1)!)){reasons.pop();signatures++;}
  if(signatures<2)return null;
  const courtReasons=normalized(reasons.filter(s=>!/^\d+$/u.test(s)).join(" "));
  const providerReasons=normalized(source.gruende);
  if(!courtReasons||courtReasons!==providerReasons)return null;
  return {policy:"neuris-vz-same-decision-v1",articleId:owner.id,versionId:owner.version_id,
    courtEcli:court,providerEcli:provider,documentNumber:identity.documentNumber,decisionDate:identity.decisionDate,
    docket:identity.dockets[0],reasonChars:courtReasons.length,reasonHash:await sha256Canonical(courtReasons),
    tenorHash:await sha256Canonical(normalized(source.tenor))};
}
