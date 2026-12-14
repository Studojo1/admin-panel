// node --test scripts/stu-cache.test.mjs
// DB-SOURCE (15 Dec 2026): the Stu dataset is served for 10 minutes and rebuilt only when it is read after that (no
// timer); its build's transaction sorts in 64 MB. Policy in app/lib/stu/cache-policy.ts, applied in data.server.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { swrCache } from "../app/lib/swr-cache.ts";
import { STU_FRESH_MS, STU_MAX_STALE_MS, STU_WORK_MEM } from "../app/lib/stu/cache-policy.ts";

const tick = () => new Promise((r) => setImmediate(r));

function rig() {
  let t = Date.UTC(2030, 0, 10, 12, 0, 0); // a bucket's start: 12:00:00
  let builds = 0;
  const cache = swrCache({ freshMs: STU_FRESH_MS, bucketMs: STU_FRESH_MS, maxStaleMs: STU_MAX_STALE_MS, max: 1, now: () => t });
  const get = (force = false) => cache.get("all", async () => ++builds, force);
  return { get, add: (ms) => (t += ms), builds: () => builds };
}

test("the policy: 10 minutes fresh, stale served up to 20, work_mem 64MB", () => {
  assert.equal(STU_FRESH_MS, 10 * 60_000);
  assert.ok(STU_MAX_STALE_MS > STU_FRESH_MS);
  assert.equal(STU_WORK_MEM, "64MB");
});

test("an hour of reads every minute builds 6 times at most, and none while nobody reads", async () => {
  const r = rig();
  for (let i = 0; i < 60; i++) {
    await r.get();
    await tick();
    r.add(60_000);
  }
  assert.ok(r.builds() <= 6, `built ${r.builds()} times in 60 reads`);
  // Nobody reads for two hours: no timer builds anything.
  const before = r.builds();
  r.add(2 * 3_600_000);
  await tick();
  assert.equal(r.builds(), before);
  // The next read after that waits for a build (too old to serve) and gets a new copy.
  assert.equal(await r.get(), before + 1);
});

test("inside the 10 minutes every read is the same copy; the first read after serves it at once and rebuilds once", async () => {
  const r = rig();
  assert.equal(await r.get(), 1);
  r.add(9 * 60_000);
  assert.equal(await r.get(), 1);
  assert.equal(r.builds(), 1);
  r.add(2 * 60_000); // next bucket
  assert.equal(await r.get(), 1, "the old copy at once");
  await tick();
  assert.equal(r.builds(), 2, "one rebuild started");
  assert.equal(await r.get(), 2);
  assert.equal(r.builds(), 2);
});

test("Refresh (fresh) still builds at once", async () => {
  const r = rig();
  await r.get();
  r.add(60_000);
  assert.equal(await r.get(true), 2);
});

test("data.server.ts applies the policy and sets work_mem in the build's own transaction", () => {
  const src = readFileSync(new URL("../app/lib/stu/data.server.ts", import.meta.url), "utf8");
  assert.match(src, /freshMs: STU_FRESH_MS, bucketMs: STU_FRESH_MS, maxStaleMs: STU_MAX_STALE_MS/);
  assert.match(src, /SET LOCAL work_mem = '\$\{STU_WORK_MEM\}'/);
  assert.doesNotMatch(src, /setInterval|setTimeout/, "no background timer");
});
