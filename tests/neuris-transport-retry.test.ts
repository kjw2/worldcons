import assert from "node:assert/strict";
import test from "node:test";
import { isTransientCrawlDeadLetter } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import type { Terminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { isExhaustedRecheck, parseTransportRetry } from "../workers/async-pipeline/src/neuris-transport-retry";

const jobId = "aa112233-4455-4455-8abc-998877665544";
const content = "1".repeat(64);
const row = {
  id: jobId, stage:"crawl", source_key:"de-bverfg", status:"dead_letter", last_failure_retryable:1,
  last_error_code:"neuris.http_525", content_hash:content, created_at:"2026-12-13T21:00:00.000Z",
  source_version:"discovery-snapshot-v1:"+content+":recheck:2026-12-13",
  payload_ref:"stages/ingest-discovery/de-bverfg/"+content+".json",
  attempt_count:8, max_attempts:8, claimed_fencing_token:"8",
} as Terminal;

test("no unsealed retry, parameter override or bulk operation", () => {
  const mode = "retry-neuris-transport", seal = "2".repeat(64);
  assert.equal(parseTransportRetry({mode:"not-transport"}), null);
  assert.deepEqual(parseTransportRetry({mode:"inspect-neuris-transport", jobId}), {jobId,seal:null});
  assert.deepEqual(parseTransportRetry({mode,jobId,seal}), {jobId,seal});
  for (const bad of [{mode,jobId}, {mode,jobId,seal:"123"}, {mode,jobId:"*",seal},
    {mode,jobId,seal,url:"different"}, {mode,jobId,seal,force:true}, {mode:"inspect-neuris-transport",jobId,seal}])
    assert.throws(()=>parseTransportRetry(bad),/invalid_command/);
});

test("reservation recovery needs a retryable German crawl with the exact transport code", () => {
  assert.equal(isTransientCrawlDeadLetter(row),true);
  for (const change of [{last_failure_retryable:0},{last_failure_retryable:null},{source_key:"us-scotus"},{stage:"translate"},
    {status:"pending"},{last_error_code:"neuris.http_404"},{last_error_code:"neuris.detail_identity_mismatch"},
    {last_error_code:"neuris.http_5250"},{last_error_code:"neuris.http_525:other"}] as Partial<Terminal>[]) {
    assert.equal(isTransientCrawlDeadLetter({...row,...change}),false);
    assert.equal(isExhaustedRecheck({...row,...change}),false);
  }
  assert.equal(isTransientCrawlDeadLetter({status:"dead_letter", last_error_code:"crawler.http_502"}),true);
});

test("the operator cannot extend a second budget, initial intake or a different snapshot", () => {
  assert.equal(isExhaustedRecheck(row), true);
  for (const change of [{max_attempts:16},{attempt_count:7},{claimed_fencing_token:"7"},
    {content_hash:"4".repeat(64)},{source_version:"discovery-snapshot-v1:"+content},
    {created_at:"2026-12-14T00:00:00Z"},{payload_ref:"stages/canary/test.json"}])
    assert.equal(isExhaustedRecheck({...row,...change}),false);
});
