import type { Terminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import type { GenerationRow } from "@/lib/cloudflare/e2e/generation-state";
import { CHECK_GRACE_MS } from "@/lib/cloudflare/ingest-stages/official-wait";

export interface ExceptionJob extends Terminal {
  matched:number;
  first_failure:string|null;
}

export type Signal = "recovery"|"duplicate"|"policyHold"|"externalWait"|"superseded"|"unresolved"|"unknown";
export interface StageProof {
  reason:Signal;
  owner?:GenerationRow;
  receipt?:GenerationRow;
  anchor?:Record<string,unknown>;
  next?:string|null;
  checked?:string;
}

const explanations = {
  policyHold:["정책에 따라 비공개 또는 철회 유지","명시적인 해제 근거와 새 공개 판단 필요","keep_private"],
  externalWait:["공식 원문 미제공","정기 재확인에서 동일 사건 원문과 공개 조건 검증","recheck_source"],
  superseded:["후속 버전의 공개와 검색 확인","이전 입력은 재처리하지 않고 현행 버전 유지","link_successor"],
  duplicate:["기존 공개 정본과 검색 확인","기존 소유자를 유지하고 중복 공개 금지","link_owner"],
  recovery:["같은 자료의 후속 처리 확인","현재 확인 근거 유지","retain_history"],
  unknown:["종료 이력 또는 식별 근거 불완전","원본 이벤트와 작업 식별자 대조 필요","quarantine_and_alert"],
  unresolved:["처리 결과 미확인","원인과 현재 처리 결과를 확인한 뒤 재판정","quarantine_and_alert"],
  exhausted:["자동복구 한도 소진","장애 해소와 재처리 근거 확인 후 재판정","quarantine_and_alert"],
  quality:["원문 식별 또는 번역 품질 검증 실패","검증 가능한 새 원문 또는 허용된 교정본으로 재검증","quarantine_version"],
  courtIdentity:["독일 헌재 공식 문서 식별자 검증 실패","새 원문에서 공식 URL·ECLI·사건번호·날짜와 본문을 검증한 뒤 공개·검색 확인","quarantine_version"],
  ownerMismatch:["독일 기존 공개본과 수집 원문 일치 미확인","기존 공개본을 유지하고 같은 공식 원문에서 공개 본문을 재현하거나 새 버전의 공개·검색 확인","quarantine_version"],
  sourceFailure:["출처 수집 실패","출처의 정기 수집 성공 및 누락 범위 확인 필요","alert_source"],
} as const;

// Private operator evidence only. Never copy a free-form exception, model
// response, text, account secret or a redrive capability into the register.
export function stageException(j:ExceptionJob, proof:StageProof, now:string) {
  const { reason, owner, receipt, anchor }=proof;
  const code = /^[a-zA-Z0-9_.-]{1,128}$/.test(j.last_error_code??"") ? j.last_error_code! : "unknown";
  const kind=reason!=="unresolved" ? reason : j.stage==="discovery" ? "sourceFailure"
    : j.attempt_count>=j.max_attempts || /^ingest_stage\.(?:lease_attempts|retry_window)_exhausted$/.test(code) ? "exhausted"
    : /^(?:summary_gateway\.legal_evidence_review_required|neuris\.(?:identity_or_source_review_required|existing_owner_source_mismatch|source_exceeds_summary_limit)|e2e\.automatic_approval_review_required|ingest_stage\.(?:translate_summary_write_stale|normalize_article_source_mismatch))$/.test(code)
      ? "quality" : reason;
  const detail=kind==="quality" && j.source_key==="de-bverfg" && j.stage==="translate" && anchor?.job===j.id
    ? anchor.reason==="official_identity" ? "courtIdentity" : anchor.reason==="existing_owner_source_mismatch" ? "ownerMismatch" : kind
    : kind;
  const [description,releaseCondition,action]=explanations[detail];
  const check=proof.next??null;
  const overdue=reason==="externalWait" && (!check || !Number.isFinite(Date.parse(check))
    || Date.parse(now)>=Date.parse(check)+CHECK_GRACE_MS);
  const alert=overdue || reason==="unknown" || reason==="unresolved";
  return {
    jobId:j.id, source:j.source_key, articleId:j.article_id, stage:j.stage, sourceVersion:j.source_version,
    contentHash:j.content_hash, code, kind:detail, description, firstFailureAt:j.first_failure??j.completed_at,
    lastFailureAt:j.completed_at, attempts:j.attempt_count, maxAttempts:j.max_attempts,
    evidence:{eventId:j.event_id, ownerId:anchor?.articleId??owner?.owner_id??owner?.id??null,
      versionId:receipt?.expected_version_id??anchor?.versionId??owner?.version_id??null,
      generationId:receipt?.generation_id??null, verificationId:receipt?.evidence_id??null,
      normalizeId:anchor?.normalizeId??null, crawlId:anchor?.crawlId??null},
    lastCheckedAt:proof.checked??null, nextCheckAt:check, overdue, releaseCondition,
    action:overdue?"recheck_overdue":action, alert,
  };
}
