import type { E2EApprovalContext, E2EGenerationReceipt } from "@/lib/cloudflare/e2e/contracts";

export const ARTICLE_PUBLICATION_STATES = ["draft", "in_review", "published", "withdrawn"] as const;
export type ArticlePublicationState = (typeof ARTICLE_PUBLICATION_STATES)[number];

export const ARTICLE_VERSION_PROVENANCE_ACTORS = ["human", "llm", "import"] as const;
export type ArticleVersionProvenanceActor = (typeof ARTICLE_VERSION_PROVENANCE_ACTORS)[number];

export const ARTICLE_PUBLICATION_ACTORS = ["human", "compatibility", "backfill", "system"] as const;
export type ArticlePublicationActor = (typeof ARTICLE_PUBLICATION_ACTORS)[number];

export interface ArticlePublicationSnapshot {
  articleId: string;
  versionRevision: number;
  publicationRevision: number;
  publicationState: ArticlePublicationState | null;
  legacyUpdatedAt: string;
}

export interface SpainDateOnlyCorrectionInput {
  /** The currently published immutable version whose date is repaired. */
  previousVersionId: string;
  correctedOriginalPublishedAt: string;
  decisionDate: string;
  evidenceSha256: string;
  hjId: string;
  officialSourceUrl: string;
  rawFechaRegistro?: string | null;
  headingIdentifier: string;
  resolutionType: string;
  resolutionNumber: number;
  resolutionYear: number;
  ecli?: string | null;
  boeDate?: string | null;
  evidenceBasis: "detail_heading" | "json_fecha_registro";
  /** Managed rows bind to the recorded generation owner; legacy rows need an operator receipt. */
  authorizationBasis: "managed_generation" | "operator_authorization";
  operatorActorId?: string | null;
  operatorApprovedAt?: string | null;
  correlationId: string;
}

export interface ArticlePublicationTransitionInput {
  articleId: string;
  expectedVersionRevision: number;
  expectedPublicationRevision: number;
  idempotencyKey: string;
  targetState: ArticlePublicationState;
  versionId?: string | null;
  captureLegacy?: boolean;
  automaticLegacyPublication?: boolean;
  /** Bounded, official-evidence-only date republish; never changes any other immutable field. */
  officialDateOnlyCorrection?: SpainDateOnlyCorrectionInput;
  /** Internal integrity repair of an already approved current snapshot. */
  repairProjection?: boolean;
  actorType: ArticlePublicationActor;
  actorId?: string | null;
  reason: string;
  requestId?: string | null;
  correlationId?: string | null;
  provenanceActorType?: ArticleVersionProvenanceActor;
  provenanceActorId?: string | null;
  modelRef?: string | null;
  promptRef?: string | null;
  safeMetadata?: Record<string, unknown>;
  expectedLegacyUpdatedAt?: string | null;
  /** Core-only M1 opt-in; requires migration 0004. Legacy callers stay unchanged. */
  e2eApproval?: E2EApprovalContext;
}

export interface ArticlePublicationTransitionResult {
  articleId: string;
  versionId: string;
  versionRevision: number;
  publicationId: string;
  publicationRevision: number;
  publicationState: ArticlePublicationState;
  versionCreated: boolean;
  publicationApplied: boolean;
  idempotent: boolean;
  generation?: E2EGenerationReceipt;
}

export type ArticlePublicationErrorCode =
  | "invalid_input"
  | "not_found"
  | "stale_revision"
  | "ineligible"
  | "illegal_transition"
  | "forbidden"
  | "unavailable"
  | "internal";

export interface ArticlePublicationError {
  code: ArticlePublicationErrorCode;
  retryable: boolean;
}

export type ArticlePublicationResult<T> = { ok: true; data: T } | { ok: false; error: ArticlePublicationError };

export interface ArticlePublicationRepository {
  getSnapshot(articleId: string): Promise<ArticlePublicationResult<ArticlePublicationSnapshot>>;
  transition(input: ArticlePublicationTransitionInput): Promise<ArticlePublicationResult<ArticlePublicationTransitionResult>>;
}

export interface ArticleCacheOutboxEvent {
  eventId: string;
  eventKey: string;
  articleId: string;
  publicationId: string;
  publicationRevision: number;
  versionId: string;
  publicationState: ArticlePublicationState;
  articleSlug: string;
  leaseToken: string;
  leaseExpiresAt: string;
  attemptCount: number;
}

export interface ArticleCacheOutboxRepository {
  claim(workerId: string, limit: number, leaseSeconds: number): Promise<ArticleCacheOutboxEvent[]>;
  deliver(event: ArticleCacheOutboxEvent, workerId: string): Promise<void>;
  fail(event: ArticleCacheOutboxEvent, workerId: string, errorCode: string): Promise<"pending" | "dead_letter">;
}
