// node --test scripts/stu-refresh.test.mjs
// WARM (17 Dec 2026): Refresh answers at once with the copy the server holds; the page then asks a tiny status read
// every few seconds and reads again once when the newer copy is there (app/lib/stu/refresh-poll.ts). Also here: the
// build's pieces that changed so the server keeps answering (istDay, sinceReset in steps, the paced loops).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REFRESH_IDLE_ANSWERS, REFRESH_MAX_MS, REFRESH_POLL_MS, isNewer, watchForNewer } from "../app/lib/stu/refresh-poll.ts";
import { IST_OFFSET_MS, istDay, sinceReset, sinceResetSteps, sources } from "../app/lib/stu/model.ts";

const tick = () => new Promise((r) => setImmediate(r));
const A = "2030-01-10T06:30:00.000Z";
const B = "2030-01-10T06:31:10.000Z";

function rig(answers, over = {}) {
  let t = 0;
  const timers = [];
  const log = { reads: 0, newer: 0, ended: 0 };
  const cancel = watchForNewer({
    have: A,
    read: async () => {
      log.reads++;
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (a instanceof Error) throw a;
      return a;
    },
    onNewer: () => log.newer++,
    onEnd: () => log.ended++,
    setTimer: (fn, ms) => {
      const h = { fn, ms };
      timers.push(h);
      return h;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h);
      if (i >= 0) timers.splice(i, 1);
    },
    now: () => t,
    ...over,
  });
  const fire = async () => {
    const h = timers.shift();
    assert.ok(h, "a timer is set");
    t += h.ms;
    h.fn();
    await tick();
  };
  return { log, timers, fire, cancel, add: (ms) => (t += ms) };
}

test("isNewer: by build time; no time is never newer; anything is newer than nothing", () => {
  assert.equal(isNewer(A, B), true);
  assert.equal(isNewer(B, A), false);
  assert.equal(isNewer(A, A), false);
  assert.equal(isNewer(A, null), false);
  assert.equal(isNewer(A, "not a date"), false);
  assert.equal(isNewer(null, A), true);
});

test("the page reads again once, when the copy being built is ready, and the watch ends", async () => {
  const r = rig([{ generatedAt: A, building: true }, { generatedAt: A, building: true }, { generatedAt: B, building: false }]);
  assert.equal(r.log.reads, 0, "nothing is read at once: the Refresh itself already answered");
  assert.equal(r.timers[0].ms, REFRESH_POLL_MS);
  await r.fire();
  await r.fire();
  assert.equal(r.log.newer, 0);
  await r.fire();
  assert.deepEqual(r.log, { reads: 3, newer: 1, ended: 1 });
  assert.equal(r.timers.length, 0, "no more reads");
});

test("an answer from the server that is not rebuilding does not end the watch; a few in a row do", async () => {
  const idle = { generatedAt: A, building: false };
  const r = rig([idle, { generatedAt: A, building: true }, idle, idle, { generatedAt: B, building: false }]);
  await r.fire(); // idle 1
  await r.fire(); // building: the count starts again
  await r.fire(); // idle 1
  await r.fire(); // idle 2
  assert.equal(r.log.ended, 0);
  await r.fire(); // newer
  assert.deepEqual(r.log, { reads: 5, newer: 1, ended: 1 });

  const r2 = rig([idle]);
  for (let i = 0; i < REFRESH_IDLE_ANSWERS; i++) await r2.fire();
  assert.deepEqual(r2.log, { reads: REFRESH_IDLE_ANSWERS, newer: 0, ended: 1 }, "nothing newer and nothing being built: it stops");
  assert.equal(r2.timers.length, 0);
});

test("it gives up after the limit, and a failed status read is not fatal", async () => {
  const r = rig([{ generatedAt: A, building: true }]);
  const polls = Math.ceil(REFRESH_MAX_MS / REFRESH_POLL_MS);
  for (let i = 0; i < polls; i++) await r.fire();
  assert.equal(r.log.ended, 1);
  assert.equal(r.log.newer, 0);
  assert.equal(r.timers.length, 0);

  const r2 = rig([new Error("network"), { generatedAt: B, building: false }]);
  await r2.fire();
  assert.equal(r2.log.ended, 0);
  await r2.fire();
  assert.deepEqual(r2.log, { reads: 2, newer: 1, ended: 1 });
});

test("cancel (the page went away) stops the reads and calls nothing", async () => {
  const r = rig([{ generatedAt: A, building: true }]);
  await r.fire();
  r.cancel();
  assert.equal(r.timers.length, 0);
  assert.deepEqual(r.log, { reads: 1, newer: 0, ended: 0 });
});

// ------------------------------------------------------------ the build's pieces

test("istDay gives the same day as before for every time, and keeps refusing a time that is not one", () => {
  const old = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
  const base = Date.UTC(2026, 10, 3);
  const samples = [0, 1, -1, 86_399_999, 86_400_000, -86_400_000, base, base - 1, base + 1];
  // every IST midnight of a year, a millisecond either side, and scattered times
  for (let d = 0; d < 366; d++) {
    const m = base + d * 86_400_000 - IST_OFFSET_MS;
    samples.push(m - 1, m, m + 1, m + 12_345_678);
  }
  let seed = 7;
  for (let i = 0; i < 5_000; i++) samples.push(Math.floor(((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 4e12) - 1e12);
  samples.push(1.5, -0.5, 1_700_000_000_000.75);
  for (const ms of samples) assert.equal(istDay(ms), old(ms), `istDay(${ms})`);
  // asked twice: the kept text is the same text
  for (const ms of samples.slice(0, 50)) assert.equal(istDay(ms), old(ms));
  assert.throws(() => istDay(NaN), RangeError);
  assert.throws(() => istDay(Infinity), RangeError);
});

function dataset() {
  const t0 = Date.parse("2026-11-01T00:00:00+05:30");
  const day = (k) => istDay(t0 + k * 86_400_000);
  const users = Array.from({ length: 60 }, (_, i) => ({
    id: `u${i}`, email: `u${i}@example.test`, name: `U ${i}`, internal: i % 17 === 0 ? "staff (admin)" : null,
    created: t0 + i * 3_600_000, joined: t0 + i * 3_600_000, existing: false, ch: ["meta_paid", "google_organic", "not_captured"][i % 3],
    touch: i % 2 ? { source: "instagram", medium: "paid", campaign: `c${i % 4}`, referrer: null, device: null, city: null } : null,
    t: i % 3 ? { onboarded: t0 + i * 3_600_000 + 5_000, paid: i % 9 === 0 ? t0 + (i + 30) * 3_600_000 : undefined } : {},
    j: i % 2 ? { opened_desk: t0 + (i + 1) * 3_600_000 } : {}, via: null, testPaid: i % 11 === 0 ? t0 + i * 7_200_000 : null, device: null, inapp: null,
  }));
  for (const u of users) for (const k of Object.keys(u.t)) if (u.t[k] === undefined) delete u.t[k];
  const visitors = Array.from({ length: 90 }, (_, i) => ({
    id: `v${i}`, u: i % 4 === 0 ? i % 60 : -1, ch: ["meta_paid", "direct", "not_captured"][i % 3], device: null, city: null,
    days: i % 5 === 0 ? {} : { visited_home: [day(i % 6), day((i % 6) + 1)] }, first: i % 7 === 0 ? {} : { visited_home: t0 + i * 1_800_000 },
  }));
  const act = Array.from({ length: 400 }, (_, i) => [["chat_desk", "job_view", "pay", "active_day"][i % 4], i % 60, day(i % 7), 1 + (i % 3), i % 4 === 2 ? 29_900 : 0]);
  const calls = Array.from({ length: 80 }, (_, i) => [i % 60, "onboarding", i % 3 ? "ready" : "failed", null, t0 + i * 5_000_000, t0 + i * 5_000_000 + 1_000, null, 300, 0, 1, i % 3 ? 1 : 0]);
  const fails = Array.from({ length: 30 }, (_, i) => [i % 60, t0 + i * 9_000_000, "mic blocked"]);
  return {
    t0,
    d: {
      generatedAt: new Date(t0 + 8 * 86_400_000).toISOString(), missing: [], journeyLive: true, sourceLive: true, journeyStart: t0, journeyLiveStart: t0,
      pageViewStart: t0, truthOn: {}, users, visitors, act, calls, fails, journeySteps: [], envs: [], testUsers: [],
      payFx: [[9, day(3), "USD", 2_899, 269_600], [18, day(0), "USD", 2_899, 269_600]],
    },
  };
}

test("sinceReset in steps (the server rests between them) gives exactly what sinceReset gives", () => {
  const { d, t0 } = dataset();
  for (const from of [t0 - 86_400_000, t0 + 2 * 86_400_000 + 3_600_000, t0 + 5 * 86_400_000, t0 + 40 * 86_400_000]) {
    const whole = sinceReset(d, from);
    const steps = sinceResetSteps(d, from);
    let rests = 0;
    let r;
    while (!(r = steps.next()).done) rests++;
    assert.deepEqual(r.value, whole);
    assert.deepEqual(Object.keys(r.value), Object.keys(whole), "the same fields in the same order");
    assert.ok(rests >= 8, `${rests} places to rest`);
  }
  // people with nothing after the line are dropped and the rest renumbered, as before
  const late = sinceReset(d, t0 + 5 * 86_400_000);
  assert.ok(late.users.length > 0 && late.act.length > 0 && late.act.length < d.act.length);
  assert.ok(late.act.every((a) => a[1] >= 0 && a[1] < late.users.length));
  assert.equal(sinceReset(d, t0 + 40 * 86_400_000).users.length, 0);
});

test("a large dataset: many visitors in few channels are grouped in the same order as one by one (no copy per add)", () => {
  const { d } = dataset();
  const big = {
    ...d,
    visitors: Array.from({ length: 30_000 }, (_, i) => ({ id: `v${i}`, u: -1, ch: ["meta_paid", "direct"][i % 2], device: null, city: null, days: { visited_home: ["2026-11-02"] }, first: { visited_home: Date.parse("2026-11-02T10:00:00+05:30") } })),
  };
  const f = { start: "2026-11-01", end: "2026-11-08", internal: true, channel: "all" };
  const t0 = performance.now();
  const s = sources(big, f, "channel");
  const ms = performance.now() - t0;
  assert.equal(s.visitors.get("meta_paid").length, 15_000);
  assert.deepEqual(s.visitors.get("direct").slice(0, 3), ["v1", "v3", "v5"]);
  assert.deepEqual([...s.visitors.keys()], ["meta_paid", "direct"]);
  assert.ok(ms < 1_000, `took ${Math.round(ms)} ms`);
});

test("data.server.ts: every row loop of the build rests, no spread of every visitor, the reset runs in steps", () => {
  const src = readFileSync(new URL("../app/lib/stu/data.server.ts", import.meta.url), "utf8");
  const load = src.slice(src.indexOf("async function load("), src.indexOf("/** Every query runs in one read-only transaction"));
  const loops = load.match(/for \(const r of /g) ?? [];
  const paced = load.match(/for \(const r of [^]*?\{\n\s+if \(pace\.due\(\)\) await pace\.rest\(\);/g) ?? [];
  assert.ok(loops.length >= 18, `${loops.length} row loops`);
  assert.equal(paced.length, loops.length, "each row loop asks the pacer first");
  assert.doesNotMatch(src, /\.push\(\.\.\.vmap\.values\(\)\)/, "a spread of every visitor overflows the stack past about 120,000");
  assert.match(src, /sinceResetSteps\(raw, from\)/);
  const ov = readFileSync(new URL("../app/lib/stu/overview.server.ts", import.meta.url), "utf8");
  assert.match(ov, /await ownTurn\(\);\n\s+const refs = new Refs\(d\);/, "each Overview section is worked out on a turn of its own");
});

test("/api/stu?view=status is the tiny read the pages poll", () => {
  const api = readFileSync(new URL("../app/routes/api.stu.tsx", import.meta.url), "utf8");
  assert.match(api, /view === "status"\) return Response\.json\(stuStatus\(\)/);
  assert.ok(api.indexOf("requireAdmin(request)") < api.indexOf('view === "status"'), "behind the admin login like the rest");
});
