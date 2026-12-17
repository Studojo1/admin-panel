// node --test scripts/dau-growth.test.mjs
// DAU-GROWTH (17 Dec 2026, the owner: "average DAU growth ... per day, per 3 days, per week"): the Overview card's
// rules (app/lib/stu/dau-growth.ts): whole days only, the window a picked range is read as, buckets anchored on the
// last day, the change from the bucket before, the mean of the changes, and nothing before the count-from line.
// The DAU it buckets is model.ts activity(), the Active students card's count. Every person here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STEPS, activeCell } from "../app/lib/stu/model.ts";
import { GROWTH_BUCKETS, MIN_DAYS, WIDE_DAYS, addDays, dauGrowthBody, growthPct, growthSeries, growthText, growthWindow } from "../app/lib/stu/dau-growth.ts";

/** DAU by day from a list starting on `first`. */
const series = (first, counts) => {
  const m = new Map(counts.map((v, k) => [addDays(first, k), v]));
  return (day) => m.get(day) ?? 0;
};

test("the buckets: a day, 3 days, a week", () => {
  assert.deepEqual(GROWTH_BUCKETS.map((b) => [b.key, b.days, b.label]), [["day", 1, "Day"], ["three", 3, "3 days"], ["week", 7, "Week"]]);
  assert.equal(MIN_DAYS, 7);
  assert.equal(WIDE_DAYS, 30);
});

test("growth %: one decimal, nothing to set against is null, never a divide by zero", () => {
  assert.equal(growthPct(110, 100), 10);
  assert.equal(growthPct(90, 100), -10);
  assert.equal(growthPct(100, 100), 0);
  assert.equal(growthPct(4, 3), 33.3);
  assert.equal(growthPct(5, 0), null, "nobody active before: no %");
  assert.equal(growthPct(5, null), null);
  assert.equal(growthText(12.4), "+12.4%");
  assert.equal(growthText(-3), "-3%");
  assert.equal(growthText(0), "0%");
  assert.equal(growthText(null), "n/a");
  assert.equal(growthText(21733.3), "+21,733%", "a jump from a handful of people reads as a whole number");
});

test("the window: a range that ends today is the same number of whole days ending yesterday", () => {
  // 7 days on the Overview is 11 to 17 Dec with today the 17th: read as the 7 full days 10 to 16 Dec.
  assert.deepEqual(growthWindow("2026-12-11", "2026-12-17", "2026-12-17", "2026-11-03"), { start: "2026-12-10", end: "2026-12-16", days: 7, widened: false, todayLeftOut: true });
  assert.deepEqual(growthWindow("2026-11-18", "2026-12-17", "2026-12-17", "2026-11-03"), { start: "2026-11-17", end: "2026-12-16", days: 30, widened: false, todayLeftOut: true });
});

test("the window: a past range is read as it is", () => {
  assert.deepEqual(growthWindow("2026-12-01", "2026-12-10", "2026-12-17", "2026-11-03"), { start: "2026-12-01", end: "2026-12-10", days: 10, widened: false, todayLeftOut: false });
});

test("the window: under a week (Today, Yesterday) shows the 30 full days to its end", () => {
  assert.deepEqual(growthWindow("2026-12-17", "2026-12-17", "2026-12-17", "2026-11-03"), { start: "2026-11-17", end: "2026-12-16", days: 30, widened: true, todayLeftOut: true });
  assert.deepEqual(growthWindow("2026-12-16", "2026-12-16", "2026-12-17", "2026-11-03"), { start: "2026-11-17", end: "2026-12-16", days: 30, widened: true, todayLeftOut: false });
});

test("the window: never before the count-from line; since launch on launch day has no full day", () => {
  assert.deepEqual(growthWindow("2026-11-03", "2026-12-17", "2026-12-17", "2026-11-03"), { start: "2026-11-03", end: "2026-12-16", days: 44, widened: false, todayLeftOut: true });
  assert.deepEqual(growthWindow("2026-11-03", "2026-11-10", "2026-11-10", "2026-11-05"), { start: "2026-11-05", end: "2026-11-09", days: 5, widened: false, todayLeftOut: true });
  assert.equal(growthWindow("2026-11-03", "2026-11-03", "2026-11-03", "2026-11-03").days, 0);
});

test("by day: each day against the day before, the first against the day before the window", () => {
  // 1 to 8 Dec; the window is 2 to 8 Dec, so 1 Dec is the day before it.
  const dau = series("2026-12-01", [100, 110, 121, 121, 242, 121, 121, 133]);
  const s = growthSeries("day", "2026-12-02", "2026-12-08", null, dau);
  assert.equal(s.size, 1);
  assert.deepEqual(s.points.map((p) => p.to), ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]);
  assert.deepEqual(s.points.map((p) => p.avg), [110, 121, 121, 242, 121, 121, 133]);
  assert.deepEqual(s.points.map((p) => p.growth), [10, 10, 0, 100, -50, 0, 9.9]);
  assert.deepEqual(s.before, { from: "2026-12-01", to: "2026-12-01", avg: 100, growth: null });
  assert.equal(s.changes, 7);
  assert.equal(s.avgGrowth, 11.4, "the mean of the 7 changes: (10 + 10 + 0 + 100 - 50 + 0 + 9.9) / 7");
  assert.equal(s.net, 33, "100 to 133");
});

test("by 3 days: buckets end on the last day and go back; only whole buckets inside the window", () => {
  // 10 days, 1 to 10 Dec. Window 4 to 10 Dec (7 days): buckets 5 to 7 and 8 to 10; 2 to 4 Dec is the bucket before.
  const dau = series("2026-12-01", [9, 10, 20, 30, 20, 30, 40, 30, 60, 90]);
  const s = growthSeries("three", "2026-12-04", "2026-12-10", null, dau);
  assert.deepEqual(s.points.map((p) => [p.from, p.to, p.avg]), [["2026-12-05", "2026-12-07", 30], ["2026-12-08", "2026-12-10", 60]]);
  assert.deepEqual(s.before, { from: "2026-12-02", to: "2026-12-04", avg: 20, growth: null });
  assert.deepEqual(s.points.map((p) => p.growth), [50, 100]);
  assert.equal(s.avgGrowth, 75);
  assert.equal(s.net, 200, "20 a day to 60 a day");
});

test("by week: 7 days is one bucket set against the week before; 30 days is 4 buckets", () => {
  const dau = series("2026-11-01", Array.from({ length: 46 }, (_, k) => 100 + k)); // 1 Nov = 100 ... 16 Dec = 145
  const one = growthSeries("week", "2026-12-10", "2026-12-16", null, dau);
  assert.equal(one.points.length, 1);
  assert.deepEqual([one.points[0].from, one.points[0].to, one.points[0].avg], ["2026-12-10", "2026-12-16", 142]);
  assert.deepEqual([one.before.from, one.before.to, one.before.avg], ["2026-12-03", "2026-12-09", 135]);
  assert.equal(one.points[0].growth, 5.2);
  assert.equal(one.avgGrowth, 5.2);
  assert.equal(one.changes, 1);
  const four = growthSeries("week", "2026-11-17", "2026-12-16", null, dau);
  assert.deepEqual(four.points.map((p) => p.from), ["2026-11-19", "2026-11-26", "2026-12-03", "2026-12-10"], "4 whole weeks; 17 and 18 Nov are in the bucket before");
  assert.equal(four.changes, 4);
});

test("an average keeps one decimal and the change is worked out before rounding", () => {
  const dau = series("2026-12-01", [1, 1, 2, 1, 2, 2]); // 1.3333 then 1.6667: +25%
  const s = growthSeries("three", "2026-12-04", "2026-12-06", null, dau);
  assert.equal(s.before.avg, 1.3);
  assert.equal(s.points[0].avg, 1.7);
  assert.equal(s.points[0].growth, 25, "from the real averages, not 1.3 to 1.7 (30.8%)");
});

test("the count-from line: no bucket reaches before it, so the first one has nothing to be set against", () => {
  const dau = series("2026-11-03", [50, 60, 70, 80, 90, 100, 110, 120, 130]); // 3 to 11 Nov
  const day = growthSeries("day", "2026-11-03", "2026-11-11", "2026-11-03", dau);
  assert.equal(day.before, null);
  assert.equal(day.points[0].growth, null);
  assert.equal(day.changes, 8);
  assert.equal(day.net, 160, "50 to 130");
  const week = growthSeries("week", "2026-11-03", "2026-11-11", "2026-11-03", dau);
  assert.deepEqual(week.points.map((p) => [p.from, p.to]), [["2026-11-05", "2026-11-11"]], "3 and 4 Nov do not make a week");
  assert.equal(week.before, null);
  assert.equal(week.avgGrowth, null);
  assert.equal(week.net, null);
});

test("a day nobody was active: the day after has no %, and it is left out of the mean", () => {
  const dau = series("2026-12-01", [10, 0, 5, 10]);
  const s = growthSeries("day", "2026-12-02", "2026-12-04", null, dau);
  assert.deepEqual(s.points.map((p) => p.growth), [-100, null, 100]);
  assert.equal(s.changes, 2);
  assert.equal(s.avgGrowth, 0);
});

test("a window too short for a bucket has no points", () => {
  const s = growthSeries("week", "2026-12-12", "2026-12-16", null, () => 5);
  assert.deepEqual(s.points, []);
  assert.equal(s.avgGrowth, null);
});

test("the card: today is left out and shown apart; every bucket size from the same days", () => {
  const dau = series("2026-11-03", Array.from({ length: 45 }, (_, k) => 200 + 2 * k)); // 3 Nov = 200 ... 16 Dec = 286, 17 Dec = 288
  const b = dauGrowthBody({ start: "2026-12-11", end: "2026-12-17", today: "2026-12-17", countFromDay: "2026-11-03", dau });
  assert.deepEqual([b.start, b.end, b.days, b.widened, b.todayLeftOut], ["2026-12-10", "2026-12-16", 7, false, true]);
  assert.deepEqual(b.asked, { start: "2026-12-11", end: "2026-12-17" });
  assert.deepEqual(b.today, { day: "2026-12-17", dau: 288 });
  assert.equal(b.series.day.points.length, 7);
  assert.equal(b.series.three.points.length, 2);
  assert.equal(b.series.week.points.length, 1);
  assert.equal(b.series.day.points.at(-1).to, "2026-12-16", "today is in no bucket");
  const past = dauGrowthBody({ start: "2026-12-01", end: "2026-12-10", today: "2026-12-17", countFromDay: "2026-11-03", dau });
  assert.equal(past.today, null);
  assert.equal(past.series.day.points.length, 10);
});

test("DAU is the Active students count: the card buckets model.ts activity()", () => {
  // Three made-up people. Day 1: a and b active; day 2: a, b and c; a payment alone is not activity.
  const truthOn = Object.fromEntries(STEPS.map((s) => [s.key, s.key === "signed_up" || !!s.truth]));
  const at = (day) => Date.parse(`${day}T10:00:00+05:30`);
  const person = (id) => ({ id, email: `${id}@example.test`, name: id, internal: null, created: at("2026-12-01"), joined: at("2026-12-01"), existing: false, ch: "direct", touch: null, t: {}, j: {}, via: null, testPaid: null });
  const d = {
    generatedAt: "", missing: [], journeyLive: true, sourceLive: true, journeyStart: at("2026-12-01"), truthOn,
    users: [person("a"), person("b"), person("c")], visitors: [], calls: [], fails: [], journeySteps: [], envs: [], testUsers: [],
    act: [["desk", 0, "2026-12-01", 1, 0], ["job_open", 1, "2026-12-01", 2, 0], ["pay", 2, "2026-12-01", 1, 29900],
      ["desk", 0, "2026-12-02", 1, 0], ["chat_wa", 1, "2026-12-02", 1, 0], ["active_day:web", 2, "2026-12-02", 1, 0]],
  };
  const scope = new Set([0, 1, 2]);
  const dau = (day) => activeCell(d, new Set([day]), scope).v;
  const s = growthSeries("day", "2026-12-02", "2026-12-02", null, dau);
  assert.equal(s.before.avg, 2);
  assert.equal(s.points[0].avg, 3);
  assert.equal(s.points[0].growth, 50);
});

test("no em or en dashes in the card's words", () => {
  assert.ok(!/[–—]/.test(GROWTH_BUCKETS.map((b) => `${b.label} ${b.per}`).join(" ") + growthText(-5) + growthText(5)));
});
