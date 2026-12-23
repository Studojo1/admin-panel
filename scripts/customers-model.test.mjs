// node --test scripts/customers-model.test.mjs
// CUSTOMERS (13 Nov 2026): the /customers page's rules (app/lib/customers/model.ts): the rank, thanks and complaints
// in a customer's own messages, the tags, the views, the search and order, and pasted links. Every person here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_SIGNALS, activeDays, activeThisWeek, cleanLink, filterCustomers, inView, istDay, lastActiveText, lastAt, matchesText, scoreOf, tagsOf,
  toneCounts, toneOf, waLink,
} from "../app/lib/customers/model.ts";

const NOW = Date.parse("2026-11-13T12:00:00Z");
const DAY = 86_400_000;
let n = 0;
const cust = (over = {}, s = {}) => {
  const sig = { ...NO_SIGNALS, lastSeen: NOW - DAY, lastDay: istDay(NOW - DAY), ...s };
  return {
    id: `u${++n}`, name: "Test Person", email: "test@example.com", phone: "+919900000000", whatsapp: true, signedUp: NOW - 10 * DAY,
    internal: null, headline: null, roles: [], cities: [], remote: false, star: false, note: "", picks: 0, picksOpen: 0, hired: false,
    ...over, s: sig, score: scoreOf(sig),
  };
};

test("a hiring manager saying yes outranks paying, which outranks plain use", () => {
  const yes = scoreOf({ ...NO_SIGNALS, posReplies: 1, replies: 1 });
  const paid = scoreOf({ ...NO_SIGNALS, paid: "pack", sent: 20 });
  const busy = scoreOf({ ...NO_SIGNALS, sent: 40, days21: 3 });
  assert.ok(yes > paid && paid > busy, `${yes} > ${paid} > ${busy}`);
});

test("complaints and a refund ask pull the rank down", () => {
  const base = { ...NO_SIGNALS, paid: "autopay", days21: 3 };
  assert.ok(scoreOf({ ...base, gripes: 1 }) < scoreOf(base));
  assert.ok(scoreOf({ ...base, refund: true }) < scoreOf({ ...base, gripes: 1 }));
});

test("thanks and complaints in short messages; a complaint wins; pasted drafts and the app's wrapper are not read", () => {
  assert.equal(toneOf("Thank you"), "praise");
  assert.equal(toneOf("this is amazing, love it"), "praise");
  assert.equal(toneOf("Not working. Thanks"), "gripe");
  assert.equal(toneOf("I am not satisified with this all - please process with refund"), "gripe");
  assert.equal(toneOf("Can you find more roles in Pune?"), null);
  assert.equal(toneOf("Subject: Analyst at Acme\nHi Sam, thank you for your time"), null);
  assert.equal(toneOf("(About my email to Sam at Acme ...) thanks"), null);
  assert.equal(toneOf(`Hi Sam, ${"I built a dashboard. ".repeat(20)} Thank you`), null);
  assert.equal(toneOf("great"), "praise");
  assert.equal(toneOf("ingratiate"), null, "a word inside another word does not count");
});

test("a WhatsApp message mirrored into chat on the same day counts once; a refund ask is caught", () => {
  const t = NOW;
  const c = toneCounts([
    { text: "Thanks", at: t }, { text: "thanks ", at: t + 1000 },
    { text: "Thanks", at: t + 2 * DAY },
    { text: "please refund me", at: t },
  ]);
  assert.deepEqual(c, { praise: 2, gripes: 1, refund: true });
});

test("tags", () => {
  const s = { ...NO_SIGNALS, posReplies: 1, replies: 2, paid: "pack", praise: 1, lastDay: istDay(NOW - DAY) };
  assert.deepEqual(tagsOf(s, NOW - 10 * DAY, NOW), ["yes", "paid", "thanked", "active"]);
  assert.deepEqual(tagsOf({ ...NO_SIGNALS, replies: 1, gripes: 1, praise: 2, lastDay: istDay(NOW - 9 * DAY) }, NOW - DAY, NOW), ["replied", "unhappy", "new", "quiet"]);
  assert.deepEqual(tagsOf({ ...NO_SIGNALS, refund: true, gripes: 1 }, NOW - 10 * DAY, NOW), ["refund", "quiet"]);
});

test("views", () => {
  assert.ok(inView(cust({ star: true }), "starred", NOW));
  assert.ok(!inView(cust(), "starred", NOW));
  assert.ok(inView(cust({}, { posReplies: 1 }), "yes", NOW));
  assert.ok(inView(cust({}, { paid: "order" }), "paid", NOW));
  assert.ok(!inView(cust({}, { lastSeen: NOW - 8 * DAY, lastDay: istDay(NOW - 8 * DAY) }), "active", NOW));
  assert.ok(inView(cust({ picks: 2 }), "picks", NOW));
  assert.ok(inView(cust({}, { refund: true }), "unhappy", NOW));
});

test("search: every word, across name, email, phone, headline, roles, cities and the note", () => {
  const c = cust({ name: "Asha Rao", roles: ["Data Analyst"], cities: ["Bengaluru"], note: "strong SQL" });
  assert.ok(matchesText(c, "data bengaluru"));
  assert.ok(matchesText(c, "ASHA sql"));
  assert.ok(matchesText(c, "9900000000"));
  assert.ok(!matchesText(c, "data pune"));
  assert.ok(matchesText(c, "  "));
});

test("order: starred first, then the rank; or last active; or newest", () => {
  const a = cust({ name: "A" }, { posReplies: 1 });
  const b = cust({ name: "B", star: true });
  const c2 = cust({ name: "C", signedUp: NOW - DAY }, { lastSeen: NOW - 60_000, lastDay: istDay(NOW) });
  const all = [a, b, c2];
  assert.deepEqual(filterCustomers(all, { view: "all", q: "", sort: "rank" }, NOW).map((x) => x.name), ["B", "A", "C"]);
  assert.deepEqual(filterCustomers(all, { view: "all", q: "", sort: "recent" }, NOW).map((x) => x.name)[0], "C");
  assert.deepEqual(filterCustomers(all, { view: "all", q: "", sort: "new" }, NOW).map((x) => x.name)[0], "C");
  assert.deepEqual(filterCustomers(all, { view: "yes", q: "", sort: "rank" }, NOW).map((x) => x.name), ["A"]);
});

test("pasted links: web addresses only", () => {
  assert.equal(cleanLink("acme.com/jobs/1"), "https://acme.com/jobs/1");
  assert.equal(cleanLink("https://www.linkedin.com/jobs/view/1"), "https://www.linkedin.com/jobs/view/1");
  assert.equal(cleanLink("javascript:alert(1)"), "");
  assert.equal(cleanLink("not a link"), "");
  assert.equal(cleanLink(""), "");
  assert.equal(waLink("+91 99000 00000"), "https://wa.me/919900000000");
  assert.equal(waLink("123"), null);
});

// ADMIN-AUDIT (14 Nov 2026): "Active this week" is the Stu Overview's WAU window over student-made activity days (the
// days come from app/lib/stu/model.ts activity()), not the newest journey row or profile update.
test("active days: the last one, and how many of the last 21 IST days (today included)", () => {
  assert.deepEqual(activeDays([], "2026-11-14"), { lastDay: null, days21: 0 });
  assert.deepEqual(activeDays(["2026-11-14", "2026-11-10", "2026-11-10", "2026-10-25", "2026-10-24"], "2026-11-14"), { lastDay: "2026-11-14", days21: 3 });
});

test("active this week: any of the last 7 IST days, today included; a profile update or no activity is not", () => {
  const now = Date.parse("2026-11-14T06:00:00Z"); // 11:30 IST
  assert.ok(activeThisWeek({ lastDay: "2026-11-14" }, now));
  assert.ok(activeThisWeek({ lastDay: "2026-11-08" }, now), "6 days back is in the week");
  assert.ok(!activeThisWeek({ lastDay: "2026-11-07" }, now), "7 days back is not");
  assert.ok(!activeThisWeek({ lastDay: null }, now));
  // Just after midnight IST the week has moved on, though it is still 13 Nov in UTC.
  assert.ok(!activeThisWeek({ lastDay: "2026-11-07" }, Date.parse("2026-11-13T18:40:00Z")));
});

test("last active: the exact time when it is on the last active day, else by IST day", () => {
  const now = Date.parse("2026-11-14T06:00:00Z"); // 11:30 IST
  const at = Date.parse("2026-11-14T03:30:00Z"); // 09:00 IST
  assert.equal(lastActiveText({ lastDay: "2026-11-14", lastSeen: at }, now), "3 h ago");
  assert.equal(lastActiveText({ lastDay: "2026-11-14", lastSeen: at - 3 * DAY }, now), "today");
  assert.equal(lastActiveText({ lastDay: "2026-11-13", lastSeen: null }, now), "yesterday");
  assert.equal(lastActiveText({ lastDay: "2026-11-10", lastSeen: null }, now), "4 days ago");
  assert.equal(lastActiveText({ lastDay: null, lastSeen: null }, now), "never");
  assert.ok(lastAt({ lastDay: "2026-11-14", lastSeen: null }) > lastAt({ lastDay: "2026-11-13", lastSeen: Date.parse("2026-11-13T17:00:00Z") }));
  assert.equal(lastAt({ lastDay: "2026-11-14", lastSeen: at }), at);
});

test("the paid view and tag follow the paid signal only (set from the Stu rule on the server)", () => {
  assert.ok(!inView(cust({}, { paid: null }), "paid", NOW));
  assert.ok(inView(cust({}, { paid: "paid" }), "paid", NOW));
  assert.ok(!tagsOf({ ...NO_SIGNALS }, NOW - 10 * DAY, NOW).includes("paid"));
});

test("the server's activity source is the Stu one: auto-added outreach and an open desk's job feed are not activity", async () => {
  const { activity } = await import("../app/lib/stu/model.ts");
  const person = (id) => ({ id, email: `${id}@example.com`, name: id, internal: null, created: 0, joined: 0, existing: false, ch: "direct", touch: null, t: {}, j: {}, via: null, testPaid: null });
  const d = {
    users: [person("a"), person("b"), person("c"), person("d")],
    act: [["f:outreach", 0, "2026-11-13", 1, 0], ["active_day:web", 1, "2026-11-12", 1, 0], ["job_view", 2, "2026-11-13", 3, 0], ["chat_wa", 3, "2026-11-01", 2, 0]],
    calls: [], visitors: [], fails: [], journeySteps: [], envs: [], testUsers: [], missing: [], truthOn: {},
  };
  const days = activity(d).days;
  const now = Date.parse("2026-11-14T06:00:00Z");
  const active = d.users.map((_, i) => activeThisWeek(activeDays([...(days.get(i)?.keys() ?? [])], istDay(now)), now));
  assert.deepEqual(active, [false, true, false, false]);
});

// SENDING (22 Dec 2026): one customer's sending at a glance. Every person and company here is made up.
test("sendingView: today by IST, days newest first, totals, failed", async () => {
  const { sendingView } = await import("../app/lib/customers/model.ts");
  const now = Date.parse("2026-12-22T09:00:00Z"); // 14:30 IST, 22 Dec
  const v = sendingView({
    campaign: { status: "running", pause_reason: null, autopick: false },
    inbox: { email: "a@example.com", failed_at: null, read_ok: true, checked: "1766390000000", first_per_day: "10" },
    credits: "237", failed: "1",
    days: [{ day: "2026-12-21", first: "6", follow: "1" }, { day: "2026-12-22", first: 9, follow: 0 }, { day: "2026-12-18", first: 1, follow: 0 }],
    next: [],
  }, now);
  assert.deepEqual(v.days.map((d) => d.day), ["2026-12-22", "2026-12-21", "2026-12-18"]);
  assert.deepEqual(v.today, { first: 9, follow: 0 });
  assert.equal(v.sentAll, 17);
  assert.equal(v.failed, 1);
  assert.equal(v.credits, 237);
  assert.deepEqual(v.campaign, { status: "running", pauseReason: null, autoAdd: false });
  assert.equal(v.inbox?.ok, true);
  assert.equal(v.inbox?.problem, null);
  assert.equal(v.inbox?.perDay, 10);
});

test("sendingView: a failing inbox says why; no rows sent today is zero", async () => {
  const { sendingView } = await import("../app/lib/customers/model.ts");
  const now = Date.parse("2026-12-22T20:00:00Z"); // 01:30 IST, 23 Dec
  const v = sendingView({ inbox: { email: "b@example.com", failed_at: "2026-12-20", read_ok: true, last_error: "", read_error: " 535 auth failed " }, days: [{ day: "2026-12-22", first: 3, follow: 1 }], next: [] }, now);
  assert.equal(v.inbox?.ok, false);
  assert.equal(v.inbox?.problem, "535 auth failed");
  assert.deepEqual(v.today, { first: 0, follow: 0 });
  assert.equal(v.campaign, null);
  assert.equal(v.credits, null);
  const r = sendingView({ inbox: { email: "c@example.com", read_ok: false }, days: [], next: [] }, now);
  assert.equal(r.inbox?.problem, "The inbox failed");
});

test("sendingView: next emails by time, closed jobs and queued rows flagged, empty address trimmed, 40 at most", async () => {
  const { sendingView } = await import("../app/lib/customers/model.ts");
  const t0 = Date.parse("2026-12-22T10:00:00Z");
  const v = sendingView({
    days: [],
    next: [
      { at: t0 + 3_600_000, step: 0, company: "Beta Labs", to_whom: "Sam <sam@beta.example>", active: true, started: true },
      { at: t0, step: 1, company: " Acme ", to_whom: "Ria <ria@acme.example>", active: false, started: true },
      { at: t0 + 86_400_000, step: "0", company: "Gamma", to_whom: "<>", active: null, started: false },
      { at: 0, step: 0, company: "No time", to_whom: "", active: true, started: true },
    ],
  }, t0);
  assert.deepEqual(v.next.map((x) => x.company), ["Acme", "Beta Labs", "Gamma"]);
  assert.equal(v.next[0].jobClosed, true);
  assert.equal(v.next[0].step, 1);
  assert.equal(v.next[1].jobClosed, false);
  assert.equal(v.next[2].started, false);
  assert.equal(v.next[2].jobClosed, false);
  assert.equal(v.next[2].to, "");
  const many = sendingView({ days: [], next: Array.from({ length: 60 }, (_, i) => ({ at: t0 + i, step: 0, company: `C${i}`, to_whom: "", active: true, started: true })) }, t0);
  assert.equal(many.next.length, 40);
});
