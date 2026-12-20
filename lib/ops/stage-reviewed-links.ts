import type { D1RuntimeDatabase as DB } from "@/lib/cloudflare/d1/runtime-binding";
import { e2eRows, type GenerationRow as Row } from "@/lib/cloudflare/e2e/generation-state";
import { RELEASE_POLICY, RELEASE_SEAL, releaseEvidence, releaseTarget } from "@/lib/cloudflare/e2e/reviewed-release-policy";
import { OFFICIAL_DATE_ONLY_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { SPAIN_REMAINING_POLICY } from "@/lib/ingest/spain-remaining-review";

// Reviewed R2 normalizations are content addressed. A website owner uses a
// different canonical URL. Do not generalize this to arbitrary archive paths.
export const archivedOwners = [
  {
    "job": "3562ad65-a860-4da9-bbb5-35badce8a0cd",
    "artifact": "stages/private-neuris/bverfg-neuris-normalize-private-v1/b59aa90997f76282a6683f5512f3c4b169a3231c29288112d7662ede900d7370.json",
    "completed": "2026-12-02T02:15:14.731Z",
    "candidate": "native:9f6f62a84b9e314fed01818311c0d9fc",
    "sourceUrl": "https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE467492601",
    "owner": "9392ffdf-e395-4bb1-9ba8-9b227951b7f3",
    "ownerUrl": "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/cs20261020_2bvc000426.html?nn=68112",
    "version": "e103ea62-af29-5b4f-a97b-5a3adac02f17",
    "hash": "6431596fdf84eccabe0ec5303c7c65efb04f27752cbd2e527f6787494df7dcf6"
  },
  {
    "job": "43432cca-283e-4ec1-a216-c4e89370798c",
    "artifact": "stages/private-neuris/bverfg-neuris-normalize-private-v1/85268e2918007c0fee81928171fcf627338f78ce2be12f7db782dda876316c01.json",
    "completed": "2026-12-02T05:15:11.811Z",
    "candidate": "native:fdef2fe9905583ba514b742f02f506e5",
    "sourceUrl": "https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE467482601",
    "owner": "4c651ba2-9092-439d-ba0a-58413c9a711c",
    "ownerUrl": "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rs20261116_1bvr180322.html?nn=68112",
    "version": "92e4160f-86fe-5515-a08c-546354e656c0",
    "hash": "57f495d38775b4f2268f97cd94a458734119528add4d2e2f1d42b79e3e6016c1"
  }
] as const;

type Stop = {id:string;fence:string;candidate:string;article_id:string;canonical_url:string;confirmed:number;
  stage:string;completed_at:string|null;result_ref:string|null};
export function reviewedOwner(step: Stop) {
  if (step.stage!=="normalize" || step.confirmed!==1 || step.fence!=="1" || step.candidate!==step.article_id) return;
  return archivedOwners.find(x=>x.job===step.id && x.artifact===step.result_ref && x.candidate===step.candidate &&
    x.completed===step.completed_at && x.sourceUrl===step.canonical_url);
}

type Search = {id:string;article_id:string;completed_at:string|null;created_at:string;confirmed:number;fence:string;
  result_generation:string|null;result_ref:string|null;job_key:string};
export async function reviewedSearch(step: Search, receipt: Row) {
  if (receipt.policy_version!==RELEASE_POLICY || receipt.source_key!=="de-bverfg" || receipt.article_id!==step.article_id ||
    receipt.result!=="completed_verified" || step.confirmed!==1 || step.result_generation || step.result_ref!==step.article_id ||
    receipt.discovery_candidate_id!==step.id) return false;
  const target=await releaseTarget(step.article_id,RELEASE_SEAL);
  const job=target.search;
  return !!job && job.job===step.id && job.fence===step.fence && job.completed===step.completed_at &&
    step.job_key===["ingest-stage",step.article_id,"search",job.hash,job.hash].join("\u001f") &&
    Date.parse(String(receipt.approved_at))>=Date.parse(job.completed) &&
    receipt.source_artifact_hash===await sha256Canonical(releaseEvidence(target));
}

// Only consecutive, verified generations of the same publication, with an
// explicit parent link in both the new version and its approved source proof.
export async function replacedSearch(core: DB, candidates: {step:Search;receipt:Row}[], start:number) {
  const links=candidates.filter(({step:s,receipt:r})=>s.confirmed===1 && Date.parse(s.created_at)<start &&
    s.result_generation && s.result_generation!==r.generation_id && r.article_id===s.article_id &&
    r.source_key==="es-tribunal-constitucional" && r.result==="completed_verified" && (r.policy_version===SPAIN_REMAINING_POLICY || r.policy_version===OFFICIAL_DATE_ONLY_POLICY))
    .map(({step:s,receipt:r})=>[s.id,s.article_id,s.result_generation,r.generation_id,s.completed_at,r.policy_version]);
  if (!links.length || links.length>128) return new Set<string>();
  // The current receipt is checked by readStageReceipts. Count every intervening
  // edge exactly once, so a missing or invalid approval cannot be jumped over.
  const matches=await e2eRows(core,`WITH endpoints AS (
      SELECT json_extract(x.value,'$[0]') AS job, first.article_id,
        first.generation_seq AS initial, h.generation_seq AS final, json_extract(x.value,'$[4]') AS searched
      FROM json_each(?) x
      JOIN e2e_generations_v1 first ON first.generation_id=json_extract(x.value,'$[2]')
        AND first.article_id=json_extract(x.value,'$[1]')
      JOIN e2e_generation_heads_v1 h ON h.article_id=first.article_id AND h.generation_id=json_extract(x.value,'$[3]')
      JOIN e2e_generations_v1 head ON head.generation_id=h.generation_id AND head.article_id=h.article_id
        AND head.generation_seq=h.generation_seq AND head.policy_version=json_extract(x.value,'$[5]')
      WHERE h.generation_seq>first.generation_seq
    )
    SELECT x.job
    FROM endpoints x
    JOIN e2e_generations_v1 g ON g.article_id=x.article_id AND g.generation_seq>x.initial AND g.generation_seq<=x.final
    JOIN e2e_generations_v1 old ON old.article_id=g.article_id AND old.generation_seq=g.generation_seq-1
    JOIN e2e_verification_evidence_v1 prev ON prev.generation_id=old.generation_id AND prev.result='completed_verified'
    JOIN e2e_approval_evidence_v1 b ON b.approval_key=g.approval_key AND b.article_id=g.article_id
    JOIN article_content_versions_p3 v ON v.id=g.expected_version_id AND v.article_id=g.article_id
    WHERE g.source_key=old.source_key AND g.source_key='es-tribunal-constitucional'
      AND old.expected_publication_state='published' AND g.expected_publication_state='published'
      AND g.expected_publication_id=old.expected_publication_id AND g.expected_publication_revision=old.expected_publication_revision+1
      AND g.policy_version=b.policy_version AND b.created_at<=g.created_at
      AND old.created_at<=prev.verified_at AND prev.verified_at<=g.created_at
      AND (old.generation_seq<>x.initial OR prev.verified_at<=x.searched)
      AND v.parent_version_id=old.expected_version_id
      AND ((g.policy_version=?
        AND json_extract(b.evidence_document,'$.sourceArtifact.previousGenerationId')=old.generation_id
        AND json_extract(b.evidence_document,'$.sourceArtifact.previousVersionId')=v.parent_version_id
        AND json_extract(v.source_metadata,'$.spainRemainingCorrection.previousGenerationId')=old.generation_id)
      OR (g.policy_version=? AND g.created_at<?
        AND json_extract(b.evidence_document,'$.schema')='worldcons.official-date-only-approval.v1'
        AND json_extract(b.evidence_document,'$.authorizationBasis')='managed_generation'
        AND json_extract(b.evidence_document,'$.previousApprovalKey')=old.approval_key
        AND json_extract(b.evidence_document,'$.previousGenerationId')=old.generation_id
        AND json_extract(b.evidence_document,'$.previousVersionId')=v.parent_version_id
        AND json_extract(b.evidence_document,'$.checks.dateOnlyChange')=1
        AND json_extract(b.evidence_document,'$.checks.officialDateMatches')=1
        AND json_extract(b.evidence_document,'$.correctedOriginalPublishedAt')=v.original_published_at
        AND v.canonical_url='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/'||json_extract(b.evidence_document,'$.hjId')
        AND EXISTS(SELECT 1 FROM article_content_versions_p3 pv
          WHERE pv.id=v.parent_version_id AND pv.article_id=v.article_id AND pv.source_key=v.source_key
            AND pv.canonical_url=v.canonical_url AND pv.original_published_at IS NOT v.original_published_at
            AND pv.cleaned_text=v.cleaned_text AND pv.summary_json=v.summary_json AND pv.korean_title=v.korean_title)))
    GROUP BY x.job,x.article_id,x.initial,x.final
    HAVING count(DISTINCT g.generation_seq)=x.final-x.initial
    LIMIT 129`,JSON.stringify(links),SPAIN_REMAINING_POLICY,OFFICIAL_DATE_ONLY_POLICY,new Date(start).toISOString());
  return new Set(matches.map(x=>String(x.job)));
}

// Keep wall-clock duration visible. A provider error alone is never an
// exclusion. Count only the recorded interval for this reviewed redrive.
export async function reviewWait(ingest: DB, step: Search, start: number) {
  if (step.id!=="b849de84-6a9f-4b1a-83ec-9caec2fcf8f2" || step.article_id!=="c89f38a4-9e43-4981-8657-68c3661d2428") return 0;
  const [hold]=await e2eRows(ingest,`SELECT e.occurred_at entered,r.created_at cleared
    FROM ingest_stage_redrive_records r JOIN ingest_stage_jobs j ON j.id=r.job_id
    JOIN ingest_stage_job_events e ON e.job_id=j.id AND e.event_type='job_dead_lettered'
      AND e.fencing_token=r.previous_fencing_token AND json_extract(e.safe_details,'$.errorCode')=r.previous_error_code
    WHERE r.id='ffd62a5d-0549-477e-80aa-bc62ebe045f7' AND j.id='d2a0afbf-fdd7-4823-9b44-45de446f0965'
      AND j.article_id=? AND j.source_key='de-bverfg' AND j.stage='translate' AND j.status='succeeded'
      AND j.claimed_fencing_token='2' AND r.outcome='redriven' AND r.previous_fencing_token='1'
      AND r.operator_id='operator:cloudflare-iam-german-recovery' AND r.previous_error_code='ingest_stage.translate_call_failed'
      AND r.reason='Official docket and chamber verified, fresh Gateway translation passed legal evidence review'
      AND e.occurred_at='2026-12-15T21:08:45.769Z' AND r.created_at='2026-12-16T01:06:05.443Z'
      AND r.created_at<=j.completed_at`,step.article_id);
  if (!hold) return 0;
  const from=Date.parse(String(hold.entered)),to=Date.parse(String(hold.cleared));
  return from>=start && to>from && to<=Date.parse(step.created_at) ? to-from : 0;
}
