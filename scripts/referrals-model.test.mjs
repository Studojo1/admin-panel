// node --test scripts/referrals-model.test.mjs
// REFERRALS (17 Dec 2026, the owner: "have a portal called referrals, where I can see how referrals are performing"):
// the /referrals rules (app/lib/referrals/model.ts): what each funnel step counts, IST days, a link opened by its own
// owner, team accounts left out unless asked, what was given, the day and place tables, the inviter list.
// Every person, code and browser here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REWARDS, PLACE_LABELS, REASON_LABELS, STATUS_LABELS, STEPS, buildReferrals, channelLabel, giftText, istDay, notNew, pct, placeLabel, statusText,
} from "../app/lib/referrals/model.ts";

const at = (day, hhmm = "10:00") => Date.parse(`${day}T${hhmm}:00+05:30`);
const person = (id, over = {}) => ({ id, name: `Person ${id}`, email: `${id}@example.test`, internal: false, ...over });
const code = (user, c, day = "2026-12-12", paused = false) => ({ user, code: c, day, paused });
const ev = (step, day, over = {}) => ({ step, day, u: null, v: null, place: "", channel: "", code: "", n: 1, ...over });
const seen = (u, day, place = "chip") => ev("referral_seen", day, { u, place });
const shared = (u, day, channel = "copy", place = "invite", n = 1) => ev("referral_shared", day, { u, place, channel, n });
const opened = (v, day, c, over = {}) => ev("referral_link_opened", day, { v, code: c, place: "invite", channel: "wa", ...over });
const ref = (id, inviter, friend, over = {}) => ({
  id, inviter, friend, code: "", status: "signed_up", reason: null, via: "link", signedUpAt: at("2026-12-14"), countedAt: null, rewardedAt: null,
  inviterDays: 0, inviterCredits: 0, friendDays: 0, friendCredits: 0, ...over,
});
const rewardedRef = (id, inviter, friend, day, over = {}) => ref(id, inviter, friend, {
  status: "rewarded", signedUpAt: at(day, "09:00"), countedAt: at(day, "09:30"), rewardedAt: at(day, "09:30"), inviterDays: 3, inviterCredits: 10, friendDays: 3, ...over,
});
const input = (over = {}) => ({
  start: "2026-12-12", end: "2026-12-17", internal: false, events: [], referrals: [], codes: [], people: {}, browserUsers: {},
  rewards: { ...DEFAULT_REWARDS, isDefault: true }, ...over,
});
const people = (...ps) => Object.fromEntries(ps.map((p) => [p.id, p]));
const step = (r, key) => r.funnel.find((x) => x.key === key);

test("the words: every status and reason career-agent writes has plain words, and no em or en dash anywhere", () => {
  assert.deepEqual(Object.keys(STATUS_LABELS).sort(), ["held", "rejected", "rewarded", "signed_up"]);
  for (const r of ["over_day", "same_device", "review_all", "old_account", "own_account", "same_phone", "phone_reused", "abroad", "staff", "taken_back"]) assert.ok(REASON_LABELS[r], r);
  for (const p of ["chip", "menu", "invite", "matches", "upgrade", "gate", "review", "popup", "stu", "wa", "code"]) assert.ok(PLACE_LABELS[p], p);
  assert.equal(statusText("held", "over_day"), "Finished the call, waiting for approval (over the daily limit on one link)");
  assert.equal(statusText("rejected", "staff"), "Not counted (staff said no)");
  assert.equal(statusText("rewarded", null), "Rewarded");
  assert.equal(statusText("signed_up", null), "Signed up, call not finished");
  assert.equal(placeLabel(""), "Not known");
  assert.equal(placeLabel("new_place"), "new_place");
  assert.equal(channelLabel("wa"), "WhatsApp");
  assert.equal(giftText(3, 10), "3 Jobs plan days and 10 email credits");
  assert.equal(giftText(1, 0), "1 Jobs plan day");
  assert.equal(giftText(0, 1), "1 email credit");
  assert.equal(giftText(0, 0), "nothing");
  const all = [...Object.values(STATUS_LABELS), ...Object.values(REASON_LABELS), ...Object.values(PLACE_LABELS), giftText(3, 10)].join("\n");
  assert.ok(!/[–—]/.test(all));
  assert.deepEqual([...STEPS], ["referral_seen", "referral_shared", "referral_link_opened"]);
  assert.deepEqual({ ...DEFAULT_REWARDS }, { inviterDays: 3, inviterCredits: 10, friendDays: 3, friendCredits: 0 }, "career-agent's DEFAULT_SETTINGS");
});

test("helpers: IST days and %", () => {
  assert.equal(istDay(at("2026-12-16", "00:10")), "2026-12-16");
  assert.equal(istDay(at("2026-12-15", "23:59")), "2026-12-15");
  assert.equal(pct(1, 3), 33.3);
  assert.equal(pct(0, 0), null);
  assert.equal(notNew({ status: "rejected", reason: "old_account" }), true);
  assert.equal(notNew({ status: "rejected", reason: "staff" }), false);
  assert.equal(notNew({ status: "signed_up", reason: null }), false);
});

test("an empty range: zeros, no rows, nothing thrown", () => {
  const r = buildReferrals(input());
  assert.deepEqual(r.funnel.map((x) => x.n), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(r.days, []);
  assert.deepEqual(r.places, []);
  assert.deepEqual(r.inviters, []);
  assert.deepEqual(r.links, { total: 0, inRange: 0, paused: 0 });
  assert.equal(r.heldNow, 0);
});

test("the funnel: people who saw, people who shared and their shares, friends' browsers, friends signed up, finished, rewarded", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("b"), person("c"), person("f1"), person("f2"), person("f3")),
    codes: [code("a", "anna2k"), code("b", "ben7mq"), code("c", "cara9x", "2026-12-10", true)],
    events: [
      seen("a", "2026-12-12"), seen("a", "2026-12-12", "matches"), seen("a", "2026-12-13"), seen("b", "2026-12-13"), seen("c", "2026-12-13", "gate"),
      shared("a", "2026-12-13", "copy", "invite", 2), shared("a", "2026-12-14", "wa"), shared("b", "2026-12-14", "wa", "gate"),
      opened("v1", "2026-12-14", "anna2k"), opened("v1", "2026-12-15", "anna2k"), opened("v2", "2026-12-14", "anna2k"), opened("v3", "2026-12-15", "ben7mq", { place: "gate" }),
    ],
    referrals: [
      ref(1, "a", "f1", { signedUpAt: at("2026-12-14") }),
      rewardedRef(2, "a", "f2", "2026-12-15"),
      ref(3, "b", "f3", { status: "held", reason: "over_day", signedUpAt: at("2026-12-15"), countedAt: at("2026-12-16") }),
    ],
  }));
  assert.deepEqual(r.funnel.map((x) => [x.key, x.n]), [["seen", 3], ["shared", 2], ["opened", 3], ["signed_up", 3], ["counted", 2], ["rewarded", 1]]);
  assert.equal(step(r, "shared").pct, 66.7, "2 of the 3 who saw an invite");
  assert.equal(step(r, "opened").pct, null, "browsers are not people: no % of sharers");
  assert.equal(step(r, "signed_up").pct, 100);
  assert.equal(step(r, "counted").pct, 66.7);
  assert.equal(step(r, "rewarded").pct, 50);
  assert.match(step(r, "shared").note, /^4 shares: 2 copied the link, 2 opened WhatsApp$/);
  assert.match(step(r, "opened").note, /^2 links opened$/);
  assert.match(step(r, "signed_up").note, /^on 2 people's links$/);
  assert.match(step(r, "counted").note, /^1 rewarded, 1 waiting for approval, 0 not counted$/);
  assert.deepEqual(r.shares, { total: 4, byChannel: [{ key: "copy", label: "Copied the link", n: 2 }, { key: "wa", label: "WhatsApp", n: 2 }] });
  assert.deepEqual(r.opens, { friends: 3, links: 2, own: 0 });
  assert.deepEqual(r.signedUp, { n: 3, inviters: 2, waitingCall: 1, held: 1, rewarded: 1, rejected: 0, notNew: 0 });
  assert.deepEqual(r.links, { total: 3, inRange: 2, paused: 1 }, "a link made before the range still exists; it was not made in it");
  assert.equal(r.heldNow, 1);
  assert.deepEqual(r.given, { rewarded: 1, inviters: 1, friends: 1, inviterDays: 3, inviterCredits: 10, friendDays: 3, friendCredits: 0 });
});

test("a link opened by its owner is not a friend: signed in, or in a browser their account used", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("b")),
    codes: [code("a", "anna2k"), code("b", "ben7mq")],
    browserUsers: { vOwn2: ["a"], vFriend: ["b"] },
    events: [
      opened("vOwn1", "2026-12-14", "anna2k", { u: "a" }), // signed in as the owner
      opened("vOwn2", "2026-12-14", "anna2k"), // signed out, in a browser the owner's account used
      opened("vFriend", "2026-12-14", "anna2k"), // someone else's account: a friend
      opened("vAnon", "2026-12-15", "anna2k"),
    ],
  }));
  assert.deepEqual(r.opens, { friends: 2, links: 1, own: 2 });
  assert.equal(step(r, "opened").n, 2);
  assert.match(step(r, "opened").note, /2 more opened their own link, not counted$/);
  assert.equal(r.inviters.find((x) => x.userId === "a").opened, 2);
});

test("team and test accounts are left out unless asked: their events, their links, their referrals, their browsers", () => {
  const base = {
    people: people(person("a"), person("t", { internal: true }), person("f1"), person("f2"), person("tf", { internal: true })),
    codes: [code("a", "anna2k"), code("t", "team5z")],
    browserUsers: { vTeam: ["t"] },
    events: [
      seen("a", "2026-12-13"), seen("t", "2026-12-13"), shared("t", "2026-12-13"), shared("a", "2026-12-13"),
      opened("vTeam", "2026-12-14", "anna2k"), // a team browser opening a real person's link
      opened("vX", "2026-12-14", "team5z"), // anyone opening a team link
      opened("vY", "2026-12-14", "anna2k"),
    ],
    referrals: [rewardedRef(1, "a", "f1", "2026-12-15"), rewardedRef(2, "t", "f2", "2026-12-15"), rewardedRef(3, "a", "tf", "2026-12-16")],
  };
  const out = buildReferrals(input(base));
  assert.deepEqual(out.funnel.map((x) => x.n), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(out.links, { total: 1, inRange: 1, paused: 0 });
  assert.equal(out.given.inviterCredits, 10);
  assert.deepEqual(out.internalOut, { people: 1, referrals: 2 });
  assert.deepEqual(out.inviters.map((x) => x.userId), ["a"]);
  const all = buildReferrals(input({ ...base, internal: true }));
  assert.deepEqual(all.funnel.map((x) => x.n), [2, 2, 3, 3, 3, 3]);
  assert.deepEqual(all.links, { total: 2, inRange: 2, paused: 0 });
  assert.equal(all.given.inviterCredits, 30);
  assert.deepEqual(all.internalOut, { people: 0, referrals: 0 });
  assert.equal(all.inviters.find((x) => x.userId === "t").internal, true);
});

test("friends signed up leaves out a friend who had an account already or the inviter's own account", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("f1"), person("f2"), person("f3"), person("f4")),
    codes: [code("a", "anna2k")],
    referrals: [
      ref(1, "a", "f1"),
      ref(2, "a", "f2", { status: "rejected", reason: "old_account" }),
      ref(3, "a", "f3", { status: "rejected", reason: "own_account" }),
      ref(4, "a", "f4", { status: "rejected", reason: "same_device", countedAt: at("2026-12-15") }),
    ],
  }));
  assert.equal(step(r, "signed_up").n, 2, "the new friend and the one rejected later for the same browser");
  assert.equal(r.signedUp.notNew, 2);
  assert.equal(r.signedUp.rejected, 1);
  assert.equal(step(r, "counted").n, 1);
  assert.match(step(r, "counted").note, /^0 rewarded, 0 waiting for approval, 1 not counted$/);
  assert.equal(r.allTime.signedUp, 2);
});

test("each step counts what happened in the range: IST days, both ends in", () => {
  const r = buildReferrals(input({
    start: "2026-12-16", end: "2026-12-16",
    people: people(person("a"), person("f1"), person("f2"), person("f3")),
    codes: [code("a", "anna2k", "2026-12-12")],
    events: [seen("a", "2026-12-15"), seen("a", "2026-12-16"), shared("a", "2026-12-17")],
    referrals: [
      // signed up the day before, finished and rewarded at 00:05 IST on the 16th
      rewardedRef(1, "a", "f1", "2026-12-15", { countedAt: at("2026-12-16", "00:05"), rewardedAt: at("2026-12-16", "00:05") }),
      // signed up at 23:55 IST on the 16th, nothing more
      ref(2, "a", "f2", { signedUpAt: at("2026-12-16", "23:55") }),
      // rewarded at 00:05 IST on the 17th: the next day
      rewardedRef(3, "a", "f3", "2026-12-16", { signedUpAt: at("2026-12-16", "12:00"), countedAt: at("2026-12-17", "00:05"), rewardedAt: at("2026-12-17", "00:05") }),
    ],
  }));
  assert.deepEqual(r.funnel.map((x) => [x.key, x.n]), [["seen", 1], ["shared", 0], ["opened", 0], ["signed_up", 2], ["counted", 1], ["rewarded", 1]]);
  assert.equal(r.links.inRange, 0);
  assert.equal(r.links.total, 1);
  assert.deepEqual(r.given, { rewarded: 1, inviters: 1, friends: 1, inviterDays: 3, inviterCredits: 10, friendDays: 3, friendCredits: 0 });
  assert.deepEqual(r.allTime, { signedUp: 3, inviters: 1, counted: 2, rewarded: 2, inviterCredits: 20, friendCredits: 0, inviterDays: 6, friendDays: 6 });
  // The inviter's friends: everyone who moved in the range, newest sign-up first; the gift only for the one rewarded in it.
  const a = r.inviters[0];
  assert.deepEqual(a.friends.map((f) => f.id), [2, 3, 1]);
  assert.deepEqual([a.rewarded, a.credits, a.planDays], [1, 10, 3]);
});

test("what was given: the rows' own amounts, a taken-back reward gives nothing, friend credits count", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("b"), person("f1"), person("f2"), person("f3")),
    codes: [code("a", "anna2k"), code("b", "ben7mq")],
    referrals: [
      rewardedRef(1, "a", "f1", "2026-12-14"),
      rewardedRef(2, "a", "f2", "2026-12-15", { inviterDays: 5, inviterCredits: 20, friendDays: 2, friendCredits: 4 }),
      rewardedRef(3, "b", "f3", "2026-12-15", { status: "rejected", reason: "taken_back" }),
    ],
  }));
  assert.deepEqual(r.given, { rewarded: 2, inviters: 1, friends: 2, inviterDays: 8, inviterCredits: 30, friendDays: 5, friendCredits: 4 });
  assert.equal(step(r, "rewarded").n, 2);
  assert.equal(step(r, "counted").n, 3, "the taken-back friend did finish the call");
  const b = r.inviters.find((x) => x.userId === "b");
  assert.deepEqual([b.rewarded, b.credits, b.planDays], [0, 0, 0]);
  assert.equal(b.friends[0].text, "Not counted (reward taken back)");
  assert.equal(b.friends[0].inviterCredits, 0);
});

test("by day: newest first from the first day anything happened; people once a day; the gifts on the reward's day", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("b"), person("f1")),
    codes: [code("a", "anna2k")],
    events: [
      seen("a", "2026-12-14"), seen("a", "2026-12-14", "matches"), seen("b", "2026-12-14"), seen("a", "2026-12-16"),
      shared("a", "2026-12-14", "copy", "invite", 3), opened("v1", "2026-12-16", "anna2k"),
    ],
    referrals: [rewardedRef(1, "a", "f1", "2026-12-16", { rewardedAt: at("2026-12-17", "08:00") })],
  }));
  assert.deepEqual(r.days.map((d) => d.day), ["2026-12-17", "2026-12-16", "2026-12-15", "2026-12-14"], "12 and 13 Dec had nothing: not listed");
  const day = (k) => r.days.find((d) => d.day === k);
  assert.deepEqual(day("2026-12-14"), { day: "2026-12-14", seen: 2, sharers: 1, shares: 3, opened: 0, signedUp: 0, counted: 0, rewarded: 0, credits: 0, planDays: 0 });
  assert.deepEqual(day("2026-12-15"), { day: "2026-12-15", seen: 0, sharers: 0, shares: 0, opened: 0, signedUp: 0, counted: 0, rewarded: 0, credits: 0, planDays: 0 });
  assert.deepEqual(day("2026-12-16"), { day: "2026-12-16", seen: 1, sharers: 0, shares: 0, opened: 1, signedUp: 1, counted: 1, rewarded: 0, credits: 0, planDays: 0 });
  assert.deepEqual(day("2026-12-17"), { day: "2026-12-17", seen: 0, sharers: 0, shares: 0, opened: 0, signedUp: 0, counted: 0, rewarded: 1, credits: 10, planDays: 6 });
  assert.equal(step(r, "seen").n, 2, "a person seen on two days is one person in the range");
});

test("by place: who saw, who shared, the shares, and the friends' browsers by the link's place", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("b")),
    codes: [code("a", "anna2k")],
    events: [
      seen("a", "2026-12-13", "chip"), seen("b", "2026-12-13", "chip"), seen("a", "2026-12-13", "gate"),
      shared("a", "2026-12-13", "wa", "gate", 2), opened("v1", "2026-12-14", "anna2k", { place: "gate" }), opened("v2", "2026-12-14", "anna2k", { place: "" }),
    ],
  }));
  assert.deepEqual(r.places, [
    { key: "chip", label: "Top bar chip", seen: 2, sharers: 0, shares: 0, opened: 0 },
    { key: "gate", label: "Locked pages (emails, search)", seen: 1, sharers: 1, shares: 2, opened: 1 },
    { key: "", label: "Not known", seen: 0, sharers: 0, shares: 0, opened: 1 },
  ]);
});

test("inviters: most rewarded first, then friends, opens, shares; a sharer with nothing else is still listed", () => {
  const r = buildReferrals(input({
    people: people(person("a"), person("b"), person("c"), person("d"), person("f1"), person("f2"), person("f3")),
    codes: [code("a", "anna2k"), code("b", "ben7mq"), code("c", "cara9x"), code("d", "dev3wt")],
    events: [shared("d", "2026-12-13", "copy", "invite", 5), shared("c", "2026-12-13"), opened("v1", "2026-12-14", "cara9x"), shared("a", "2026-12-13")],
    referrals: [ref(1, "a", "f1"), ref(2, "a", "f2"), rewardedRef(3, "b", "f3", "2026-12-15")],
  }));
  assert.deepEqual(r.inviters.map((x) => x.userId), ["b", "a", "c", "d"]);
  const b = r.inviters[0];
  assert.deepEqual([b.name, b.email, b.code, b.shares, b.opened, b.rewarded, b.credits, b.planDays], ["Person b", "b@example.test", "ben7mq", 0, 0, 1, 10, 3]);
  assert.deepEqual(b.friends.map((f) => [f.name, f.status, f.inviterCredits, f.friendDays]), [["Person f3", "rewarded", 10, 3]]);
  assert.deepEqual(r.inviters[3].friends, []);
  assert.equal(r.inviters[3].shares, 5);
});

test("a share with nobody signed in is a share, with no person behind it", () => {
  const r = buildReferrals(input({
    people: people(person("a")), codes: [code("a", "anna2k")],
    events: [seen("a", "2026-12-13"), shared("a", "2026-12-13", "wa"), ev("referral_shared", "2026-12-13", { place: "gate", channel: "copy", n: 2 })],
  }));
  assert.equal(step(r, "shared").n, 1);
  assert.equal(r.shares.total, 3);
  assert.match(step(r, "shared").note, /^3 shares: 2 copied the link, 1 opened WhatsApp; 2 of them with nobody signed in$/);
  const day = r.days.find((d) => d.day === "2026-12-13");
  assert.equal(day.shares, 3);
  assert.equal(day.sharers, 1);
  assert.equal(r.places.find((p) => p.key === "gate").shares, 2);
});

test("a person the rows name but nobody could read still counts, with no name", () => {
  const r = buildReferrals(input({ codes: [code("a", "anna2k")], events: [shared("a", "2026-12-13")], referrals: [ref(1, "a", "ghost")] }));
  assert.equal(step(r, "shared").n, 1);
  assert.equal(r.inviters[0].name, "");
  assert.equal(r.inviters[0].friends[0].userId, "ghost");
});
