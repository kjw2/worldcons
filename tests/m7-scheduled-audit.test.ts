import test from "node:test";
import assert from "node:assert/strict";
import { inspectAlerts, parityReceipt, publicationOrder, slots } from "../scripts/audit-m7-scheduled";

const article = "12345678-1234-1234-1234-123456789abc";
const iso = (s: number) => new Date(Date.UTC(2026, 11, 16, 1, 0, s)).toISOString();
const receipt = () => ({
  generatedAt: iso(3),
  violations: [{ key: "p5:publication.parity", severity: "critical" }],
  publicationParity: {
    unexplainedParityMismatchCount: 1, explainedLegacyOnlyCount: 14, parityMismatchCount: 15, quarantineCount: 0,
    snapshot: { status: "captured", observedAt: iso(6), omittedMismatches: 0, omittedQuarantines: 0,
      mismatches: [{ articleId: article, lifecycleRevision: "5.0", direction: "legacy_only", reason: "missing_publication" }],
      quarantines: [] },
  },
});
const event = (d = receipt()) => ({ detail: JSON.stringify(d), status: "success", id: "a", instance_id: "run",
  created_at: iso(0), completed_at: iso(50) });

test("KST slots cross the UTC year boundary and bad dates cannot reach SQL", () => {
  const day = slots("2027-01-01");
  assert.equal(day.health, "2026-12-31T20:17:00.000Z");
  assert.equal(day.start, "2026-12-31T21:00:00.000Z");
  assert.equal(day.previous, "2026-12-30T21:00:00.000Z");
  assert.equal(day.end, "2027-01-01T21:00:00.000Z");
  for (const input of ["2026-02-29", "2026-12-16'", "2026-12-16Z", ""]) assert.throws(() => slots(input));
});

test("two scheduled observations of the same case retain distinct lifecycle revisions", () => {
  const x = receipt(), y = receipt();
  y.publicationParity.snapshot.mismatches[0].lifecycleRevision = "6.0";
  assert.deepEqual([x, y].map(d => parityReceipt(event(d)).mismatches[0].revision), ["5.0", "6.0"]);
});

test("a missing snapshot, wrong totals, absent heartbeat or late observation cannot pass", () => {
  const x = receipt();
  x.publicationParity.snapshot.status = "unavailable";
  assert.throws(() => parityReceipt(event(x)));
  const y = receipt();
  y.publicationParity.quarantineCount = 1;
  assert.throws(() => parityReceipt(event(y)));
  assert.throws(() => parityReceipt({ ...event(), status: "failed" }));
  assert.throws(() => parityReceipt({ ...event(), completed_at: iso(5) }));
  const z = receipt();
  z.publicationParity.snapshot.mismatches = [];
  assert.throws(() => parityReceipt(event(z)));
  z.publicationParity.snapshot.omittedMismatches = 1;
  assert.equal(parityReceipt(event(z)).omitted, 1);
});

test("a pre-deployment event without a snapshot does not erase later evidence", () => {
  const old = { ...event(), detail: "{}", id: "old" };
  const result = inspectAlerts([old, event(), { ...old, id: "bad", detail: "{" }]);
  assert.deepEqual(result.incomplete.map(x => x.event), ["old", "bad"]);
  assert.equal(result.captured.length, 1);
  assert.equal(result.captured[0].unresolved, 1);
});

const key = { article_id: article, source_key: "de-bverfg" };
const release = { ...key, approved_at: iso(1), occurred_at: iso(4), verified_at: iso(7),
  generation_id: "a".repeat(64), linked: 1, evidence_ref: "proof" };
const jobs = ["public-judgment", "publish", "search"].map((stage, i) => ({
  ...key, id: String(i), next_id: String(i+1), confirmed: 1, stage,
  result_ref: i ? "generation:" + release.generation_id : "proof", completed_at: iso([2,5,8][i]),
}));

test("only matching receipts in the original sequence are stage linked", () => {
  assert.equal(publicationOrder(release, jobs).evidence, "stage_linked");
  for (const edit of [{ confirmed: 0 }, { next_id: "other" }, { result_ref: article },
    { source_key: "other" }, { completed_at: iso(10) }]) {
    assert.equal(publicationOrder(release, [jobs[0], { ...jobs[1], ...edit }, jobs[2]]).evidence, "unconfirmed");
  }
  assert.equal(publicationOrder(release, [...jobs, jobs[2]]).evidence, "unconfirmed");
  assert.equal(publicationOrder({ ...release, linked: 0 }, jobs).evidence, "unconfirmed");
  assert.equal(publicationOrder({ ...release, verified_at: iso(9) }, jobs).evidence, "unconfirmed");
  assert.equal(publicationOrder(release, []).order, "unknown");
});

test("publication before judgment stays visible even after a successful later receipt", () => {
  const result = publicationOrder({ ...release, occurred_at: iso(0), approved_at: iso(9), verified_at: iso(10) }, jobs);
  assert.equal(result.order, "before_judgment");
  assert.equal(result.evidence, "retrospective");
  assert.equal(publicationOrder({ ...release, occurred_at: iso(1) }, jobs).evidence, "unconfirmed");
});
