// node --test scripts/fellowship-queue.test.mjs
// FELLOWSHIP QUEUE (8 Dec 2026): missed posts move up the order and nothing is lost; Studojo posts first each week.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planQueue } from "../app/lib/fellowship-queue.ts";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const P = (id, due, kind = "personal", what = "post") => ({ id, what, kind, due });
const after = (items, moves) => Object.fromEntries(items.map((i) => [i.id, moves.find((m) => m.id === i.id && m.what === i.what)?.to ?? i.due]));

test("nothing moves when nothing is missed and the Studojo posts already come first", () => {
  const items = [P(1, "2026-12-14", "studojo"), P(2, "2026-12-15", "studojo"), P(3, "2026-12-16"), P(4, "2026-12-17"), P(5, "2026-12-18")];
  assert.deepEqual(planQueue(items, "2026-12-14", DAYS, new Set()), []);
});

test("a missed post moves to today and the ones after it move back a day each, in order", () => {
  // Wed 9 Dec: Tuesday's post wasn't put up.
  const items = [P(1, "2026-12-08"), P(2, "2026-12-09"), P(3, "2026-12-10"), P(4, "2026-12-11"), P(5, "2026-12-14")];
  const moves = planQueue(items, "2026-12-09", DAYS, new Set());
  assert.deepEqual(after(items, moves), { 1: "2026-12-09", 2: "2026-12-10", 3: "2026-12-11", 4: "2026-12-14", 5: "2026-12-15" }, "weekends skipped, order kept");
  assert.equal(moves.find((m) => m.id === 1).why, "missed");
  assert.equal(moves.find((m) => m.id === 2).why, "pushed");
});

test("posts further out aren't pulled earlier into a gap", () => {
  const items = [P(1, "2026-12-08"), P(2, "2026-12-16")];
  assert.deepEqual(after(items, planQueue(items, "2026-12-09", DAYS, new Set())), { 1: "2026-12-09", 2: "2026-12-16" });
});

test("a day with a posted post is taken: the missed one goes to the next free day", () => {
  const items = [P(1, "2026-12-08"), P(2, "2026-12-10")];
  assert.deepEqual(after(items, planQueue(items, "2026-12-09", DAYS, new Set(["2026-12-09"]))), { 1: "2026-12-10", 2: "2026-12-11" });
});

test("missed Studojo posts go before missed personal ones", () => {
  const items = [P(1, "2026-12-04"), P(2, "2026-12-07", "studojo"), P(3, "2026-12-09")];
  assert.deepEqual(after(items, planQueue(items, "2026-12-09", DAYS, new Set())), { 2: "2026-12-09", 1: "2026-12-10", 3: "2026-12-11" });
});

test("Studojo first within each week: the week's Studojo posts take its first days", () => {
  // Mon stu, Tue per, Wed per, Thu stu, Fri per, as written today; from Monday 14 Dec.
  const items = [P(1, "2026-12-14", "studojo"), P(2, "2026-12-15"), P(3, "2026-12-16"), P(4, "2026-12-17", "studojo"), P(5, "2026-12-18")];
  const moves = planQueue(items, "2026-12-14", DAYS, new Set());
  assert.deepEqual(after(items, moves), { 1: "2026-12-14", 4: "2026-12-15", 2: "2026-12-16", 3: "2026-12-17", 5: "2026-12-18" });
  assert.equal(moves.find((m) => m.id === 4).why, "studojo first");
  // Mid-week (Wednesday), with Monday's Studojo post up: Thursday's moves to today.
  const mid = [P(3, "2026-12-16"), P(4, "2026-12-17", "studojo"), P(5, "2026-12-18")];
  assert.deepEqual(after(mid, planQueue(mid, "2026-12-16", DAYS, new Set(["2026-12-14"]))), { 4: "2026-12-16", 3: "2026-12-17", 5: "2026-12-18" });
});

test("the queue runs across weeks, and each week puts its Studojo posts first", () => {
  // Friday 11 Dec missed; next week is Mon stu, Tue per, Wed per, Thu stu, Fri per.
  const items = [P(9, "2026-12-11"), P(1, "2026-12-14", "studojo"), P(2, "2026-12-15"), P(3, "2026-12-16"), P(4, "2026-12-17", "studojo"), P(5, "2026-12-18")];
  const got = after(items, planQueue(items, "2026-12-14", DAYS, new Set()));
  assert.deepEqual(got, { 1: "2026-12-14", 4: "2026-12-15", 9: "2026-12-16", 2: "2026-12-17", 3: "2026-12-18", 5: "2026-12-21" }, "nothing lost, nothing new needed");
});

test("drafts are in the queue too, so a post never lands on a draft's day", () => {
  const items = [P(1, "2026-12-08"), P(7, "2026-12-09", "personal", "draft"), P(2, "2026-12-10")];
  const moves = planQueue(items, "2026-12-09", DAYS, new Set());
  assert.deepEqual(moves.map((m) => [m.what, m.id, m.to]), [["post", 1, "2026-12-09"], ["draft", 7, "2026-12-10"], ["post", 2, "2026-12-11"]]);
});

test("running it again changes nothing", () => {
  const items = [P(9, "2026-12-11"), P(1, "2026-12-14", "studojo"), P(2, "2026-12-15"), P(4, "2026-12-17", "studojo")];
  const once = planQueue(items, "2026-12-14", DAYS, new Set());
  const moved = items.map((i) => ({ ...i, due: after(items, once)[i.id] }));
  assert.deepEqual(planQueue(moved, "2026-12-14", DAYS, new Set()), []);
});

test("wiring: posts move from midnight 9 Dec, the first day each post was meant for is kept, and each move is written down", () => {
  const src = readFileSync(new URL("../app/lib/fellowship-rollover.server.ts", import.meta.url), "utf8");
  assert.match(src, /export const QUEUE_FROM = "2026-12-09T00:00:00\+05:30";/);
  assert.match(src, /const MOVE_POSTS = true;/);
  assert.match(src, /SET planned_due = COALESCE\(planned_due, due_date\), due_date = \$\{m\.to\}::date/);
  assert.match(src, /const move = \{ from: m\.from, to: m\.to, at: now\.toISOString\(\), why: m\.why \};/);
  assert.match(src, /c\.status = 'active'/, "paused and removed fellows are left alone");
  assert.match(src, /status = 'posted' AND due_date >= \$\{today\}::date/, "a day with a posted post is taken");
});
