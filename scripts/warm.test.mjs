// node --test scripts/warm.test.mjs
// WARM (17 Dec 2026): the server keeps the Stu dataset warm on a timer (app/lib/warm.ts warmLoop), one build at a time,
// and long loops rest for a turn of the event loop (pacer, ownTurn) so health probes are answered during a build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ownTurn, pacer, warmLoop } from "../app/lib/warm.ts";

const tick = () => new Promise((r) => setImmediate(r));

/** hand-driven timers: fire() runs the one that is due next */
function clock() {
  let t = 0;
  const timers = [];
  return {
    now: () => t,
    add: (ms) => (t += ms),
    setTimer: (fn, ms) => {
      const h = { fn, at: t + ms, ms, unrefd: false, unref() { this.unrefd = true; } };
      timers.push(h);
      return h;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h);
      if (i >= 0) timers.splice(i, 1);
    },
    timers,
    async fire() {
      const h = timers.shift();
      assert.ok(h, "a timer is set");
      t = Math.max(t, h.at);
      h.fn();
      await tick();
    },
  };
}

function rig(over = {}) {
  const c = clock();
  const pending = [];
  let runs = 0;
  const done = [];
  const errors = [];
  const loop = warmLoop({
    run: () => {
      runs++;
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
    firstMs: 5_000, everyMs: 300_000, retryMs: 60_000,
    onDone: (ms, v) => done.push([ms, v]),
    onError: (e) => errors.push(e),
    setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now,
    ...over,
  });
  return { c, loop, pending, runs: () => runs, done, errors };
}

test("the first run is a few seconds after start, on an unref'd timer, and not before", async () => {
  const r = rig();
  assert.equal(r.runs(), 0, "nothing runs at start");
  assert.equal(r.c.timers.length, 1);
  assert.equal(r.c.timers[0].ms, 5_000);
  assert.equal(r.c.timers[0].unrefd, true, "the timer never keeps the process alive");
  await r.c.fire();
  assert.equal(r.runs(), 1);
  assert.equal(r.loop.running(), true);
});

test("the next run is set only when the last one is over: never two at once", async () => {
  const r = rig();
  await r.c.fire();
  assert.equal(r.c.timers.length, 0, "no timer while a run is going");
  // however long the run takes, nothing else starts
  r.c.add(20 * 60_000);
  await tick();
  assert.equal(r.runs(), 1);
  r.pending.shift().resolve(true);
  await tick();
  assert.equal(r.loop.running(), false);
  assert.deepEqual(r.done, [[20 * 60_000, true]], "told how long it took and what it built");
  assert.equal(r.c.timers.length, 1);
  assert.equal(r.c.timers[0].ms, 300_000, "then every 5 minutes");
  assert.equal(r.c.timers[0].unrefd, true);
  await r.c.fire();
  assert.equal(r.runs(), 2);
});

test("a kick joins the run that is going and does not start a second one", async () => {
  const r = rig();
  await r.c.fire();
  const a = r.loop.kick();
  const b = r.loop.kick();
  assert.equal(r.runs(), 1, "one run for the timer and both kicks");
  r.pending.shift().resolve("x");
  assert.equal(await a, true);
  assert.equal(await b, true);
  // with nothing going, a kick runs now and leaves the timer alone
  const before = r.c.timers.length;
  const k = r.loop.kick();
  assert.equal(r.runs(), 2);
  r.pending.shift().resolve("y");
  assert.equal(await k, true);
  assert.equal(r.c.timers.length, before, "a kick does not add a timer");
});

test("a failed run is reported, tried again sooner, and the loop goes on", async () => {
  const r = rig();
  await r.c.fire();
  r.pending.shift().reject(new Error("db down"));
  await tick();
  assert.equal(r.errors.length, 1);
  assert.equal(r.c.timers[0].ms, 60_000, "retry after a minute, not five");
  await r.c.fire();
  assert.equal(r.runs(), 2);
  r.pending.shift().resolve(true);
  await tick();
  assert.equal(r.c.timers[0].ms, 300_000);
});

test("a run that throws at once, or a callback that throws, does not stop the loop", async () => {
  const c = clock();
  let runs = 0;
  warmLoop({
    run: () => {
      runs++;
      throw new Error("boom");
    },
    firstMs: 1, everyMs: 10, retryMs: 5, onError: () => { throw new Error("logger broke"); },
    setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now,
  });
  await c.fire();
  assert.equal(runs, 1);
  assert.equal(c.timers.length, 1, "the next run is still set");
  await c.fire();
  assert.equal(runs, 2);
});

test("stop clears the timer and nothing runs after", async () => {
  const r = rig();
  r.loop.stop();
  assert.equal(r.c.timers.length, 0);
  // stopped while a run is going: that run ends, no next one is set
  const r2 = rig();
  await r2.c.fire();
  r2.loop.stop();
  r2.pending.shift().resolve(true);
  await tick();
  assert.equal(r2.c.timers.length, 0);
});

test("pacer: due only after the budget, checked once every N rows; rest waits a turn and restarts the budget", async () => {
  let t = 0;
  let waits = 0;
  const p = pacer(10, 4, () => t, async () => { waits++; });
  // 3 calls: the clock is not even read
  t = 100;
  assert.deepEqual([p.due(), p.due(), p.due()], [false, false, false]);
  assert.equal(p.due(), true, "the 4th call reads the clock: 100 ms held");
  await p.rest();
  assert.equal(waits, 1);
  assert.equal(p.rests(), 1);
  t += 5;
  assert.deepEqual([p.due(), p.due(), p.due(), p.due()], [false, false, false, false], "5 ms since the rest: under the budget");
  t += 5;
  assert.deepEqual([p.due(), p.due(), p.due(), p.due()], [false, false, false, true]);
});

test("a paced loop over many rows lets other work in: the event loop turns while it runs", async () => {
  const p = pacer(2, 64);
  let turns = 0;
  let going = true;
  (function spin() {
    if (!going) return;
    turns++;
    setImmediate(spin);
  })();
  const t0 = performance.now();
  let x = 0;
  while (performance.now() - t0 < 60) {
    if (p.due()) await p.rest();
    x += Math.sqrt(x + 1);
  }
  going = false;
  assert.ok(p.rests() >= 5, `rested ${p.rests()} times in 60 ms`);
  assert.ok(turns >= 5, `the event loop turned ${turns} times meanwhile`);
});

test("ownTurn: heavy steps asked for together each get a turn of their own, in order", async () => {
  const order = [];
  let between = 0;
  const work = async (name) => {
    await ownTurn();
    order.push(name);
    // something that arrives while a step runs is handled before the next step
    setImmediate(() => between++);
    const seen = between;
    return seen;
  };
  const seen = await Promise.all([work("a"), work("b"), work("c")]);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.deepEqual(seen, [0, 1, 2], "the event loop ran what arrived between each step");
});
