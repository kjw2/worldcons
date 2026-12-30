import { test } from "node:test";
import assert from "node:assert/strict";
import { requestScopedRead, runWithRuntimeD1Bindings } from "../lib/cloudflare/d1/runtime-binding";

test("coalesce within a single request only", async () => {
  let calls = 0;
  const get = requestScopedRead(async (slug) => slug + ++calls);
  const run = () => runWithRuntimeD1Bindings({}, async () => {
    const same = get("a");
    assert.equal(get("a"), same);
    await same;
    assert.equal(get("a"), same);
    assert.notEqual(await get("b"), await same);
    return same;
  });
  const [a,b] = await Promise.all([run(),run()]);
  assert.notEqual(a,b);
  assert.equal(calls,4);
  assert.notEqual(await get("a"),await get("a"));
});

test("failed reads can be retried", async () => {
  let calls = 0;
  const get = requestScopedRead(async () => { if (!calls++) throw Error("retry"); return 1; });
  await runWithRuntimeD1Bindings({},async () => {
    await assert.rejects(get("a"), /retry/);
    assert.equal(await get("a"),1);
  });
});
