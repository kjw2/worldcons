import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { FETCH_STAGE_PREFIX, TRANSLATE_STAGE_GOVERNOR } from "@/lib/cloudflare/ingest-stages/scheduled-claim";
import { parseRobotsTxt, robotsDelayMs } from "@/lib/crawler/robots";
import { franceRetryAfter } from "./france-legifrance-governor";
import type { IngestStageHandlerContext, IngestStageHandlerOutcome } from "./ingest-stage-consumer";
import type { IngestStageHandlerDependencies } from "./ingest-stage-handlers";

type Transport = Pick<IngestStageHandlerDependencies, "fetch" | "browserNavigate" | "providerStopped">;
const backoff = 15 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** Queue delay can compress two dispatches into adjacent executions. Check again
 * at actual handler entry, across discovery/crawl for a source and across ALL
 * scheduled translations for the shared summary service. Existing per-request
 * PISTE, NeuRIS and court governors remain authoritative inside each handler. */
export async function runPacedStage(
  context: IngestStageHandlerContext, transport: Transport,
  run: (transport: Transport) => Promise<IngestStageHandlerOutcome>,
  clock = Date.now, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
): Promise<IngestStageHandlerOutcome> {
  const { job, ingestDb } = context;
  const summary = job.stage === "translate";
  const key = summary ? TRANSLATE_STAGE_GOVERNOR : FETCH_STAGE_PREFIX + job.source_key;
  const start = clock();
  const [permit] = await e2eRows(ingestDb, `INSERT INTO source_request_governor_states
    (source_key,last_request_started_at,next_request_not_before,updated_at)
    SELECT ?,?,?,? FROM ingest_stage_jobs WHERE id=? AND status='leased'
      AND claimed_fencing_token=? AND lease_expires_at>?
      AND (?=1 OR (
        NOT EXISTS (SELECT 1 FROM source_request_governor_states WHERE source_key=? AND next_request_not_before>?)
        AND NOT EXISTS (SELECT 1 FROM source_request_permits
          WHERE source_key=? AND lease_expires_at>? AND released_at IS NULL)))
    ON CONFLICT(source_key) DO UPDATE SET last_request_started_at=excluded.last_request_started_at,
      next_request_not_before=excluded.next_request_not_before,updated_at=excluded.updated_at
    WHERE source_request_governor_states.next_request_not_before<=excluded.last_request_started_at
    RETURNING source_key`, key, iso(start), iso(start+45_000), iso(start), job.id, context.message.fencingToken, iso(start),
    Number(summary), job.source_key, iso(start), job.source_key, iso(start));
  if (!permit) return { status: "retry", errorCode: "ingest_stage.provider_deferred" };

  // Spain has only invocation-local crawler maps. Include robots and browser
  // fallbacks in spacing. A swallowed HTTP error must stop every fallback too.
  let last = 0, delay = 2_000, retryAt = 0;
  let errorCode = "crawler.request_deferred";
  const before = async () => {
    const wait = last + delay - clock();
    if (retryAt || wait > 30_000 || clock() + Math.max(wait, 0) >= Date.parse(job.lease_expires_at!)) {
      retryAt ||= Math.max(last + delay, clock()+backoff);
      throw Error("crawler.request_deferred");
    }
    if (wait > 0) await sleep(wait);
    last = clock();
    if (last >= Date.parse(job.lease_expires_at!)) throw Error("crawler.lease_expired");
  };
  const observe = async (status: number, header: string | null) => {
    if (status < 400) return;
    const at = clock();
    const provider = franceRetryAfter(header, at);
    if (status !== 429 && status < 500 && !provider) return;
    retryAt = Math.max(at + backoff, provider ?? 0);
    errorCode = "crawler.http_" + status;
    await extend(retryAt);
    throw Error(errorCode);
  };
  const extend = (until: number) => e2eRows(ingestDb, `UPDATE source_request_governor_states
    SET next_request_not_before=MAX(next_request_not_before,?),updated_at=?
    WHERE source_key=? RETURNING source_key`, iso(until), iso(clock()), key);
  const spain = !summary && job.source_key === "es-tribunal-constitucional";
  const german = !summary && job.source_key === "de-bverfg";
  // NeuRIS and its manual-redirect court checks have their own transport
  // governor. The ordinary BVerfG website otherwise loses Retry-After as
  // soon as the crawler converts a response to an HTTP error code.
  const paced: Transport = german ? {
    ...transport,
    providerStopped: () => retryAt > 0,
    fetch: async (input,init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const court = init?.redirect !== "manual" &&
        ["www.bundesverfassungsgericht.de","www.bverfg.de"].includes(url.hostname);
      if (court && retryAt) throw Error(errorCode);
      const response = await (transport.fetch ?? fetch)(input,init);
      const header = response.headers.get("retry-after");
      if (court && response.status === 525) {
        const phase = url.pathname === "/robots.txt" ? "robots" : "html";
        errorCode = "crawler.court_" + phase + "_http_525";
        retryAt = Math.max(clock() + backoff, franceRetryAfter(header, clock()) ?? 0);
        if (header) await extend(retryAt);
        void response.body?.cancel().catch(() => undefined);
        throw Error(errorCode);
      }
      // An isolated 5xx without provider instructions delays only this job.
      if (court && (response.status === 429 || (response.status >= 500 && header)))
        await observe(response.status,header);
      return response;
    },
  } : spain ? {
    providerStopped: () => retryAt > 0,
    fetch: async (input, init) => {
      await before();
      const response = await (transport.fetch ?? fetch)(input, init);
      await observe(response.status, response.headers.get("retry-after"));
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/robots.txt") && response.ok) {
        const policy = parseRobotsTxt(await response.clone().text(), url, "ConstitutionalCourtCurationBot");
        delay = robotsDelayMs(policy, delay);
      }
      return response;
    },
    browserNavigate: transport.browserNavigate && (async input => {
      await before();
      const response = await transport.browserNavigate!(input);
      await observe(response.status, new Headers(response.headers).get("retry-after"));
      return response;
    }),
  } : transport;
  const outcome = await run(paced);
  if (retryAt) {
    // A 525 without provider instructions paces this job, not the NeuRIS API.
    await extend(errorCode.startsWith("crawler.court_") ? clock() + 30_000 : retryAt);
    return { status: "retry", errorCode, retryNotBefore: retryAt };
  }
  if (summary && outcome.status === "retry" && /429|rate.?limit|quota|resource.exhausted/i.test(outcome.errorSummary ?? "")) {
    await extend(clock() + backoff);
  } else if (!summary) {
    // Leave room after a long handler, including the German website path.
    await extend(Math.max(clock() + (job.source_key === "de-bverfg" ? 30_000 : 3_000), last + delay));
  }
  return outcome;
}
