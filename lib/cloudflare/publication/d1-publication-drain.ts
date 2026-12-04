import { approvalSourceMetadata } from "@/lib/cloudflare/core-write/authority";
import {
  automaticPublicationCandidates,
  automaticPublicationOwnership,
  AUTOMATIC_PUBLICATION_ELIGIBILITY,
} from "./automatic-eligibility";
import { articlePublicationService } from "@/lib/article-publication/service";
import type { ArticlePublicationTransitionInput } from "@/lib/article-publication/types";
import { getRuntimeD1Binding, type D1RuntimePreparedStatement } from "@/lib/cloudflare/d1/runtime-binding";
import { boundedInteger } from "@/lib/utils/numbers";
import { publishScotusAutomatically, scotusPublicationReplay, SCOTUS_AUTO_CANDIDATES, type ScotusRawBucket } from "./us-automatic-publication";

type Row = Record<string, unknown>;

function ensureSuccess<T>(result: { success?: boolean; error?: string | null; results?: T[] }) {
  if (result.success === false || result.error) throw new Error("publication_d1.query_failed");
  return result.results ?? [];
}

function statementRun(statement: D1RuntimePreparedStatement) {
  if (!statement.run) throw new Error("publication_d1.write_unavailable");
  return statement.run();
}

function core() {
  const binding = getRuntimeD1Binding("worldcons_core");
  if (!binding) throw new Error("publication_d1.core_binding_missing");
  return binding;
}

function transitionKey(articleId: string, revision: number) {
  return `publication-drain:${articleId}:${revision}`;
}

function parseSummaryMetadata(value: unknown) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const ai = (parsed as Record<string, unknown>).aiMetadata;
    return ai && typeof ai === "object" && !Array.isArray(ai) ? ai as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const candidateProjection = `SELECT a.id,a.summary_json,a.updated_at,
  COALESCE(CAST(p.revision AS INTEGER),0) AS publication_revision,
  MAX(
    COALESCE((SELECT CAST(current_revision AS INTEGER) FROM article_version_heads_p3 WHERE article_id=a.id),0),
    COALESCE((SELECT CAST(current_revision AS INTEGER) FROM article_revision_heads_v4 WHERE article_id=a.id),0)
  ) AS version_revision`;

async function publishArticle(row: Row, actorId = "m8-publication-drain") {
  const articleId = String(row.id ?? "");
  const ai = parseSummaryMetadata(row.summary_json);
  const provider = typeof ai.provider === "string" ? ai.provider : "gemini";
  const model = typeof ai.model === "string" ? ai.model : null;
  const result = await articlePublicationService.transition({
    articleId,
    expectedVersionRevision: Number(row.version_revision),
    expectedPublicationRevision: Number(row.publication_revision),
    expectedLegacyUpdatedAt: String(row.updated_at),
    idempotencyKey: transitionKey(articleId, Number(row.publication_revision)),
    automaticLegacyPublication: true,
    targetState: "published",
    captureLegacy: true,
    actorType: "compatibility",
    actorId,
    reason: "Translation, summary and enrichment completed; release to public publication.",
    provenanceActorType: "llm",
    provenanceActorId: provider,
    modelRef: model,
  } satisfies ArticlePublicationTransitionInput);
  if (!result.ok) return result;
  if (!result.data.idempotent) await syncBackfillPublication(articleId);
  return result;
}

async function syncBackfillPublication(articleId: string) {
  const ingest = getRuntimeD1Binding("worldcons_ingest");
  if (ingest) {
    const now = new Date().toISOString();
    const updated = await statementRun(ingest.prepare(
      "UPDATE source_backfill_items SET status='published',published_normalization_artifact_id=COALESCE(published_normalization_artifact_id,verified_normalization_artifact_id),updated_at=? WHERE article_id=? AND status IN ('verified','withdrawn')",
    ).bind(now, articleId));
    if (updated.success === false || updated.error) throw new Error("publication_d1.backfill_sync_failed");
  }
}

async function reconcileSearchFreshnessForVersion(articleId: string, versionId: string, contentHash: unknown, classifiedBy: string) {
  if (!versionId || !articleId) return 0;
  const now = new Date().toISOString();
  const evidence = JSON.stringify({
    reason: "translation_summary_publication_complete",
    publicationPipeline: classifiedBy,
  });
  const result = await statementRun(core().prepare(`
    INSERT INTO legacy_version_freshness_classifications_v4
      (version_id,article_id,freshness,freshness_basis,source_anchor_version_id,source_content_hash,evidence,classified_at,classified_by)
    VALUES (?,?,'current','legacy_same_version',NULL,?,?,?,?)
    ON CONFLICT(version_id) DO UPDATE SET
      article_id=excluded.article_id,
      freshness='current',
      freshness_basis='legacy_same_version',
      source_anchor_version_id=NULL,
      source_content_hash=excluded.source_content_hash,
      evidence=excluded.evidence,
      classified_at=excluded.classified_at,
      classified_by=excluded.classified_by
  `).bind(versionId, articleId, contentHash ?? null, evidence, now, classifiedBy));
  if (result.success === false || result.error) throw new Error("publication_d1.search_freshness_sync_failed");
  return 1;
}

async function reconcilePublishedSearchFreshness(limit: number) {
  const rows = ensureSuccess(await core().prepare(`
    SELECT p.article_id,p.version_id,v.content_hash
    FROM article_publications_p3 p
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
    LEFT JOIN legacy_version_freshness_classifications_v4 f ON f.version_id=v.id
    WHERE p.state='published'
      AND v.version_role IS NULL
      AND (f.version_id IS NULL OR f.freshness<>'current')
    ORDER BY p.updated_at ASC,p.article_id ASC
    LIMIT ?
  `).bind(limit).all<Row>());
  let reconciled = 0;
  for (const row of rows) {
    reconciled += await reconcileSearchFreshnessForVersion(
      String(row.article_id ?? ""),
      String(row.version_id ?? ""),
      row.content_hash,
      "m8-publication-drain",
    );
  }
  return reconciled;
}

export async function reconcilePublishedSearchFreshnessForArticle(articleId: string, versionId: string) {
  const rows = ensureSuccess(await core().prepare(`
    SELECT p.article_id,p.version_id,v.content_hash
    FROM article_publications_p3 p
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
    WHERE p.article_id=?
      AND p.version_id=?
      AND p.state='published'
      AND v.version_role IS NULL
    LIMIT 1
  `).bind(articleId, versionId).all<Row>());
  const row = rows[0];
  if (!row) return 0;
  return reconcileSearchFreshnessForVersion(String(row.article_id), String(row.version_id), row.content_hash, "ingest-stage-publish");
}

export interface RunD1PublishArticleResult {
  articleId: string;
  published: boolean;
  skippedReason: "not_found" | "ineligible" | null;
  state: string | null;
  versionId: string | null;
  publicationRevision: number | null;
  idempotent: boolean;
  searchFreshnessReconciled: number;
}

const replayColumns = ["case_key", "slug", "source_key", "jurisdiction", "institution_name", "content_type",
  "original_url", "canonical_url", "original_language", "original_title", "korean_title", "original_published_at", "cleaned_text"];

async function readArticleReplay(articleId: string): Promise<RunD1PublishArticleResult> {
  const db = core();
  const ownership = await automaticPublicationOwnership(db);
  const row = ensureSuccess(await db.prepare(`
    SELECT p.state,p.version_id,p.revision,a.source_metadata,v.source_metadata AS version_source_metadata,
      CASE WHEN (${AUTOMATIC_PUBLICATION_ELIGIBILITY}) AND (${ownership})
        AND p.state='published' AND v.id IS NOT NULL AND v.version_role IS NULL
        AND ${replayColumns.map((column) => `a.${column} IS v.${column}`).join(" AND ")}
        AND (CASE WHEN json_valid(a.summary_json) AND json_valid(v.summary_json)
          THEN json(a.summary_json)=json(v.summary_json) ELSE 0 END)
      THEN 1 ELSE 0 END AS matches
    FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id
    LEFT JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id
    WHERE a.id=?`
  ).bind(articleId).all<Row>())[0];
  let published = row?.matches === 1;
  if (published) {
    try {
      published = JSON.stringify(approvalSourceMetadata(row.source_metadata)) === JSON.stringify(JSON.parse(String(row.version_source_metadata)));
    } catch {
      published = false;
    }
  }
  const versionId = published || row?.state === "published" ? String(row.version_id ?? "") || null : null;
  if (published) await syncBackfillPublication(articleId);
  return {
    articleId,
    published,
    skippedReason: published ? null : row ? "ineligible" : "not_found",
    state: row?.state === "published" ? "published" : null,
    versionId,
    publicationRevision: row?.state === "published" ? Number(row.revision) || null : null,
    idempotent: published,
    searchFreshnessReconciled: published && versionId ? await reconcilePublishedSearchFreshnessForArticle(articleId, versionId) : 0,
  };
}

export async function runD1PublishArticle(input: { articleId: string; actorId?: string; rawBucket?: ScotusRawBucket }): Promise<RunD1PublishArticleResult> {
  const articleId = input.articleId?.trim();
  if (!articleId) throw new Error("publication_d1.article_id_required");
  const db = core();
  if(input.rawBucket){
    const us=await publishScotusAutomatically(db,articleId,input.rawBucket);
    if(us){await syncBackfillPublication(articleId);return {articleId,published:true,skippedReason:null,state:us.publicationState,
      versionId:us.versionId,publicationRevision:us.publicationRevision,idempotent:us.idempotent,searchFreshnessReconciled:0};}
    const replay=await scotusPublicationReplay(db,articleId);
    if(replay)return {articleId,published:true,skippedReason:null,state:"published",versionId:String(replay.version_id),
      publicationRevision:Number(replay.revision),idempotent:true,searchFreshnessReconciled:0};
  }
  const candidates = await automaticPublicationCandidates(db);
  const row = ensureSuccess(await db.prepare(`${candidateProjection} ${candidates} AND a.id=?`).bind(articleId).all<Row>())[0];
  if (!row) return readArticleReplay(articleId);

  const result = await publishArticle(row, input.actorId?.trim() || "ingest-stage-publish");
  if (!result.ok) {
    if (["ineligible", "stale_revision", "not_found"].includes(result.error.code)) {
      const current = ensureSuccess(await db.prepare(`SELECT a.id ${candidates} AND a.id=?`).bind(articleId).all<Row>())[0];
      if (!current) return readArticleReplay(articleId);
    }
    throw new Error(`publication_d1.transition:${result.error.code}`);
  }
  const data = result.data;
  if (data.idempotent) return readArticleReplay(articleId);
  return {
    articleId,
    published: true,
    skippedReason: null,
    state: data.publicationState,
    versionId: data.versionId,
    publicationRevision: data.publicationRevision,
    idempotent: false,
    searchFreshnessReconciled: await reconcilePublishedSearchFreshnessForArticle(articleId, data.versionId),
  };
}

export async function runD1PublicationDrain(input: { limit?: number; rawBucket?:ScotusRawBucket } = {}) {
  const limit = boundedInteger(input.limit, 50, { min: 1, max: 500 });
  const db = core();
  const candidates = await automaticPublicationCandidates(db);
  const rows = ensureSuccess(await db.prepare(`
    ${candidateProjection} ${candidates} ORDER BY a.summarized_at ASC,a.id ASC LIMIT ?
  `).bind(limit).all<Row>());
  let publishedCount = 0;
  let skippedCount = 0;
  const failures: Array<{ articleId: string; error: string }> = [];
  const usRows=input.rawBucket?ensureSuccess(await db.prepare("SELECT a.id "+SCOTUS_AUTO_CANDIDATES+" ORDER BY a.summarized_at,a.id LIMIT ?").bind(Math.max(0,limit-rows.length)).all<Row>()):[];
  for(const row of usRows){
    const articleId=String(row.id);
    try{
      const result=await publishScotusAutomatically(db,articleId,input.rawBucket!);
      if(result){if(result.idempotent)skippedCount++;else publishedCount++;await syncBackfillPublication(articleId);}
      else skippedCount++;
    }catch(error){failures.push({articleId,error:(error instanceof Error?error.message:String(error)).slice(0,200)});}
  }
  for (const row of rows) {
    const articleId = String(row.id ?? "");
    try {
      const result = await publishArticle(row);
      if (result.ok) {
        if (result.data.idempotent) skippedCount += 1;
        else publishedCount += 1;
        continue;
      }
      if (["ineligible", "stale_revision", "not_found"].includes(result.error.code)) {
        const current = ensureSuccess(await db.prepare(`SELECT a.id ${candidates} AND a.id=?`).bind(articleId).all<Row>())[0];
        if (!current) {
          skippedCount += 1;
          continue;
        }
      }
      throw new Error(`publication_d1.transition:${result.error.code}`);
    } catch (error) {
      failures.push({ articleId, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
    }
  }
  const searchFreshnessReconciled = await reconcilePublishedSearchFreshness(Math.max(limit * 2, 100));
  const remaining = ensureSuccess(await db.prepare(`SELECT COUNT(*) AS count ${candidates}`).all<{ count: number | string }>())[0];
  const usRemaining=input.rawBucket?ensureSuccess(await db.prepare("SELECT COUNT(*) AS count "+SCOTUS_AUTO_CANDIDATES).all<{count:number|string}>())[0]:null;
  return {
    mode: "database" as const,
    status: failures.length > 0 ? "degraded" as const : "completed" as const,
    selectedCount: rows.length+usRows.length,
    publishedCount,
    skippedCount,
    failedCount: failures.length,
    remainingCount: Number(remaining?.count ?? 0)+Number(usRemaining?.count??0),
    searchFreshnessReconciled,
    failures,
  };
}
