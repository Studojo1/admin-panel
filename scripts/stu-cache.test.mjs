// node --test scripts/stu-cache.test.mjs
// DB-SOURCE (15 Dec 2026): the Stu dataset is served for 10 minutes; its build's transaction sorts in 64 MB. Policy in
// app/lib/stu/cache-policy.ts, applied in data.server.ts.
// WARM (17 Dec 2026): the server keeps the copy warm on a timer that rebuilds at most once per 10 minute bucket, and
// Refresh gets the copy in hand while one rebuild runs in the background (scripts/warm.test.mjs has the loop itself).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { swrCache } from "../app/lib/swr-cache.ts";
import { warmLoop } from "../app/lib/warm.ts";
import { STU_FRESH_MS, STU_MAX_STALE_MS, STU_WARM_EVERY_MS, STU_WARM_FIRST_MS, STU_WARM_RETRY_MS, STU_WORK_MEM } from "../app/lib/stu/cache-policy.ts";

const tick = () => new Promise((r) => setImmediate(r));

function rig() {
  let t = Date.UTC(2030, 0, 10, 12, 0, 0); // a bucket's start: 12:00:00
  let builds = 0;
  // as data.server.ts makes it
  const cache = swrCache({ freshMs: STU_FRESH_MS, bucketMs: STU_FRESH_MS, maxStaleMs: STU_MAX_STALE_MS, max: 1, forceInBackground: true, now: () => t });
  const build = async () => ++builds;
  const get = (force = false) => cache.get("all", build, force);
  return { cache, build, get, add: (ms) => (t += ms), now: () => t, builds: () => builds };
}

test("the policy: 10 minutes fresh, stale served up to 20, work_mem 64MB", () => {
  assert.equal(STU_FRESH_MS, 10 * 60_000);
  assert.ok(STU_MAX_STALE_MS > STU_FRESH_MS);
  assert.equal(STU_WORK_MEM, "64MB");
});

test("an hour of reads every minute builds 6 times at most, and the cache itself never builds unread", async () => {
  const r = rig();
  for (let i = 0; i < 60; i++) {
    await r.get();
    await tick();
    r.add(60_000);
  }
  assert.ok(r.builds() <= 6, `built ${r.builds()} times in 60 reads`);
  // Nobody reads for two hours: the cache has no timer of its own (the warm loop is the server's, below).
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

test("Refresh (fresh) answers at once with the copy in hand and starts one rebuild; only a server with no copy waits", async () => {
  const r = rig();
  assert.equal(await r.get(true), 1, "no copy yet: the Refresh waits for the first build");
  r.add(60_000);
  assert.equal(await r.get(true), 1, "the copy in hand, at once");
  await tick();
  assert.equal(r.builds(), 2, "one rebuild started in the background");
  assert.equal(await r.get(), 2, "the next read has the new copy");
});

test("the policy: the first warm build seconds after start, a look every 5 minutes, a sooner retry after a failure", () => {
  assert.ok(STU_WARM_FIRST_MS >= 1_000 && STU_WARM_FIRST_MS <= 30_000);
  assert.equal(STU_WARM_EVERY_MS, 5 * 60_000);
  assert.ok(STU_WARM_RETRY_MS < STU_WARM_EVERY_MS);
  // the copy is never too old to serve: a bucket, one look and some build time stay under the stale limit
  assert.ok(STU_FRESH_MS + STU_WARM_EVERY_MS < STU_MAX_STALE_MS);
});

test("the warm loop: a day with nobody reading builds once per 10 minute bucket, and no read ever waits after the first", async () => {
  const r = rig();
  const timers = [];
  const loop = warmLoop({
    run: () => r.cache.warm("all", r.build),
    firstMs: STU_WARM_FIRST_MS, everyMs: STU_WARM_EVERY_MS, retryMs: STU_WARM_RETRY_MS,
    setTimer: (fn, ms) => {
      const h = { fn, at: r.now() + ms, unref() {} };
      timers.push(h);
      return h;
    },
    clearTimer: () => {}, now: r.now,
  });
  let worstAge = 0;
  const day = r.now() + 24 * 3_600_000;
  while (timers.length && timers[0].at <= day) {
    const h = timers.shift();
    r.add(h.at - r.now());
    // a page read just before the timer's look: always served from the copy, never waiting on a build
    if (r.builds() > 0) {
      const st = r.cache.state("all");
      worstAge = Math.max(worstAge, r.now() - st.at);
      const before = r.builds();
      await r.get();
      await tick();
      assert.ok(r.builds() - before <= 1);
    }
    h.fn();
    await tick();
    await tick();
  }
  loop.stop();
  assert.ok(r.builds() >= 140 && r.builds() <= 146, `built ${r.builds()} times in a day (144 buckets)`);
  assert.ok(worstAge < STU_MAX_STALE_MS, `the oldest copy a page saw was ${Math.round(worstAge / 60_000)} minutes old`);
});

test("data.server.ts applies the policy, sets work_mem in the build's own transaction, and runs the warm loop", () => {
  const src = readFileSync(new URL("../app/lib/stu/data.server.ts", import.meta.url), "utf8");
  assert.match(src, /freshMs: STU_FRESH_MS, bucketMs: STU_FRESH_MS, maxStaleMs: STU_MAX_STALE_MS, max: 1, forceInBackground: true/);
  assert.match(src, /SET LOCAL work_mem = '\$\{STU_WORK_MEM\}'/);
  assert.match(src, /run: \(\) => cache\.warm\("all", build\)/, "the timer only rebuilds a copy that is not fresh");
  assert.match(src, /firstMs: STU_WARM_FIRST_MS, everyMs: STU_WARM_EVERY_MS, retryMs: STU_WARM_RETRY_MS/);
  assert.doesNotMatch(src, /setInterval|setTimeout/, "no timer of its own: the loop is app/lib/warm.ts, one build at a time");
});
