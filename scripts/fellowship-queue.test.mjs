// node --test scripts/fellowship-queue.test.mjs
// FELLOWSHIP QUEUE (8 Dec 2026): missed posts move up the order and nothing is lost; Studojo posts first each week.
// 12 Dec 2026 audit: weeks run Wednesday to Tuesday, today's post is left alone after the night's run, drafts only take
// free days, a weekend-dated post doesn't push the whole queue, and only a real miss is written down as "missed".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FOREVER, backlogEnd, everMissed, pausedThrough, planFellow, planQueue, weekOf } from "../app/lib/fellowship-queue.ts";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
/** The night's run (after midnight, before the 10 am fellow emails); without it, a run later in the day. */
const NIGHT = { midnight: true };
const P = (id, due, kind = "personal", what = "post") => ({ id, what, kind, due });
const D = (id, due, kind = "personal") => P(id, due, kind, "draft");
const key = (i) => `${i.what}${i.id}`;
const after = (items, moves) => Object.fromEntries(items.map((i) => [i.id, moves.find((m) => m.id === i.id && m.what === i.what)?.to ?? i.due]));
const why = (moves, id, what = "post") => moves.find((m) => m.id === id && m.what === what)?.why;
// December 2026: Wed 9, Mon 14, Tue 15, Wed 16 ... Sat 19, Sun 20, Mon 21, Tue 22, Wed 23.

test("nothing moves when nothing is missed and the Studojo posts already come first", () => {
  const items = [P(1, "2026-12-16", "studojo"), P(2, "2026-12-17", "studojo"), P(3, "2026-12-18"), P(4, "2026-12-21"), P(5, "2026-12-22")];
  assert.deepEqual(planQueue(items, "2026-12-16", DAYS, new Set(), NIGHT), []);
  assert.deepEqual(planQueue(items, "2026-12-16", DAYS, new Set()), []);
});

test("a missed post moves to today and the ones after it move back a day each, in order", () => {
  // Wed 9 Dec, the night's run: Tuesday's post wasn't put up.
  const items = [P(1, "2026-12-08"), P(2, "2026-12-09"), P(3, "2026-12-10"), P(4, "2026-12-11"), P(5, "2026-12-14")];
  const moves = planQueue(items, "2026-12-09", DAYS, new Set(), NIGHT);
  assert.deepEqual(after(items, moves), { 1: "2026-12-09", 2: "2026-12-10", 3: "2026-12-11", 4: "2026-12-14", 5: "2026-12-15" }, "weekends skipped, order kept");
  assert.equal(why(moves, 1), "missed");
  assert.equal(why(moves, 2), "pushed");
});

test("posts further out aren't pulled earlier into a gap", () => {
  const items = [P(1, "2026-12-08"), P(2, "2026-12-16")];
  assert.deepEqual(after(items, planQueue(items, "2026-12-09", DAYS, new Set(), NIGHT)), { 1: "2026-12-09", 2: "2026-12-16" });
});

test("a day with a posted post is taken: the missed one goes to the next free day", () => {
  const items = [P(1, "2026-12-08"), P(2, "2026-12-10")];
  assert.deepEqual(after(items, planQueue(items, "2026-12-09", DAYS, new Set(["2026-12-09"]), NIGHT)), { 1: "2026-12-10", 2: "2026-12-11" });
});

test("missed Studojo posts go before missed personal ones", () => {
  const items = [P(1, "2026-12-04"), P(2, "2026-12-07", "studojo"), P(3, "2026-12-09")];
  assert.deepEqual(after(items, planQueue(items, "2026-12-09", DAYS, new Set(), NIGHT)), { 2: "2026-12-09", 1: "2026-12-10", 3: "2026-12-11" });
});

test("Studojo first within each Wednesday-to-Tuesday week: the week's Studojo posts take its first days", () => {
  // The week of Wed 16 as written: Wed stu, Thu per, Fri per, Mon stu, Tue per; seen on Tuesday 15.
  const items = [P(1, "2026-12-16", "studojo"), P(2, "2026-12-17"), P(3, "2026-12-18"), P(4, "2026-12-21", "studojo"), P(5, "2026-12-22")];
  const moves = planQueue(items, "2026-12-15", DAYS, new Set());
  assert.deepEqual(after(items, moves), { 1: "2026-12-16", 4: "2026-12-17", 2: "2026-12-18", 3: "2026-12-21", 5: "2026-12-22" });
  assert.equal(why(moves, 4), "studojo first");
  // Mid-week (Thursday afternoon), Wednesday's post up: today's stays, the Studojo post goes first of the days left.
  const mid = [P(2, "2026-12-17"), P(3, "2026-12-18"), P(4, "2026-12-21", "studojo"), P(5, "2026-12-22")];
  assert.deepEqual(after(mid, planQueue(mid, "2026-12-17", DAYS, new Set(["2026-12-16"]))), { 2: "2026-12-17", 4: "2026-12-18", 3: "2026-12-21", 5: "2026-12-22" });
});

test("the queue runs across weeks, and each week puts its Studojo posts first", () => {
  // Tuesday 15 Dec missed; the week of Wed 16 is Wed stu, Thu per, Fri per, Mon stu, Tue per.
  const items = [P(9, "2026-12-15"), P(1, "2026-12-16", "studojo"), P(2, "2026-12-17"), P(3, "2026-12-18"), P(4, "2026-12-21", "studojo"), P(5, "2026-12-22")];
  const moves = planQueue(items, "2026-12-16", DAYS, new Set(), NIGHT);
  assert.deepEqual(after(items, moves), { 1: "2026-12-16", 4: "2026-12-17", 9: "2026-12-18", 2: "2026-12-21", 3: "2026-12-22", 5: "2026-12-23" }, "nothing lost, nothing new needed");
  assert.equal(why(moves, 1), undefined, "today's Studojo post keeps today");
  assert.equal(why(moves, 9), "missed");
});

test("running it again changes nothing", () => {
  const items = [P(9, "2026-12-15"), P(1, "2026-12-16", "studojo"), P(2, "2026-12-17"), P(4, "2026-12-21", "studojo"), D(7, "2026-12-19")];
  for (const opts of [NIGHT, {}]) {
    const once = planQueue(items, "2026-12-16", DAYS, new Set(), opts);
    const moved = items.map((i) => ({ ...i, due: once.find((m) => key(m) === key(i))?.to ?? i.due }));
    assert.deepEqual(planQueue(moved, "2026-12-16", DAYS, new Set(), opts), []);
  }
});

// ---------------------------------------------------------------- 1. fellows left out of reminders
test("pausedThrough: skip_ids is for good, skip_until is up to its day, anyone else isn't left out", () => {
  assert.equal(pausedThrough(41, [41, 7], {}), FOREVER);
  assert.equal(pausedThrough(41, [], { 41: "2026-12-13" }), "2026-12-13");
  assert.equal(pausedThrough(41, [7], { 7: "2026-12-13" }), null);
  assert.equal(pausedThrough(41, null, { 41: "soon" }), null, "only a real day counts");
  assert.equal(pausedThrough(41, undefined, undefined), null);
});

test("a fellow left out for good: posts still move off past days, as paused, never missed", () => {
  const items = [P(1, "2026-12-08"), P(2, "2026-12-09"), P(3, "2026-12-10")];
  const moves = planQueue(items, "2026-12-09", DAYS, new Set(), { ...NIGHT, pausedThrough: FOREVER });
  assert.deepEqual(after(items, moves), { 1: "2026-12-09", 2: "2026-12-10", 3: "2026-12-11" });
  assert.equal(why(moves, 1), "paused");
  assert.ok(!moves.some((m) => m.why === "missed"));
});

test("a fellow paused until a day: a post whose day passed by then is paused (that day included), after it missed", () => {
  // Monday 14 Dec, the night's run: Friday 11's post wasn't put up.
  const items = [P(1, "2026-12-11"), P(2, "2026-12-14")];
  assert.equal(why(planQueue(items, "2026-12-14", DAYS, new Set(), { ...NIGHT, pausedThrough: "2026-12-11" }), 1), "paused", "the last day of the pause is in it");
  assert.equal(why(planQueue(items, "2026-12-14", DAYS, new Set(), { ...NIGHT, pausedThrough: "2026-12-10" }), 1), "missed", "a day after the pause is a miss");
  assert.equal(why(planQueue(items, "2026-12-14", DAYS, new Set(), NIGHT), 1), "missed");
});

// ---------------------------------------------------------------- 2. a post waiting on the team
test("a post locked while the fellow's own version waits for the team moves off its day as waiting, not missed", () => {
  const items = [{ ...P(1, "2026-12-08"), waiting: true }, P(2, "2026-12-09")];
  const moves = planQueue(items, "2026-12-09", DAYS, new Set(), NIGHT);
  assert.deepEqual(after(items, moves), { 1: "2026-12-09", 2: "2026-12-10" }, "still moved, so it isn't stuck in the past");
  assert.equal(why(moves, 1), "waiting");
  assert.equal(why(planQueue(items, "2026-12-09", DAYS, new Set(), { ...NIGHT, pausedThrough: FOREVER }), 1), "waiting");
  // A draft's day passing is the team's wait too.
  assert.equal(why(planQueue([D(7, "2026-12-08")], "2026-12-09", DAYS, new Set(), NIGHT), 7, "draft"), "waiting");
});

// ---------------------------------------------------------------- 3. today, and drafts
test("after the night's run today's post stays as the 10 am email named it: a missed post goes from tomorrow", () => {
  // Wed 9 Dec at 3 pm: Tuesday's post turns out not to be up (marked not posted again).
  const items = [P(1, "2026-12-08"), P(2, "2026-12-09"), P(3, "2026-12-10"), P(4, "2026-12-11")];
  const moves = planQueue(items, "2026-12-09", DAYS, new Set());
  assert.deepEqual(after(items, moves), { 1: "2026-12-10", 2: "2026-12-09", 3: "2026-12-11", 4: "2026-12-14" });
  assert.ok(!moves.some((m) => m.from === "2026-12-09" || m.to === "2026-12-09"), "nothing onto or off today");
});

test("Studojo first never moves today's post, in the night's run or later", () => {
  // Wednesday 16: today's is personal and Friday's is Studojo; nothing missed.
  const items = [P(2, "2026-12-16"), P(3, "2026-12-17"), P(4, "2026-12-18", "studojo")];
  for (const opts of [NIGHT, {}]) {
    const moves = planQueue(items, "2026-12-16", DAYS, new Set(), opts);
    assert.deepEqual(after(items, moves), { 2: "2026-12-16", 4: "2026-12-17", 3: "2026-12-18" });
  }
});

test("a draft never moves a ready post: it takes only free days", () => {
  // An overdue draft and today's ready post (the old queue put the draft on today and pushed the post).
  const a = [D(7, "2026-12-15"), P(1, "2026-12-16")];
  assert.deepEqual(after(a, planQueue(a, "2026-12-16", DAYS, new Set(), NIGHT)), { 7: "2026-12-17", 1: "2026-12-16" });
  // A missed post may take a draft's day; the draft moves to the next free one, the next ready post stays.
  const b = [P(1, "2026-12-08"), D(7, "2026-12-09"), P(2, "2026-12-10")];
  const moves = planQueue(b, "2026-12-09", DAYS, new Set(), NIGHT);
  assert.deepEqual(moves.map((m) => [m.what, m.id, m.to]), [["post", 1, "2026-12-09"], ["draft", 7, "2026-12-11"]]);
  // A Studojo draft doesn't take a ready personal post's earlier day.
  const c = [P(2, "2026-12-16"), D(7, "2026-12-17", "studojo")];
  assert.deepEqual(planQueue(c, "2026-12-15", DAYS, new Set()), []);
});

// ---------------------------------------------------------------- 4. Wednesday-to-Tuesday weeks
test("weeks run Wednesday to Tuesday", () => {
  assert.equal(weekOf("2026-12-15"), "2026-12-09");
  assert.equal(weekOf("2026-12-16"), "2026-12-16");
  assert.equal(weekOf("2026-12-20"), "2026-12-16");
  assert.equal(weekOf("2026-12-22"), "2026-12-16");
});

test("with nothing missed, next week's Studojo posts aren't pulled into this week", () => {
  // Monday 14: this week ends Mon/Tue personal; the week of Wed 16 starts with its two Studojo posts. The old
  // Monday-to-Sunday grouping moved them to Mon 14 and Tue 15 (and moved today's post).
  const items = [P(1, "2026-12-14"), P(2, "2026-12-15"), P(3, "2026-12-16", "studojo"), P(4, "2026-12-17", "studojo"), P(5, "2026-12-18"), P(6, "2026-12-21"), P(7, "2026-12-22")];
  assert.deepEqual(planQueue(items, "2026-12-14", DAYS, new Set(), NIGHT), []);
  assert.deepEqual(planQueue(items, "2026-12-14", DAYS, new Set()), []);
});

test("a fellow who posts every day on time: two weeks of runs, night and afternoon, move nothing", () => {
  let items = [P(1, "2026-12-16", "studojo"), P(2, "2026-12-17", "studojo"), P(3, "2026-12-18"), P(4, "2026-12-21"), P(5, "2026-12-22"),
    D(6, "2026-12-23", "studojo"), D(7, "2026-12-24", "studojo"), D(8, "2026-12-25"), D(9, "2026-12-28"), D(10, "2026-12-29")];
  const posted = new Set();
  for (let t = Date.parse("2026-12-16T00:00:00Z"); t <= Date.parse("2026-12-29T00:00:00Z"); t += 86_400_000) {
    const today = new Date(t).toISOString().slice(0, 10);
    const taken = new Set([...posted].filter((d) => d >= today));
    for (const opts of [NIGHT, {}]) assert.deepEqual(planQueue(items, today, DAYS, taken, opts), [], today);
    // The day's post goes up (the drafts were approved along the way).
    items = items.filter((i) => i.due !== today).map((i) => ({ ...i, what: "post" }));
    if (DAYS.includes(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(t).getUTCDay()])) posted.add(today);
  }
});

// ---------------------------------------------------------------- 5. dated on a day that isn't a posting day
test("a weekend-dated post takes the nearest free posting day of its week and nothing else moves", () => {
  // Wednesday 16 at 3 pm: Saturday 19's post; Thursday and Friday are free.
  const sat = [P(9, "2026-12-19"), P(1, "2026-12-21"), P(2, "2026-12-22")];
  const moves = planQueue(sat, "2026-12-16", DAYS, new Set());
  assert.deepEqual(moves, [{ id: 9, what: "post", from: "2026-12-19", to: "2026-12-18", why: "off day" }]);
  // Sunday's is nearer Monday than Friday.
  const sun = [P(9, "2026-12-20"), P(2, "2026-12-22")];
  assert.deepEqual(after(sun, planQueue(sun, "2026-12-16", DAYS, new Set())), { 9: "2026-12-21", 2: "2026-12-22" });
  // On a tie (Thursday and Monday the posting days, Saturday 2 days from each), the later day.
  const tie = [P(9, "2026-12-19")];
  assert.deepEqual(after(tie, planQueue(tie, "2026-12-15", ["Mon", "Thu"], new Set())), { 9: "2026-12-21" });
});

test("a weekend-dated post in a full week goes after the last item instead of pushing everything back", () => {
  // Tuesday 15: the week of Wed 16 is full, so is most of the next; the old queue moved every post a day, week after week.
  const items = [P(1, "2026-12-16"), P(2, "2026-12-17"), P(3, "2026-12-18"), P(9, "2026-12-19"), P(4, "2026-12-21"), P(5, "2026-12-22"), P(6, "2026-12-23"), P(7, "2026-12-24")];
  const moves = planQueue(items, "2026-12-15", DAYS, new Set());
  assert.deepEqual(moves, [{ id: 9, what: "post", from: "2026-12-19", to: "2026-12-25", why: "off day" }]);
  // A weekend-dated post doesn't take a draft's day either, when another day is free.
  const withDrafts = [P(9, "2026-12-19"), D(1, "2026-12-17"), D(2, "2026-12-18")];
  assert.deepEqual(planQueue(withDrafts, "2026-12-15", DAYS, new Set()), [{ id: 9, what: "post", from: "2026-12-19", to: "2026-12-21", why: "off day" }]);
});

// ---------------------------------------------------------------- the rules hold for any queue
test("any queue: one item a day, posted days kept, today left alone after the night's run, nothing missed when left out, and a second run changes nothing", () => {
  let seed = 20261212;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n | 0;
  const day = (base, n) => new Date(Date.parse(`${base}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  for (let run = 0; run < 3000; run++) {
    const today = day("2026-12-01", rnd(40));
    const opts = { midnight: rnd(2) === 0, pausedThrough: [null, null, FOREVER, day(today, rnd(10) - 8)][rnd(4)] };
    const taken = new Set(Array.from({ length: rnd(3) }, () => day(today, rnd(15))));
    const items = Array.from({ length: rnd(12) }, (_, i) => ({ id: i + 1, what: rnd(3) ? "post" : "draft", kind: rnd(3) ? "personal" : "studojo", due: day(today, rnd(28) - 7), waiting: rnd(6) === 0 }));
    const moves = planQueue(items, today, DAYS, taken, opts);
    const final = new Map(items.map((i) => [key(i), moves.find((m) => key(m) === key(i))?.to ?? i.due]));
    const where = (i) => final.get(key(i));
    const ctx = JSON.stringify({ today, opts, taken: [...taken], items });
    for (const m of moves) {
      const others = items.filter((i) => key(i) !== key(m)).map(where);
      assert.ok(DAYS.includes(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${m.to}T00:00:00Z`).getUTCDay()]), `moved onto a posting day: ${ctx}`);
      assert.ok(!taken.has(m.to) && !others.includes(m.to), `moved onto a free day: ${ctx}`);
      assert.ok(m.to >= (opts.midnight ? today : day(today, 1)), `never into the past, nor onto today after the night's run: ${ctx}`);
      if (!opts.midnight) assert.ok(m.from !== today, `today's stays after the night's run: ${ctx}`);
      // (Unless today isn't a posting day, or already has a post up or a second post on it: one post a day.)
      const postingToday = DAYS.includes(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${today}T00:00:00Z`).getUTCDay()]);
      const clash = taken.has(today) || items.filter((i) => i.what === "post" && i.due === today).length > 1;
      if (m.what === "post" && m.from === today && postingToday && !clash) assert.ok(items.some((i) => i.what === "post" && i.due < today), `today's post moves only for a missed one: ${ctx}`);
      if (opts.pausedThrough === FOREVER) assert.notEqual(m.why, "missed", `no misses for a fellow left out for good: ${ctx}`);
      const item = items.find((i) => key(i) === key(m));
      if (m.why === "missed") assert.ok(item.what === "post" && !item.waiting && item.due < today, `only a ready post's own passed day is a miss: ${ctx}`);
    }
    for (const i of items) assert.ok(where(i) >= today, `nothing left in the past: ${ctx}`);
    // Ready posts with nothing missed and no weekend-dated ones don't move for drafts.
    const posts = items.filter((i) => i.what === "post");
    if (posts.every((p) => DAYS.includes(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${p.due}T00:00:00Z`).getUTCDay()]))) {
      const alone = planQueue(posts, today, DAYS, taken, opts);
      assert.deepEqual(moves.filter((m) => m.what === "post"), alone, `drafts never move a ready post: ${ctx}`);
    }
    const again = items.map((i) => ({ ...i, due: where(i) }));
    assert.deepEqual(planQueue(again, today, DAYS, taken, opts), [], `a second run changes nothing: ${ctx}`);
  }
});

// ---------------------------------------------------------------- the backlog cap (two weeks of posting days)
/** A post that was missed before and has moved since: first meant for `planned`. */
const M = (id, due, planned, kind = "personal") => ({ ...P(id, due, kind), planned, missedBefore: true });
const isPostingDay = (d) => DAYS.includes(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${d}T00:00:00Z`).getUTCDay()]);

test("the backlog reaches two weeks of posting days past today", () => {
  assert.equal(backlogEnd("2026-12-14", DAYS), "2026-12-28", "Monday 14: 10 posting days on is Monday 28");
  assert.equal(backlogEnd("2026-12-16", DAYS), "2026-12-30");
  assert.equal(backlogEnd("2026-12-19", DAYS), "2027-01-01", "from a Saturday");
  assert.equal(backlogEnd("2026-12-14", ["Tue", "Thu"]), "2026-12-24", "two posting days a week: 4 of them");
});

test("everMissed: a move written down as missed, or an older one with no reason made after its day", () => {
  assert.equal(everMissed([{ from: "2026-12-08", to: "2026-12-09", at: "2026-12-08T19:00:00Z", why: "missed" }]), true);
  assert.equal(everMissed([{ from: "2026-12-08", to: "2026-12-09", at: "2026-12-08T19:00:00Z", why: "pushed" }, { why: "paused" }, { why: "waiting" }, { why: "backlog" }]), false);
  assert.equal(everMissed([{ from: "2026-12-04", to: "2026-12-07", at: "2026-12-05T01:00:00Z" }]), true, "older move, after its day (India time)");
  assert.equal(everMissed([{ from: "2026-12-05", to: "2026-12-07", at: "2026-12-04T10:00:00Z" }]), false, "older move, before its day");
  assert.equal(everMissed(null), false);
});

test("past two weeks, the oldest missed personal post is retired instead of pushing every post back", () => {
  // Monday 14, the night's run: Friday's post (missed before) is missed again; the next two weeks are full.
  const items = [M(1, "2026-12-11", "2026-12-02"), M(2, "2026-12-14", "2026-12-03"), M(3, "2026-12-15", "2026-12-04"),
    P(4, "2026-12-16", "studojo"), P(5, "2026-12-17", "studojo"), P(6, "2026-12-18"), P(7, "2026-12-21"), P(8, "2026-12-22"),
    P(9, "2026-12-23", "studojo"), P(10, "2026-12-24", "studojo"), P(11, "2026-12-25"), P(12, "2026-12-28")];
  const { moves, retire } = planFellow(items, "2026-12-14", DAYS, new Set(), NIGHT);
  assert.deepEqual(retire, [1]);
  assert.deepEqual(moves, [], "the rest keep their days");
  // Without the cap the whole queue would have moved back a day, past Monday 28.
  assert.ok(planQueue(items, "2026-12-14", DAYS, new Set(), NIGHT).some((m) => m.to > "2026-12-28"));
});

test("after retiring, the rest close up with no gaps, and today's post stays after the night's run", () => {
  // Monday 14 at 3 pm, a queue pushed back for weeks: today's post, then Tue 15 to Thu 31, each first meant earlier.
  const items = [M(0, "2026-12-14", "2026-11-30"), M(1, "2026-12-15", "2026-12-01"), M(3, "2026-12-16", "2026-12-03", "studojo"), M(2, "2026-12-17", "2026-12-02"),
    M(4, "2026-12-18", "2026-12-04"), P(5, "2026-12-21"), P(6, "2026-12-22"), P(7, "2026-12-23"), P(8, "2026-12-24"), P(9, "2026-12-25"),
    P(10, "2026-12-28"), P(11, "2026-12-29"), P(12, "2026-12-30"), P(13, "2026-12-31")];
  [[5, "2026-12-09"], [6, "2026-12-10"], [7, "2026-12-11"], [8, "2026-12-14"], [9, "2026-12-15"], [10, "2026-12-16"], [11, "2026-12-17"], [12, "2026-12-18"], [13, "2026-12-21"]]
    .forEach(([id, planned]) => { items.find((i) => i.id === id).planned = planned; });
  const { moves, retire } = planFellow(items, "2026-12-14", DAYS, new Set());
  assert.deepEqual(retire, [1, 2, 4], "oldest first day first; not today's, not the Studojo post, not posts never missed");
  assert.ok(!moves.some((m) => m.from === "2026-12-14" || m.to === "2026-12-14"), "today's stays");
  const rest = items.filter((i) => !retire.includes(i.id) && i.id !== 0);
  const days = rest.map((i) => moves.find((m) => m.id === i.id)?.to ?? i.due).sort();
  assert.deepEqual(days, ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-28"], "no gaps, nothing past Monday 28");
  assert.ok(moves.every((m) => m.why === "backlog" && m.to < m.from), "they only move up");
  // Running it again changes nothing.
  const again = rest.map((i) => { const m = moves.find((x) => x.id === i.id); return m ? { ...i, due: m.to, planned: i.planned ?? i.due } : i; });
  assert.deepEqual(planFellow([items[0], ...again], "2026-12-14", DAYS, new Set()), { moves: [], retire: [] });
});

test("never retired: Studojo posts, posts never missed, a post waiting on the team, a fellow left out, a post put far out on purpose", () => {
  // Monday 14, the night's run: a missed post pushes a full fortnight past Monday 28.
  const full = (first) => [first, ...["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-28"].map((d, n) => P(n + 1, d))];
  const plan = (items, opts = {}) => planFellow(items, "2026-12-14", DAYS, new Set(), { ...NIGHT, ...opts });
  assert.deepEqual(plan(full(M(20, "2026-12-11", "2026-12-02", "studojo"))).retire, [], "a Studojo post");
  assert.deepEqual(plan(full(P(20, "2026-12-11"))).retire, [20], "missed for the first time tonight: missed, so it goes");
  assert.deepEqual(plan(full({ ...M(20, "2026-12-11", "2026-12-02"), waiting: true })).retire, [], "its fellow's own version waits for the team");
  assert.deepEqual(plan(full(M(20, "2026-12-11", "2026-12-02")), { pausedThrough: FOREVER }).retire, [], "left out for good");
  assert.deepEqual(plan(full(M(20, "2026-12-11", "2026-12-02")), { pausedThrough: "2026-12-14" }).retire, [], "paused through today");
  assert.deepEqual(plan(full(M(20, "2026-12-11", "2026-12-02")), { pausedThrough: "2026-12-10" }).retire, [20], "the pause is over");
  const fresh = full({ ...P(20, "2026-12-11", "studojo") });
  assert.deepEqual(plan(fresh).retire, [], "only fresh posts pushed: nothing to retire");
  assert.ok(plan(fresh).moves.some((m) => m.to > "2026-12-28"), "so the queue runs on");
  // The team put a post on Wednesday 30 itself: it isn't backlog.
  assert.deepEqual(planFellow([M(1, "2026-12-14", "2026-12-02"), P(2, "2026-12-30")], "2026-12-14", DAYS, new Set(), NIGHT), { moves: [], retire: [] });
});

test("any queue: the cap retires only old missed personal posts, then fits or has none left, and a second run changes nothing", () => {
  let seed = 4242;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n | 0;
  const day = (base, n) => new Date(Date.parse(`${base}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  let retiredSome = 0;
  for (let run = 0; run < 1500; run++) {
    const today = day("2026-12-01", rnd(40));
    const opts = { midnight: rnd(2) === 0, pausedThrough: [null, null, null, FOREVER, day(today, rnd(6) - 4)][rnd(5)] };
    const taken = new Set(Array.from({ length: rnd(2) }, () => day(today, rnd(12))));
    const items = Array.from({ length: 6 + rnd(14) }, (_, i) => {
      const due = day(today, rnd(24) - 4);
      const moved = rnd(2) === 0;
      return { id: i + 1, what: rnd(5) ? "post" : "draft", kind: rnd(3) ? "personal" : "studojo", due, waiting: rnd(8) === 0,
        ...(moved ? { planned: day(due, -(1 + rnd(12))), missedBefore: rnd(3) > 0 } : {}) };
    });
    const { moves, retire } = planFellow(items, today, DAYS, taken, opts);
    const ctx = JSON.stringify({ today, opts, taken: [...taken], items });
    const start = opts.midnight ? today : day(today, 1);
    const missedNow = new Set(planQueue(items, today, DAYS, taken, opts).filter((m) => m.what === "post" && m.why === "missed").map((m) => m.id));
    if (retire.length) retiredSome++;
    for (const id of retire) {
      const p = items.find((i) => i.id === id && i.what === "post");
      assert.ok(p && p.kind === "personal" && !p.waiting && (p.missedBefore || missedNow.has(id)), `only missed personal posts: ${ctx}`);
      assert.ok(!(p.due >= today && p.due < start), `not today's after the night's run: ${ctx}`);
      assert.ok(!(opts.pausedThrough && opts.pausedThrough >= today), `not while the fellow is left out: ${ctx}`);
      assert.ok(!moves.some((m) => m.what === "post" && m.id === id), `a retired post doesn't move: ${ctx}`);
    }
    const rest = items.filter((i) => !(i.what === "post" && retire.includes(i.id)));
    const at = (i) => moves.find((m) => m.id === i.id && m.what === i.what)?.to ?? i.due;
    const finals = rest.map(at);
    for (const m of moves) {
      assert.ok(isPostingDay(m.to) && !taken.has(m.to) && finals.filter((d) => d === m.to).length === 1, `onto a free posting day: ${ctx}`);
      assert.ok(m.to >= start, `never into the past or onto today after the night's run: ${ctx}`);
      if (opts.pausedThrough === FOREVER) assert.notEqual(m.why, "missed", ctx);
    }
    if (retire.length) {
      const end = backlogEnd(today, DAYS);
      const over = rest.some((i) => i.what === "post" && at(i) > end && at(i) > (i.planned ?? i.due));
      const left = rest.some((i) => i.what === "post" && i.kind === "personal" && !i.waiting && (i.missedBefore || missedNow.has(i.id)) && !(i.due >= today && i.due < start));
      assert.ok(!over || !left, `it fits, or no missed personal post is left to retire: ${ctx}`);
    }
    const again = rest.map((i) => {
      const m = moves.find((x) => x.id === i.id && x.what === i.what);
      return m ? { ...i, due: m.to, planned: i.planned ?? i.due, missedBefore: i.missedBefore || m.why === "missed" } : i;
    });
    assert.deepEqual(planFellow(again, today, DAYS, taken, opts), { moves: [], retire: [] }, `a second run changes nothing: ${ctx}`);
  }
  assert.ok(retiredSome > 100, `the cap was exercised (${retiredSome} runs retired posts)`);
});

// ---------------------------------------------------------------- wiring
test("wiring: posts move from midnight 9 Dec, the first day each post was meant for is kept, and each move is written down", () => {
  const src = readFileSync(new URL("../app/lib/fellowship-rollover.server.ts", import.meta.url), "utf8");
  assert.match(src, /export const QUEUE_FROM = "2026-12-09T00:00:00\+05:30";/);
  assert.match(src, /const MOVE_POSTS = true;/);
  assert.match(src, /SET planned_due = COALESCE\(planned_due, due_date\), due_date = \$\{m\.to\}::date/);
  assert.match(src, /const move = \{ from: m\.from, to: m\.to, at: now\.toISOString\(\), why: m\.why \};/);
  assert.match(src, /c\.status = 'active'/, "paused and removed fellows are left alone");
  assert.match(src, /status = 'posted' AND due_date >= \$\{today\}::date/, "a day with a posted post is taken");
});

test("wiring (12 Dec audit): left-out fellows, locked posts, the night's run, and drafts' first day reach the queue", () => {
  const src = readFileSync(new URL("../app/lib/fellowship-rollover.server.ts", import.meta.url), "utf8");
  assert.match(src, /to_jsonb\(s\) -> 'skip_ids' AS ids, to_jsonb\(s\) -> 'skip_until' AS until FROM fellowship_reminder_settings s WHERE id = 1/);
  assert.match(src, /pausedThrough: pausedThrough\(id, skip\?\.ids, skip\?\.until\)/);
  assert.match(src, /rewrite_body IS NOT NULL AS waiting/);
  assert.match(src, /waiting: r\.waiting === true/);
  assert.match(src, /const midnight = istMinutes\(now\) < AT\.fellowEmail;/);
  assert.match(src, /planFellow\(items, today, postingDays, taken, \{ midnight, pausedThrough: /);
  assert.match(src, /UPDATE ugc_creator_drafts SET planned_due = COALESCE\(planned_due, due_date\), due_date = \$\{m\.to\}::date/);
  // The backlog cap: retired posts leave the queue (status 'retired', review.retired), review.moved is kept.
  assert.match(src, /\(\{ moves, retire \} = planFellow\(items, today, postingDays, taken, \{ midnight, /);
  assert.match(src, /to_char\(planned_due, 'YYYY-MM-DD'\) AS planned, review->'moved' AS moved/);
  assert.match(src, /missedBefore: everMissed\(r\.moved\)/);
  assert.match(src, /SET status = 'retired', updated_at = NOW\(\),\s+review = jsonb_set\(COALESCE\(review, '\{\}'::jsonb\), '\{retired\}', \$\{JSON\.stringify\(\{ at: now\.toISOString\(\), why: "backlog" \}\)\}::jsonb\)\s+WHERE id = \$\{postId\} AND status = 'ready'/);
  const ddl = readFileSync(new URL("../app/lib/ugc-creators.server.ts", import.meta.url), "utf8");
  assert.match(ddl, /ALTER TABLE ugc_creator_drafts ADD COLUMN IF NOT EXISTS planned_due DATE/);
});

test("keepBacklog: a fellow the founder exempts keeps every post, oldest first, even past two weeks", () => {
  const today = "2026-12-14";
  const items = [];
  for (let i = 0; i < 16; i++) {
    const planned = new Date(Date.parse("2026-11-16T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
    items.push({ id: 900 + i, what: "post", kind: "personal", due: planned, planned, missedBefore: true });
  }
  const capped = planFellow(items, today, ["Mon", "Tue", "Wed", "Thu", "Fri"], new Set(), { midnight: true });
  assert.ok(capped.retire.length > 0, "without the exception, the old missed posts beyond two weeks are retired");
  const kept = planFellow(items, today, ["Mon", "Tue", "Wed", "Thu", "Fri"], new Set(), { midnight: true, keepBacklog: true });
  assert.deepEqual(kept.retire, [], "with keepBacklog nothing is retired");
});
