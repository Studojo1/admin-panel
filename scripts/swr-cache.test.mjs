// node --test scripts/swr-cache.test.mjs
// ADMIN-AUDIT-STU (14 Nov 2026): stale-while-revalidate (app/lib/swr-cache.ts), so the Stu pages, /api/visitors and
// /api/utm-report never wait for a rebuild after the first load: fresh is served as is, stale is served at once with
// one background rebuild, too old waits, per key, with a bound on the keys kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { swrCache } from "../app/lib/swr-cache.ts";

const tick = () => new Promise((r) => setImmediate(r));

function rig(over = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, set: (x) => (t = x), add: (x) => (t += x) };
  let builds = 0;
  const pending = [];
  /** a build that waits until released, so a test can see what is served meanwhile */
  const build = (v) => () => {
    builds++;
    return new Promise((resolve, reject) => pending.push({ resolve: () => resolve(v), reject }));
  };
  const cache = swrCache({ freshMs: 60_000, maxStaleMs: 300_000, max: 3, now: clock.now, ...over });
  return { cache, clock, build, builds: () => builds, release: () => pending.shift().resolve(), fail: () => pending.shift().reject(new Error("db down")) };
}

test("the first read waits for the build; reads while it runs share it", async () => {
  const r = rig();
  const a = r.cache.get("k", r.build("v1"));
  const b = r.cache.get("k", r.build("other"));
  assert.equal(r.builds(), 1, "one build for both");
  r.release();
  assert.equal(await a, "v1");
  assert.equal(await b, "v1");
});

test("fresh is served as is; stale is served at once while one background rebuild runs", async () => {
  const r = rig();
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  r.clock.add(30_000);
  assert.equal(await r.cache.get("k", r.build("x")), "v1", "under a minute: no rebuild");
  assert.equal(r.builds(), 1);

  r.clock.add(60_000);
  assert.equal(await r.cache.get("k", r.build("v2")), "v1", "stale: served at once, the page does not wait");
  assert.equal(r.builds(), 2, "one rebuild in the background");
  assert.equal(await r.cache.get("k", r.build("v3")), "v1", "still the old copy while it runs");
  assert.equal(r.builds(), 2, "never two rebuilds at once");
  r.release();
  await tick();
  assert.equal(await r.cache.get("k", r.build("x")), "v2", "the rebuilt copy from then on");
  assert.equal(r.builds(), 2);
});

test("too old (past the stale limit) waits for a rebuild", async () => {
  const r = rig();
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  r.clock.add(301_000);
  let done = false;
  const q = r.cache.get("k", r.build("v2")).then((v) => ((done = true), v));
  await tick();
  assert.equal(done, false, "waits");
  r.release();
  assert.equal(await q, "v2");
});

test("a failed background rebuild keeps the old copy and the next stale read tries again", async () => {
  const errors = [];
  const r = rig({ onError: (k, e) => errors.push([k, e.message]) });
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  r.clock.add(90_000);
  assert.equal(await r.cache.get("k", r.build("v2")), "v1");
  r.fail();
  await tick();
  assert.deepEqual(errors, [["k", "db down"]]);
  assert.equal(await r.cache.get("k", r.build("v3")), "v1", "still served");
  assert.equal(r.builds(), 3, "and rebuilt again");
});

test("force (Refresh) waits for a new build, and parallel forced reads share one", async () => {
  const r = rig();
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  const a = r.cache.get("k", r.build("v2"), true);
  const b = r.cache.get("k", r.build("other"), true);
  assert.equal(r.builds(), 2, "the second forced read joins the first");
  r.release();
  assert.equal(await a, "v2");
  assert.equal(await b, "v2");
  assert.equal(await r.cache.get("k", r.build("x")), "v2");
});

test("per key, and at most max keys: the least recently used goes first", async () => {
  const r = rig();
  for (const k of ["a", "b", "c"]) {
    const p = r.cache.get(k, r.build(k));
    r.release();
    await p;
  }
  await r.cache.get("a", r.build("x"));
  const p = r.cache.get("d", r.build("d"));
  r.release();
  await p;
  assert.deepEqual(r.cache.keys(), ["c", "a", "d"], "b was used least recently");
  assert.equal(await r.cache.get("a", r.build("x")), "a", "each key keeps its own value");
});

test("bucketMs: fresh only within the same clock minute, so two servers turn over together", async () => {
  const r = rig({ bucketMs: 60_000 });
  r.clock.set(120_000 + 50_000);
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  r.clock.set(120_000 + 59_000);
  await r.cache.get("k", r.build("x"));
  assert.equal(r.builds(), 1, "same minute");
  r.clock.set(180_000 + 1_000);
  assert.equal(await r.cache.get("k", r.build("v2")), "v1", "next minute: stale, served at once");
  assert.equal(r.builds(), 2);
});

// WARM (17 Dec 2026): Refresh never waits while a copy exists, the timer's read, and never two builds at once.
test("forceInBackground: a forced read with a copy gets it at once and one rebuild runs in the background", async () => {
  const r = rig({ forceInBackground: true });
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  r.clock.add(1_000); // still fresh: only the force asks for a rebuild
  const a = r.cache.get("k", r.build("v2"), true);
  assert.equal(await a, "v1", "the copy in hand, at once");
  assert.equal(r.builds(), 2, "one rebuild started");
  assert.equal(r.cache.state("k").building, true);
  // more Refreshes while it runs: the same copy, no second build (also past joinMs, 5 s)
  r.clock.add(20_000);
  assert.equal(await r.cache.get("k", r.build("v3"), true), "v1");
  assert.equal(r.builds(), 2, "never two builds at once");
  r.release();
  await tick();
  assert.equal(r.cache.state("k").building, false);
  assert.equal(await r.cache.get("k", r.build("x")), "v2", "the next read gets the new copy");
  assert.equal(r.builds(), 2);
});

test("forceInBackground: with no copy yet a forced read waits, and joins the build already running", async () => {
  const r = rig({ forceInBackground: true });
  const first = r.cache.get("k", r.build("v1"));
  r.clock.add(60_000); // long past joinMs: still one build
  const forced = r.cache.get("k", r.build("other"), true);
  assert.equal(r.builds(), 1, "the Refresh joined the first build");
  r.release();
  assert.equal(await first, "v1");
  assert.equal(await forced, "v1");
});

test("forceInBackground: a failed background rebuild keeps the copy and is reported", async () => {
  const errors = [];
  const r = rig({ forceInBackground: true, onError: (k, e) => errors.push([k, e.message]) });
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  assert.equal(await r.cache.get("k", r.build("v2"), true), "v1");
  r.fail();
  await tick();
  assert.deepEqual(errors, [["k", "db down"]]);
  assert.equal(await r.cache.get("k", r.build("x")), "v1", "the old copy stays");
});

test("without forceInBackground a forced read still waits for a new build (the other caches)", async () => {
  const r = rig();
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  const forced = r.cache.get("k", r.build("v2"), true);
  r.release();
  assert.equal(await forced, "v2");
});

test("warm: nothing while the copy is fresh; otherwise one rebuild, joined by whoever else asks", async () => {
  const r = rig();
  // nothing built yet: warm builds, and a page read meanwhile shares that build
  const w = r.cache.warm("k", r.build("v1"));
  const page = r.cache.get("k", r.build("other"));
  assert.equal(r.builds(), 1);
  r.release();
  assert.equal(await w, true, "it built");
  assert.equal(await page, "v1");
  // fresh: warm does nothing
  r.clock.add(30_000);
  assert.equal(await r.cache.warm("k", r.build("x")), false);
  assert.equal(r.builds(), 1);
  // stale: warm rebuilds; a second warm and a page read meanwhile start nothing more, and the page is served at once
  r.clock.add(60_000);
  const w2 = r.cache.warm("k", r.build("v2"));
  const w3 = r.cache.warm("k", r.build("v3"));
  assert.equal(await r.cache.get("k", r.build("v4")), "v1");
  assert.equal(r.builds(), 2, "one rebuild for all three");
  r.release();
  assert.equal(await w2, true);
  assert.equal(await w3, true);
  assert.equal(await r.cache.get("k", r.build("x")), "v2");
});

test("warm: a failed rebuild rejects (the loop retries) and the old copy stays", async () => {
  const r = rig();
  const p = r.cache.get("k", r.build("v1"));
  r.release();
  await p;
  r.clock.add(90_000);
  const w = r.cache.warm("k", r.build("v2"));
  r.fail();
  await assert.rejects(w, /db down/);
  assert.equal(await r.cache.get("k", r.build("v3")), "v1", "still served");
});

test("peek and state: what is held, without starting a build or counting as a use", async () => {
  const r = rig();
  assert.equal(r.cache.peek("k"), undefined);
  assert.deepEqual(r.cache.state("k"), { has: false, at: null, building: false });
  assert.equal(r.builds(), 0);
  assert.deepEqual(r.cache.keys(), [], "asking does not make a key");
  const p = r.cache.get("k", r.build("v1"));
  assert.deepEqual(r.cache.state("k"), { has: false, at: null, building: true });
  r.release();
  await p;
  assert.equal(r.cache.peek("k"), "v1");
  assert.deepEqual(r.cache.state("k"), { has: true, at: 1_000_000, building: false });
});
