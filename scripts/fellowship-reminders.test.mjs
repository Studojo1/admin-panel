// node --test scripts/fellowship-reminders.test.mjs
// FELLOWSHIP REMINDERS (29 Nov 2026): the founder's design, rule by rule (app/lib/fellowship-reminders.ts), plus the
// wiring that keeps it safe: the switch, the Test redirect, Azure (not studojo@gmail.com) as the sender.
// Imports the TypeScript source directly: Node 22.18+ strips the types itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as R from "../app/lib/fellowship-reminders.ts";

// Mon 30 Nov 2026 is a Monday. India time is UTC+5:30.
const at = (date, hhmm) => R.istAt(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));
const POSTING = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const TEAM = R.teamOf("founder@example.com", "vanshika@example.com");
const PRANAV = TEAM.pranav, VANSHIKA = TEAM.vanshika;
const fellow = (id, name, extra = {}) => ({ id, name, email: `${name.toLowerCase().split(" ")[0]}@example.com`, whatsapp: `+9190000000${id}`, slug: `${name.toLowerCase().split(" ")[0]}-x`, friend: false, postsPerWeek: 5, ...extra });
const post = (id, creatorId, due, extra = {}) => ({ id, creatorId, title: `Post ${id}`, due, status: "ready", postUrl: null, rewriteBody: null, rewriteAt: null, ...extra });
const snap = (now, o = {}) => ({ now, team: TEAM, postingDays: POSTING, fellows: [], posts: [], drafts: [], log: [], ...o });
const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };
const keys = (ps) => ps.map((p) => p.key).sort();

test("India time: dates, labels, next Monday", () => {
  assert.deepEqual(R.ist(new Date("2026-11-30T04:30:00Z")), { date: "2026-11-30", dow: 1, minutes: 600 });
  assert.equal(R.istAt("2026-11-30", 600).toISOString(), "2026-11-30T04:30:00.000Z");
  assert.equal(R.dayLabel("2026-11-30"), "Mon 30 Nov");
  assert.equal(R.nextMonday("2026-12-05"), "2026-12-07"); // Saturday
  assert.equal(R.nextMonday("2026-12-06"), "2026-12-07"); // Sunday
  assert.equal(R.timeLabel(at("2026-11-30", "21:05")), "9:05 pm");
  assert.equal(R.firstName("RISHABH RAJ"), "Rishabh");
  assert.equal(R.firstName("asima firdous"), "Asima");
});

test("10 am on a posting day: one queued email per fellow whose post isn't up, 4 to 6 minutes apart", () => {
  const s = snap(at("2026-11-30", "10:00"), {
    fellows: [fellow(1, "Asha"), fellow(2, "Bina"), fellow(3, "Chitra"), fellow(4, "Dev", { friend: true }), fellow(5, "Esha", { email: null })],
    posts: [post(11, 1, "2026-11-30"), post(12, 2, "2026-11-30", { status: "posted", postUrl: "https://linkedin.com/x" }), post(13, 3, "2026-11-30"), post(14, 4, "2026-11-30"), post(15, 5, "2026-11-30"), post(16, 3, "2026-12-01")],
  });
  const p = R.plan(s, seq(0, 0.5, 1));
  const q = p.filter((x) => x.kind === "fellow-day");
  assert.deepEqual(q.map((x) => x.creatorId).sort(), [1, 3], "not the one who posted, not a friend, not someone without an email");
  assert.ok(q.every((x) => x.audience === "fellows" && x.scheduledFor));
  const times = q.map((x) => x.scheduledFor.getTime()).sort((a, b) => a - b);
  assert.equal(times[0], s.now.getTime(), "the first goes at once");
  const gap = (times[1] - times[0]) / 60000;
  assert.ok(gap >= 4 && gap <= 6, `gap ${gap} min`);
  // Nothing for fellows before 10 am, or on a Saturday.
  assert.equal(R.plan({ ...s, now: at("2026-11-30", "09:58") }).filter((x) => x.kind === "fellow-day").length, 0);
  assert.equal(R.plan({ ...s, now: at("2026-12-05", "10:00") }).filter((x) => x.kind === "fellow-day").length, 0);
});

test("a key already in the log is never planned again; new fellow emails queue after the last one", () => {
  const now = at("2026-11-30", "10:30");
  const s = snap(now, {
    fellows: [fellow(1, "Asha"), fellow(2, "Bina")],
    posts: [post(11, 1, "2026-11-30"), post(12, 2, "2026-11-30")],
    log: [{ key: "fellow-day:2026-11-30:1", kind: "fellow-day", status: "queued", creatorId: 1, scheduledFor: at("2026-11-30", "10:40").toISOString(), sentAt: null, createdAt: now.toISOString(), meta: null }],
  });
  const q = R.plan(s, seq(0.5)).filter((x) => x.kind === "fellow-day");
  assert.deepEqual(q.map((x) => x.creatorId), [2]);
  assert.equal(q[0].scheduledFor.toISOString(), at("2026-11-30", "10:45").toISOString(), "5 minutes after the one already waiting");
});

test("a fellow's own version: you and Vanshika at once; the founder again 12 hours after Vanshika's email", () => {
  const since = "2026-11-28T00:00:00.000Z";
  const base = { fellows: [fellow(1, "Harsh")], posts: [post(21, 1, "2026-12-02", { rewriteBody: "My version", rewriteAt: since })] };
  const first = R.plan(snap(at("2026-11-30", "08:00"), base)).filter((x) => x.kind.startsWith("approval"));
  assert.deepEqual(first.map((x) => x.to.email).sort(), [PRANAV.email, VANSHIKA.email].sort());
  assert.ok(first.every((x) => x.kind === "approval"));
  assert.match(first[0].email.text, /My version/);
  const k = `approval:21:${Date.parse(since)}`;
  const sent = (t) => [`${k}:pranav`, `${k}:vanshika`].map((key) => ({ key, kind: "approval", status: "sent", creatorId: 1, scheduledFor: null, sentAt: t, createdAt: t, meta: null }));
  const early = R.plan(snap(at("2026-11-30", "19:00"), { ...base, log: sent(at("2026-11-30", "08:00").toISOString()) }));
  assert.equal(early.filter((x) => x.kind.startsWith("approval")).length, 0, "nothing more before 12 hours");
  const late = R.plan(snap(at("2026-11-30", "20:01"), { ...base, log: sent(at("2026-11-30", "08:00").toISOString()) })).filter((x) => x.kind.startsWith("approval"));
  assert.deepEqual(late.map((x) => [x.kind, x.to.email]), [["approval-12h", PRANAV.email]], "only the founder");
  // Once someone acts, the version is gone and nothing more goes out.
  assert.equal(R.plan(snap(at("2026-11-30", "20:01"), { fellows: base.fellows, posts: [post(21, 1, "2026-12-02")], log: sent(at("2026-11-30", "08:00").toISOString()) })).filter((x) => x.kind.startsWith("approval")).length, 0);
});

test("safety net at 10 am: posts due in the next 2 days waiting for approval, to Vanshika; nothing to send when there are none", () => {
  const s = snap(at("2026-11-30", "10:00"), {
    fellows: [fellow(1, "Sara"), fellow(2, "Ronak")],
    drafts: [{ id: 1, creatorId: 1, title: "D1", due: "2026-12-01", status: "review" }, { id: 2, creatorId: 2, title: "D2", due: "2026-12-02", status: "changes" }, { id: 3, creatorId: 2, title: "D3", due: "2026-12-03", status: "review" }],
  });
  const net = R.plan(s).find((x) => x.kind === "safety-net");
  assert.equal(net.to.email, VANSHIKA.email);
  assert.match(net.email.text, /Sara, Tue 1 Dec: "D1"/);
  assert.match(net.email.text, /"D2" \(sent back for changes\)/);
  assert.doesNotMatch(net.email.text, /D3/, "3 days out is not in the next 2 days");
  const none = R.plan(snap(at("2026-11-30", "10:00"), { fellows: s.fellows })).find((x) => x.kind === "safety-net");
  assert.ok(none.skip && !none.email);
});

test("Saturday 10 am to Vanshika, with a copy to the founder: who still needs posts for the Wednesday-to-Tuesday week", () => {
  const s = snap(at("2026-12-05", "10:00"), {
    fellows: [fellow(1, "Sara"), fellow(2, "Ronak", { postsPerWeek: 3 }), fellow(3, "Mitra", { friend: true, postsPerWeek: 2, talkedAt: "2026-11-20T05:00:00Z" })],
    posts: [post(1, 1, "2026-12-09"), post(2, 1, "2026-12-14"), post(3, 2, "2026-12-10"), post(4, 2, "2026-12-15"), post(5, 2, "2026-12-11", { status: "blocked" }),
      post(6, 1, "2026-12-07"), post(7, 1, "2026-12-16")], // Mon 7 and Wed 16 are outside Wed 9 to Tue 15
    drafts: [{ id: 9, creatorId: 2, title: "x", due: "2026-12-14", status: "review" }],
  });
  assert.equal(R.nextWriteWeek("2026-12-05"), "2026-12-09");
  assert.equal(R.nextWriteWeek("2026-12-06"), "2026-12-09");
  assert.equal(R.nextWriteWeek("2026-12-07"), "2026-12-09");
  const all = R.plan(s).filter((x) => x.kind === "sat-need");
  const p = all.filter((x) => x.to.email === VANSHIKA.email);
  assert.equal(p.length, 1);
  assert.equal(p[0].key, "sat-need:2026-12-09");
  assert.equal(p[0].email.subject, "2 fellows still need posts for Wed 9 Dec to Tue 15 Dec");
  assert.match(p[0].email.text, /Sara: 3 more \(2 of 5 written\)/);
  assert.match(p[0].email.text, /Mitra \(friend\): 2 more/);
  assert.doesNotMatch(p[0].email.text, /Ronak/, "3 of 3 written (a blocked post doesn't count, a draft does)");
  assert.match(p[0].email.text, /The deadline is Monday 7 Dec at 6 pm\./);
  assert.equal(R.plan({ ...s, now: at("2026-12-03", "10:00") }).filter((x) => x.kind === "sat-need").length, 0, "not on Thursday");
  // 12 Dec 2026: the founder gets the same email, marked as a copy.
  const copy = all.filter((x) => x.to.email === PRANAV.email);
  assert.deepEqual(copy.map((x) => x.key), ["sat-need:2026-12-09:copy"]);
  assert.equal(copy[0].email.subject, `Sent to Vanshika: ${p[0].email.subject}`);
  assert.ok(copy[0].email.text.endsWith(p[0].email.text));
});

test("Monday 6 pm: the deadline to Vanshika (copied to the founder), and the group message to both of you; nothing on Sunday", () => {
  const s = snap(at("2026-12-07", "18:00"), { fellows: [fellow(1, "Sara")], posts: ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"].map((d, i) => post(i + 1, 1, d)) });
  const p = R.plan(s);
  const deadline = p.filter((x) => x.kind === "mon-deadline");
  assert.deepEqual(deadline.map((x) => x.to.email), [VANSHIKA.email, PRANAV.email]);
  assert.equal(deadline[0].key, "mon-deadline:2026-12-09");
  assert.equal(deadline[0].email.subject, "Deadline: the posts for Wed 9 Dec to Tue 15 Dec are all written");
  assert.match(deadline[1].email.subject, /^Sent to Vanshika: /);
  assert.deepEqual(p.filter((x) => x.kind === "mon-group").map((x) => x.to.email).sort(), [PRANAV.email, VANSHIKA.email].sort());
  assert.match(p.find((x) => x.kind === "mon-group").email.text, /^For the week of Wed 9 Dec to Tue 15 Dec\..*schedule them on LinkedIn/s);
  assert.equal(R.plan({ ...s, now: at("2026-12-07", "17:59") }).filter((x) => x.kind.startsWith("mon-")).length, 0);
  const sun = R.plan({ ...s, now: at("2026-12-06", "18:00") });
  assert.equal(sun.filter((x) => x.kind.startsWith("sun-") || x.kind.startsWith("mon-")).length, 0, "no Sunday deadline any more");
  const short = R.plan({ ...s, posts: s.posts.slice(0, 2) }).find((x) => x.kind === "mon-deadline");
  assert.equal(short.email.subject, "Deadline now: 1 fellow still missing posts for Wed 9 Dec to Tue 15 Dec");
  assert.match(short.email.text, /^It's 6 pm on Monday, the deadline for the posts for Wed 9 Dec to Tue 15 Dec\. Still missing:\n\n- Sara: 3 more \(2 of 5 written\)/);
});

test("9 am report to the founder, about yesterday's posting day only", () => {
  const fellows = [fellow(1, "Sara"), fellow(2, "Ronak"), fellow(3, "Mitra", { friend: true })];
  const posts = [post(1, 1, "2026-11-30", { status: "posted", postUrl: "https://lnkd.in/a" }), post(2, 2, "2026-11-30"), post(3, 3, "2026-11-30")];
  const tue = R.plan(snap(at("2026-12-01", "09:00"), { fellows, posts })).filter((x) => x.kind === "daily-report");
  assert.equal(tue.length, 1);
  assert.equal(tue[0].to.email, PRANAV.email);
  assert.equal(tue[0].email.subject, "Posting report: Mon 30 Nov");
  assert.match(tue[0].email.text, /^1 of 2 fellows posted/);
  assert.match(tue[0].email.text, /Not posted:\n- Ronak: "Post 2"/);
  assert.match(tue[0].email.text, /The 1 fellow who didn't post get a reminder email at 10 am today/);
  assert.match(tue[0].email.text, /Reply "send reminder" to send them now instead/);
  assert.doesNotMatch(tue[0].email.text.split("No post on")[0], /Mitra/, "a friend isn't counted or in the not-posted list");
  assert.match(tue[0].email.text, /Friend of the team, no reminders: Mitra/, "but is named at the end");
  assert.equal(R.plan(snap(at("2026-11-30", "09:00"), { fellows, posts })).filter((x) => x.kind === "daily-report").length, 0, "Monday: yesterday was Sunday");
});

test("9 pm: who still hasn't posted, with the WhatsApp message, to both of you", () => {
  const s = snap(at("2026-11-30", "21:00"), { fellows: [fellow(1, "Sara"), fellow(2, "Ronak")], posts: [post(1, 1, "2026-11-30", { status: "posted" }), post(2, 2, "2026-11-30")] });
  const p = R.plan(s).filter((x) => x.kind === "wa-list");
  assert.deepEqual(p.map((x) => x.to.email).sort(), [PRANAV.email, VANSHIKA.email].sort());
  assert.match(p[0].email.text, /- Ronak: \+91900000002/);
  assert.doesNotMatch(p[0].email.text, /Sara/);
  assert.match(p[0].email.text, new RegExp(R.WHATSAPP_MESSAGE.slice(0, 30)));
});

test("a fellow's email is written as it goes out: nothing if they posted, yesterday folded in when asked", () => {
  const now = at("2026-12-01", "10:00");
  const fellows = [fellow(1, "Ronak")];
  const ask = { key: "reply:abc", kind: "reminder-request", status: "received", creatorId: null, scheduledFor: null, sentAt: null, createdAt: now.toISOString(), meta: { reportDate: "2026-11-30", creatorIds: [1] } };
  const s = snap(now, { fellows, posts: [post(1, 1, "2026-11-30"), post(2, 1, "2026-12-01")], log: [ask] });
  const c = R.composeFellow(s, "fellow-day", 1);
  assert.equal(c.email.subject, "Your post for today");
  assert.match(c.email.text, /Hi Ronak,/);
  assert.match(c.email.text, /"Post 2"/);
  assert.match(c.email.text, /Your post for Monday, "Post 1", isn't up yet either/);
  assert.match(c.email.text, /https:\/\/studojo\.com\/fellowship-growth\/ronak-x/);
  assert.deepEqual(c.merged, ["2026-11-30"]);
  assert.equal(R.composeFellow(snap(now, { fellows, posts: [post(2, 1, "2026-12-01", { status: "posted" })] }), "fellow-day", 1), null);
});

test("the founder's 'send reminder': folded into the 10 am email when it hasn't gone, otherwise its own email", () => {
  const fellows = [fellow(1, "Ronak"), fellow(2, "Sara")];
  const posts = [post(1, 1, "2026-11-30"), post(2, 2, "2026-11-30"), post(3, 1, "2026-12-01")];
  const ask = (t) => ({ key: "reply:abc", kind: "reminder-request", status: "received", creatorId: null, scheduledFor: null, sentAt: null, createdAt: t, meta: { reportDate: "2026-11-30", creatorIds: [1, 2] } });
  // 9:30 am: Ronak has a post today, so Ronak's reminder waits for the 10 am email; Sara has none today, so Sara's queues now.
  const early = R.plan(snap(at("2026-12-01", "09:30"), { fellows, posts, log: [ask(at("2026-12-01", "09:30").toISOString())] })).filter((x) => x.kind === "fellow-missed");
  assert.deepEqual(early.map((x) => x.creatorId), [2]);
  // At 10 am, Ronak's 10 am email is planned in the same tick: still no separate reminder for Ronak.
  const ten = R.plan(snap(at("2026-12-01", "10:00"), { fellows, posts, log: [ask(at("2026-12-01", "09:30").toISOString())] }));
  assert.equal(ten.filter((x) => x.kind === "fellow-missed" && x.creatorId === 1).length, 0);
  // After Ronak's 10 am email went out, a later ask gets its own email.
  const sentDay = { key: "fellow-day:2026-12-01:1", kind: "fellow-day", status: "sent", creatorId: 1, scheduledFor: at("2026-12-01", "10:00").toISOString(), sentAt: at("2026-12-01", "10:00").toISOString(), createdAt: at("2026-12-01", "10:00").toISOString(), meta: null };
  const saraDone = { key: "fellow-missed:2026-11-30:2", kind: "fellow-missed", status: "sent", creatorId: 2, scheduledFor: null, sentAt: at("2026-12-01", "10:05").toISOString(), createdAt: at("2026-12-01", "10:00").toISOString(), meta: { reportDate: "2026-11-30" } };
  const later = R.plan(snap(at("2026-12-01", "11:00"), { fellows, posts, log: [sentDay, saraDone, { ...ask(at("2026-12-01", "11:00").toISOString()), meta: { reportDate: "2026-11-30", creatorIds: [1] } }] })).filter((x) => x.kind === "fellow-missed");
  assert.deepEqual(later.map((x) => x.creatorId), [1]);
  const c = R.composeFellow(snap(at("2026-12-01", "11:00"), { fellows, posts }), "fellow-missed", 1, "2026-11-30");
  assert.equal(c.email.subject, "Your post for Monday isn't up yet");
});

test("the founder's reply: the report day from the subject, what they wrote above the quote, and whether it asks for reminders", () => {
  assert.equal(R.reportDateOf("Re: Posting report: Mon 30 Nov", "2026-12-01"), "2026-11-30");
  assert.equal(R.reportDateOf("Re: something else", "2026-12-01"), null);
  const body = "send reminder\r\n\r\nOn Tue, 1 Dec 2026 at 09:00, Pranav from Studojo <pranav@support.studojo.com>\r\nwrote:\r\n> Reply \"send reminder\" to this email";
  assert.equal(R.replyText(body), "send reminder");
  assert.equal(R.replyText("ok\n\nOn Tue, 1 Dec 2026 at 09:00 X wrote:\n> send reminder"), "ok");
  assert.equal(R.asksForReminder("send reminder"), true);
  assert.equal(R.asksForReminder("Yes remind them"), true);
  assert.equal(R.asksForReminder("don't send anything"), false);
  assert.equal(R.asksForReminder("ok thanks"), false);
});

test("a raw reply: multipart, quoted-printable and base64 bodies, encoded subjects", () => {
  const raw = [
    "From: Pranav <founder@example.com>", "Subject: =?UTF-8?B?UmU6IFBvc3RpbmcgcmVwb3J0OiBNb24gMzAgTm92?=", "Message-ID: <abc@mail.gmail.com>",
    'Content-Type: multipart/alternative; boundary="b1"', "", "--b1", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: quoted-printable", "",
    "send reminder =E2=9C=85", "", "On Tue, 1 Dec 2026 at 09:00 Studojo wrote:", "> quoted", "--b1", "Content-Type: text/html", "", "<p>send reminder</p>", "--b1--", "",
  ].join("\r\n");
  const m = R.parseMessage(raw);
  assert.equal(m.headers.subject, "Re: Posting report: Mon 30 Nov");
  assert.equal(m.headers["message-id"], "<abc@mail.gmail.com>");
  assert.equal(R.replyText(m.text), "send reminder ✅");
  const b64 = R.parseMessage(["Subject: Re: Posting report: Mon 30 Nov", "Content-Type: text/plain", "Content-Transfer-Encoding: base64", "", Buffer.from("yes send it\n").toString("base64")].join("\r\n"));
  assert.equal(R.replyText(b64.text), "yes send it");
});

test("onboarding: from the day after the onboarding email, one email a day at 11 am, weekends too", () => {
  const f = fellow(7, "Rochana S", { onboardingMailAt: at("2026-11-30", "15:00").toISOString(), talkedAt: null });
  const p = (now) => R.plan(snap(now, { fellows: [f] })).filter((x) => x.kind === "onboard-nudge");
  assert.equal(p(at("2026-11-30", "15:30")).length, 0, "not the same day");
  assert.equal(p(at("2026-12-01", "10:59")).length, 0, "not before 11 am");
  const tue = p(at("2026-12-01", "11:00"));
  assert.deepEqual(tue.map((x) => [x.key, x.audience]), [["onboard:2026-12-01:7", "fellows"]]);
  assert.equal(p(at("2026-12-05", "11:00")).length, 1, "Saturday too");
  const e = R.composeOnboard(snap(at("2026-12-01", "11:00"), { fellows: [f] }), 7);
  assert.equal(e.subject, R.ONBOARD_SUBJECT);
  assert.match(e.text, /Hi Rochana,\n\nYour fellowship page is ready, but you haven't started talking to it yet\./);
  assert.match(e.text, /Talk tab/);
  assert.match(e.text, /https:\/\/studojo\.com\/fellowship-growth\/rochana-x/);
  const day2 = R.composeOnboard(snap(at("2026-12-02", "11:00"), { fellows: [f], log: [{ key: "onboard:2026-12-01:7", kind: "onboard-nudge", status: "sent", creatorId: 7, scheduledFor: null, sentAt: at("2026-12-01", "11:00").toISOString(), createdAt: at("2026-12-01", "11:00").toISOString(), meta: null }] }), 7);
  assert.match(day2.text, /Just a reminder/);
});

test("onboarding stops the moment they start talking to their page or reply; friends and people with no email never get it", () => {
  const since = at("2026-11-30", "15:00").toISOString();
  const now = at("2026-12-01", "11:00");
  const talked = fellow(7, "Rochana S", { onboardingMailAt: since, talkedAt: at("2026-12-01", "09:00").toISOString() });
  const replied = fellow(8, "Kartik Kaushal", { onboardingMailAt: since, talkedAt: null });
  const friend = fellow(9, "Divv", { onboardingMailAt: since, talkedAt: null, friend: true });
  const noMail = fellow(10, "Esha", { onboardingMailAt: since, talkedAt: null, email: null });
  const never = fellow(11, "Jay", { onboardingMailAt: null, talkedAt: null });
  const reply = { key: "onboard-reply:m1", kind: "onboard-reply", status: "received", creatorId: 8, scheduledFor: null, sentAt: null, createdAt: at("2026-12-01", "08:00").toISOString(), meta: { text: "ok" } };
  const s = snap(now, { fellows: [talked, replied, friend, noMail, never], log: [reply] });
  assert.equal(R.plan(s).filter((x) => x.kind === "onboard-nudge").length, 0);
  assert.equal(R.onboarding(s, talked).why, "talking to their page");
  assert.equal(R.onboarding(s, replied).why, "replied");
  assert.equal(R.composeOnboard(s, 8), null, "nothing goes even if one was already queued");
  // An old reply from before the onboarding email doesn't count.
  const old = snap(now, { fellows: [replied], log: [{ ...reply, createdAt: at("2026-11-29", "08:00").toISOString() }] });
  assert.equal(R.onboarding(old, replied).active, true);
  assert.deepEqual(R.replyWatch(old).map((w) => w.email), [replied.email]);
});

test("onboarding with a 10 am post email the same day: the line rides in that email, still one email that day", () => {
  const f = fellow(7, "Rochana S", { onboardingMailAt: at("2026-11-30", "15:00").toISOString(), talkedAt: null });
  const posts = [post(71, 7, "2026-12-01")];
  const queued = { key: "fellow-day:2026-12-01:7", kind: "fellow-day", status: "queued", creatorId: 7, scheduledFor: at("2026-12-01", "11:10").toISOString(), sentAt: null, createdAt: at("2026-12-01", "10:00").toISOString(), meta: null };
  assert.equal(R.plan(snap(at("2026-12-01", "11:00"), { fellows: [f], posts, log: [queued] })).filter((x) => x.kind === "onboard-nudge").length, 0);
  const c = R.composeFellow(snap(at("2026-12-01", "11:10"), { fellows: [f], posts, log: [queued] }), "fellow-day", 7);
  assert.equal(c.onboard, true);
  assert.match(c.email.text, /One more thing: you haven't started talking to your fellowship page yet\./);
  // Their 10 am email was skipped (they posted): the onboarding email goes on its own.
  const skipped = { ...queued, status: "skipped" };
  assert.equal(R.plan(snap(at("2026-12-01", "11:20"), { fellows: [f], posts: [post(71, 7, "2026-12-01", { status: "posted" })], log: [skipped] })).filter((x) => x.kind === "onboard-nudge").length, 1);
  // The day of the onboarding email itself: no line in the post email yet.
  const same = fellow(7, "Rochana S", { onboardingMailAt: at("2026-12-01", "08:00").toISOString(), talkedAt: null });
  assert.equal(R.composeFellow(snap(at("2026-12-01", "10:00"), { fellows: [same], posts }), "fellow-day", 7).onboard, false);
});

test("a new fellow's reply reaches the founder", () => {
  const e = R.composeOnboardAlert({ name: "Rochana S" }, "I'm travelling, will do it tomorrow");
  assert.equal(e.subject, "Rochana S replied to the dashboard reminder");
  assert.match(e.text, /"I'm travelling, will do it tomorrow"/);
  assert.match(e.text, /The daily reminders to them have stopped/);
});

test("every fellow is watched, so any email from them reaches the founder (7 Dec 2026)", () => {
  const now = at("2026-12-07", "09:00");
  const jay = fellow(12, "Jay Bhangade", { talkedAt: at("2026-11-20", "12:00").toISOString(), lastStoryAt: at("2026-12-04", "12:00").toISOString(), lastWrittenAt: at("2026-12-01", "12:00").toISOString() });
  const quiet = fellow(13, "Harsh Pratap", { talkedAt: at("2026-11-20", "12:00").toISOString(), lastStoryAt: at("2026-12-04", "12:00").toISOString() });
  const missed = { key: "fellow-missed:2026-12-04:12", kind: "fellow-missed", status: "sent", creatorId: 12, scheduledFor: null, sentAt: at("2026-12-05", "09:52").toISOString(), createdAt: at("2026-12-05", "09:28").toISOString(), meta: null };
  const old = { ...missed, key: "fellow-missed:2026-11-10:13", creatorId: 13, sentAt: at("2026-11-11", "10:00").toISOString(), createdAt: at("2026-11-11", "10:00").toISOString() };
  const w = R.replyWatch(snap(now, { fellows: [jay, quiet], log: [missed, old] }));
  const from = new Date(Date.parse(R.REPLIES_FROM)).toISOString();
  assert.deepEqual(w.map((x) => [x.email, x.which, x.since]), [[jay.email, "other", from], [quiet.email, "other", from]], "never from before REPLIES_FROM");
  assert.equal(R.replyWatch(snap(at("2027-01-10", "09:00"), { fellows: [jay] }))[0].since, at("2026-12-27", "09:00").toISOString(), "at most 14 days back");
  assert.equal(R.composeOnboardAlert(quiet, "Should I add hashtags?", "other", "D1 post - Harsh").subject, `Harsh Pratap emailed us: "D1 post - Harsh"`);
  const e = R.composeOnboardAlert(jay, "My exams are on until Monday.", "other", "Re: Your post for Friday isn't up yet");
  assert.equal(e.subject, `Jay Bhangade replied to "Your post for Friday isn't up yet"`);
  assert.match(e.text, /"My exams are on until Monday\."/);
  assert.doesNotMatch(e.text, /have stopped/, "a reply to a post email stops nothing");
  assert.match(e.text, /Reply to this email to answer them\./);
  // A reply to a post email doesn't count as a reply to the out-of-stories sequence.
  const reply = { key: "onboard-reply:j", kind: "fellow-reply", status: "received", creatorId: 12, scheduledFor: null, sentAt: null, createdAt: at("2026-12-05", "20:53").toISOString(), meta: { text: "exams" } };
  const later = fellow(12, "Jay Bhangade", { ...jay, lastStoryAt: at("2026-12-04", "12:00").toISOString(), lastWrittenAt: at("2026-12-10", "12:00").toISOString() });
  assert.equal(R.refill(snap(at("2026-12-14", "11:00"), { fellows: [later], log: [reply] }), later).active, true);
});

test("out of stories: a fellow who stopped talking gets the second sequence, its own wording, daily at 11 am", () => {
  const now = at("2026-12-01", "11:00");
  const base = { onboardingMailAt: null, talkedAt: at("2026-11-10", "12:00").toISOString(), lastStoryAt: at("2026-11-20", "12:00").toISOString(), lastWrittenAt: at("2026-11-25", "12:00").toISOString() };
  const f = fellow(5, "Sara Chavhan", base);
  const posts = [post(51, 5, "2026-12-02")]; // 1 post ahead, plan is 5
  const p = (o = {}, extra = {}) => R.plan(snap(o.now ?? now, { fellows: [{ ...f, ...o.f }], posts: o.posts ?? posts, ...extra })).filter((x) => x.kind === "refill-nudge");
  assert.deepEqual(p().map((x) => x.key), ["refill:2026-12-01:5"]);
  const e = R.composeRefill(snap(now, { fellows: [f], posts }), 5);
  assert.equal(e.subject, R.REFILL_SUBJECT);
  assert.match(e.text, /We've written posts from the stories you've told your fellowship page so far/);
  assert.match(e.text, /tell it a few new stories/);
  // Not when they told a story in the last 7 days, when no post was written since their last story, or a week is written ahead.
  assert.equal(p({ f: { lastStoryAt: at("2026-11-27", "12:00").toISOString() } }).length, 0);
  assert.equal(p({ f: { lastWrittenAt: at("2026-11-19", "12:00").toISOString() } }).length, 0);
  assert.equal(p({ posts: [1, 2, 3, 4, 5].map((i) => post(60 + i, 5, R.addDays("2026-12-01", i - 1))) }).length, 0);
  // Never talked: that's onboarding, not this.
  assert.equal(p({ f: { talkedAt: null, lastStoryAt: null } }).length, 0);
  // A reply since their last story stops it; a new story starts the clock again, and the old reply no longer counts.
  const reply = { key: "onboard-reply:r", kind: "onboard-reply", status: "received", creatorId: 5, scheduledFor: null, sentAt: null, createdAt: at("2026-11-30", "18:00").toISOString(), meta: { text: "will do" } };
  assert.equal(p({}, { log: [reply] }).length, 0);
  assert.equal(p({ now: at("2026-12-20", "11:00"), f: { lastStoryAt: at("2026-12-05", "12:00").toISOString(), lastWrittenAt: at("2026-12-10", "12:00").toISOString() }, posts: [] }, { log: [reply] }).length, 1);
  // The watch list follows them for replies; the founder's alert names the sequence.
  assert.deepEqual(R.replyWatch(snap(now, { fellows: [f], posts })).map((w) => w.which), ["refill"]);
  assert.match(R.composeOnboardAlert(f, "ok", "refill").subject, /new stories reminder/);
  // With a 10 am post email that day, the line rides in it.
  const c = R.composeFellow(snap(at("2026-12-02", "10:00"), { fellows: [f], posts }), "fellow-day", 5);
  assert.equal(c.refill, true);
  assert.match(c.email.text, /One more thing: we're running out of stories for your next posts\./);
});

test("Preview: an email written down as \"would have gone\" counts as gone, so timing and day counts match Live", () => {
  assert.equal(R.WENT("preview"), true);
  assert.equal(R.WENT("sent"), true);
  assert.equal(R.WENT("skipped"), false);
  const f = fellow(7, "Rochana S", { onboardingMailAt: at("2026-11-30", "15:00").toISOString(), talkedAt: null });
  const prev = { key: "onboard:2026-12-01:7", kind: "onboard-nudge", status: "preview", creatorId: 7, scheduledFor: null, sentAt: at("2026-12-01", "11:00").toISOString(), createdAt: at("2026-12-01", "11:00").toISOString(), meta: null };
  assert.match(R.composeOnboard(snap(at("2026-12-02", "11:00"), { fellows: [f], log: [prev] }), 7).text, /Just a reminder/);
  // A fellow email queues after the last one, onboarding emails included.
  const g = fellow(8, "Kartik", { onboardingMailAt: at("2026-11-30", "15:00").toISOString(), talkedAt: null });
  const q = R.plan(snap(at("2026-12-02", "11:00"), { fellows: [f, g], log: [{ ...prev, key: "onboard:2026-12-02:7", sentAt: at("2026-12-02", "11:00").toISOString() }] }), () => 0.5).filter((x) => x.kind === "onboard-nudge");
  assert.equal(q.length, 1);
  assert.equal(q[0].scheduledFor.toISOString(), at("2026-12-02", "11:05").toISOString());
});

test("wiring: Azure sends (never studojo@gmail.com), Preview sends nothing, Off sends nothing, one tick at a time", () => {
  const src = readFileSync(new URL("../app/lib/fellowship-reminders.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /gmail-direct|sendDirectGmail|teamSend/, "reminders never go through the app's shared Gmail sender");
  assert.doesNotMatch(src, /new URL\("emails:send/, '"emails:" in a relative URL reads as a scheme');
  for (const f of ["../app/lib/fellowship-reminders.ts", "../app/lib/fellowship-reminders.server.ts", "../app/routes/fellowship-reminders.tsx"]) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), new RegExp(["pranav", "shastry|anam", "vanshika"].join("")), `${f}: personal addresses stay out of this public repository`);
  }
  assert.match(src, /emails:send\?api-version=/);
  assert.match(src, /viaGmail\?: string\): Promise<[^\n]*\{\n  if \(st\.mode === "test"\) return \{ ok: true, preview: true, sentTo: null \};\n/, "Preview sends nothing, not even to the founder, before any sender is tried");
  assert.match(src, /if \(st\.mode === "off"\) return/, "Off returns before anything is planned or sent");
  assert.match(src, /pg_try_advisory_lock/);
  assert.match(src, /const keyFor = \(mode: R\.Mode, key: string\) => \(mode === "test" \? TEST_PREFIX \+ key : key\)/, "Test sends are written down apart from Live ones");
  assert.equal((src.match(/VALUES \(\$\{(?!keyFor)/g) ?? []).length, 0, "every row written goes through keyFor");
  assert.match(src, /if \(st\.startAt && now\.getTime\(\) < Date\.parse\(st\.startAt\)\) return/, "nothing before the start date");
  assert.match(src, /R\.GAP\.min \* 60000/, "a fellow email waits for the gap after the last one");
  assert.match(src, /kind: "onboard-alert", audience: "team", to: snap\.team\.pranav[^\n]*replyTo: w\.email/, "the founder's alert answers straight to the fellow");
  assert.match(src, /const r = await deliver\(st, to, c\.email, R\.INBOX\)/, "every fellow email replies into the inbox the server reads");
  assert.equal(R.INBOX, "studojo@gmail.com");
  assert.equal((src.match(/sendGmail\(/g) ?? []).length, 2, "Gmail is used in one place only");
  assert.match(src, /kind: "onboard-alert"[^\n]*\}, `\$\{w\.name\} via Studojo`\)/, "only a fellow's reply, passed to the founder, goes from studojo@gmail.com");
  const tick = readFileSync(new URL("../app/routes/api.fellowship-reminders-tick.tsx", import.meta.url), "utf8");
  assert.match(tick, /tokenOk\(request\.headers\.get\("x-reminder-token"\)\)/);
  assert.doesNotMatch(readFileSync(new URL("../app/lib/fellowship-reminders.ts", import.meta.url), "utf8"), /career-agent.*send|graph\.facebook/i, "no WhatsApp API");
});

test("missed posts: the fellow hears at 10 am the next day by themselves, inside today's post email when there is one (7 Dec 2026)", () => {
  const fellows = [fellow(1, "Ronak"), fellow(2, "Sara"), fellow(3, "Mitra", { friend: true }), fellow(4, "Kartik")];
  // Mon 7 Dec: Ronak and Sara missed, Mitra (a friend) missed, Kartik posted. Tue 8 Dec: only Ronak has a post.
  const posts = [post(1, 1, "2026-12-07"), post(2, 2, "2026-12-07"), post(3, 3, "2026-12-07"), post(4, 4, "2026-12-07", { status: "posted" }), post(5, 1, "2026-12-08")];
  const missed = (t, log = []) => R.plan(snap(at("2026-12-08", t), { fellows, posts, log })).filter((x) => x.kind === "fellow-missed");
  assert.equal(missed("09:30").length, 0, "nothing before 10 am");
  const ten = R.plan(snap(at("2026-12-08", "10:00"), { fellows, posts }));
  assert.deepEqual(ten.filter((x) => x.kind === "fellow-missed").map((x) => [x.creatorId, x.meta.reportDate]), [[2, "2026-12-07"]], "Sara on her own; Ronak's rides in his 10 am email; never a friend or someone who posted");
  assert.deepEqual(ten.filter((x) => x.kind === "fellow-day").map((x) => x.creatorId), [1]);
  const c = R.composeFellow(snap(at("2026-12-08", "10:00"), { fellows, posts }), "fellow-day", 1);
  assert.match(c.email.text, /Your post for Monday, "Post 1", isn't up yet either/);
  assert.deepEqual(c.merged, ["2026-12-07"]);
  assert.equal(R.composeFellow(snap(at("2026-12-08", "10:05"), { fellows, posts }), "fellow-missed", 2, "2026-12-07").email.subject, "Your post for Monday isn't up yet");
  // Once sent (or folded in), never again.
  const sent = { key: "fellow-missed:2026-12-07:2", kind: "fellow-missed", status: "sent", creatorId: 2, scheduledFor: null, sentAt: at("2026-12-08", "10:05").toISOString(), createdAt: at("2026-12-08", "10:00").toISOString(), meta: { reportDate: "2026-12-07" } };
  assert.equal(missed("12:00", [sent]).filter((x) => x.creatorId === 2).length, 0);
  // Posted it since: nothing.
  assert.equal(R.composeFellow(snap(at("2026-12-08", "10:05"), { fellows, posts: [post(2, 2, "2026-12-07", { status: "posted" })] }), "fellow-missed", 2, "2026-12-07"), null);
  // Friday's miss: Saturday at 10 am. Monday: yesterday was Sunday, nothing more about Friday.
  const fri = [post(9, 2, "2026-12-11")];
  assert.deepEqual(R.plan(snap(at("2026-12-12", "10:00"), { fellows, posts: fri })).filter((x) => x.kind === "fellow-missed").map((x) => x.creatorId), [2]);
  assert.equal(R.plan(snap(at("2026-12-14", "10:00"), { fellows, posts: fri })).filter((x) => x.kind === "fellow-missed").length, 0);
});

test("2 missed posts: one email to the founder after the 9 am report, then again only after 2 more (7 Dec 2026)", () => {
  const fellows = [fellow(1, "Ronak"), fellow(2, "Sara"), fellow(3, "Mitra", { friend: true }), fellow(4, "Kartik")];
  const posts = [
    post(1, 1, "2026-12-03"), post(2, 1, "2026-12-04"), post(3, 1, "2026-12-07", { status: "posted" }),
    post(4, 2, "2026-12-07"), // Sara: one miss
    post(5, 3, "2026-12-03"), post(6, 3, "2026-12-04"), // a friend: never
    post(7, 4, "2026-11-25"), post(8, 4, "2026-12-07"), // Kartik: one miss in the last 7 days, one older
  ];
  const s = snap(at("2026-12-08", "09:00"), { fellows, posts });
  assert.deepEqual(R.missedTwice(s).map((x) => [x.fellow.name, x.misses.map((m) => m.key)]), [["Ronak", ["1:2026-12-03", "2:2026-12-04"]]]);
  const p = R.plan(s).filter((x) => x.kind === "missed-twice");
  assert.equal(p.length, 1);
  assert.equal(p[0].to.email, PRANAV.email);
  assert.equal(p[0].email.subject, "Ronak has missed 2 posts");
  assert.match(p[0].email.text, /Ronak: 2 missed posts\n- Thu 3 Dec: "Post 1"\n- Fri 4 Dec: "Post 2"\nWhatsApp: \+91900000001 \| Email: ronak@example.com\nhttps:\/\/studojo\.com\/fellowship-growth\/ronak-x/);
  assert.match(p[0].email.text, /You'll hear about a fellow again after 2 more missed posts\./);
  assert.deepEqual(p[0].meta.misses, ["1:2026-12-03", "2:2026-12-04"]);
  // Told: not again for those posts. Sara misses a second one: she's next.
  const told = { key: "missed2:2026-12-08", kind: "missed-twice", status: "sent", creatorId: null, scheduledFor: null, sentAt: at("2026-12-08", "09:00").toISOString(), createdAt: at("2026-12-08", "09:00").toISOString(), meta: { postIds: [1, 2] } };
  const wed = snap(at("2026-12-09", "09:00"), { fellows, posts: [...posts, post(9, 2, "2026-12-08"), post(10, 1, "2026-12-08")], log: [told] });
  assert.deepEqual(R.missedTwice(wed).map((x) => x.fellow.name), ["Sara"]);
  assert.equal(R.plan(wed).filter((x) => x.kind === "missed-twice")[0].email.subject, "Sara has missed 2 posts");
  // Nobody new: written down as not needed, nothing sent.
  const none = R.plan(snap(at("2026-12-08", "09:00"), { fellows, posts: [] })).filter((x) => x.kind === "missed-twice");
  assert.equal(none[0].skip, "Nobody has missed 2 posts");
  // Several at once: one email.
  const many = R.composeMissedTwice(R.missedTwice(snap(at("2026-12-08", "09:00"), { fellows, posts: [...posts, post(11, 2, "2026-12-04")] })));
  assert.equal(many.subject, "2 fellows have missed 2 or more posts");
});

test("a fellow left out on the founder's request gets no fellow emails and isn't on the 9 pm list or the 2-missed email (8 Dec 2026)", () => {
  const jay = fellow(30, "Jay Bhangade", { skip: true, talkedAt: at("2026-11-20", "12:00").toISOString(), lastStoryAt: at("2026-11-20", "12:00").toISOString(), lastWrittenAt: at("2026-12-01", "12:00").toISOString(), onboardingMailAt: null });
  const ronak = fellow(2, "Ronak");
  const posts = [post(1, 30, "2026-12-07"), post(2, 30, "2026-12-08"), post(3, 30, "2026-12-04"), post(4, 2, "2026-12-07"), post(5, 2, "2026-12-08"), post(6, 2, "2026-12-04")];
  const ten = R.plan(snap(at("2026-12-08", "10:00"), { fellows: [jay, ronak], posts }));
  assert.deepEqual(ten.filter((x) => x.audience === "fellows").map((x) => x.creatorId), [2], "only Ronak");
  assert.equal(R.composeFellow(snap(at("2026-12-08", "10:20"), { fellows: [jay], posts }), "fellow-day", 30), null, "a queued email for them doesn't go");
  const ask = { key: "reply:x", kind: "reminder-request", status: "received", creatorId: null, scheduledFor: null, sentAt: null, createdAt: at("2026-12-08", "09:30").toISOString(), meta: { reportDate: "2026-12-07", creatorIds: [30, 2] } };
  assert.deepEqual(R.openAsks(snap(at("2026-12-08", "09:30"), { fellows: [jay, ronak], posts, log: [ask] })).map((a) => a.creatorId), [2], "not even on a \"send reminder\"");
  const wa = R.plan(snap(at("2026-12-08", "21:00"), { fellows: [jay, ronak], posts })).find((x) => x.kind === "wa-list");
  assert.doesNotMatch(wa.email.text, /Jay/);
  assert.deepEqual(R.missedTwice(snap(at("2026-12-09", "09:00"), { fellows: [jay, ronak], posts })).map((x) => x.fellow.name), ["Ronak"]);
  assert.equal(R.refill(snap(at("2026-12-08", "11:00"), { fellows: [jay], posts }), jay).why, "left out on the founder's request");
  // Still in the report, and still watched for replies.
  assert.match(R.plan(snap(at("2026-12-08", "09:00"), { fellows: [jay, ronak], posts })).find((x) => x.kind === "daily-report").email.text, /Jay Bhangade/);
  assert.ok(R.replyWatch(snap(at("2026-12-08", "09:00"), { fellows: [jay] })).length === 1);
});

test("the page names who is left out, and until when", () => {
  const v = R.buildView({ now: at("2026-12-08", "12:00"), s: snap(at("2026-12-08", "12:00"), { fellows: [fellow(30, "Jay Bhangade", { skip: true }), fellow(12, "Harsh Pratap", { skip: true, skipUntil: "2026-12-13" }), fellow(2, "Ronak")] }), log: [],
    settings: { mode: "live", testTo: "", startAt: null, updatedBy: null, updatedAt: null, lastTickAt: null, lastInboxAt: null, lastInboxError: null }, health: { sending: true, sender: "x", inbox: true, infoInbox: false, team: true } });
  assert.deepEqual(v.skipped, ["Jay Bhangade", "Harsh Pratap (until Sun 13 Dec)"]);
});

test("the queue (9 Dec 2026): a post missed and moved up still counts as missed on its day, once in each email", () => {
  const fellows = [fellow(1, "Ronak"), fellow(2, "Sara")];
  // Ronak missed Monday's post: it moved to Tuesday (its day today), and Tuesday's moved to Wednesday.
  const moved = post(1, 1, "2026-12-08", { missedFrom: ["2026-12-07"] });
  const pushed = post(2, 1, "2026-12-09");
  const sara = post(3, 2, "2026-12-07", { status: "posted", postUrl: "https://lnkd.in/s" });
  const s9 = snap(at("2026-12-08", "09:00"), { fellows, posts: [moved, pushed, sara] });
  const report = R.plan(s9).find((x) => x.kind === "daily-report");
  assert.match(report.email.text, /^1 of 2 fellows posted their Mon 7 Dec post/, "Monday's report still sees Ronak's miss");
  assert.match(report.email.text, /Not posted:\n- Ronak: "Post 1"/);
  // At 10 am the moved post is today's post: named once, with where it came from, and Monday counts as covered.
  const c = R.composeFellow(snap(at("2026-12-08", "10:00"), { fellows, posts: [moved, pushed] }), "fellow-day", 1);
  assert.equal(c.email.subject, "Your post for today");
  assert.match(c.email.text, /Your post for today, "Post 1", is ready/);
  assert.match(c.email.text, /It was planned for Monday and moved to today, since it wasn't up yet\./);
  assert.doesNotMatch(c.email.text, /isn't up yet either/, "not named twice");
  const old = R.composeFellow(snap(at("2026-12-09", "10:00"), { fellows, posts: [post(1, 1, "2026-12-09", { missedFrom: ["2026-11-24"] })] }), "fellow-day", 1);
  assert.match(old.email.text, /It was planned for Tue 24 Nov and moved to today/, "an older day is named by its date");
  assert.deepEqual(c.merged, ["2026-12-07"], "Monday's reminder is covered, so no second email");
  // Missed again on Tuesday: two misses, so the founder hears on Wednesday.
  const twice = post(1, 1, "2026-12-09", { missedFrom: ["2026-12-07", "2026-12-08"] });
  const wed = R.missedTwice(snap(at("2026-12-09", "09:00"), { fellows, posts: [twice] }));
  assert.deepEqual(wed.map((x) => [x.fellow.name, x.misses.map((m) => m.day)]), [["Ronak", ["2026-12-07", "2026-12-08"]]]);
  assert.match(R.composeMissedTwice(wed).text, /Ronak: 2 missed posts\n- Mon 7 Dec: "Post 1"\n- Tue 8 Dec: "Post 1"/);
  // Posted late on Wednesday: those misses still happened.
  assert.equal(R.missedTwice(snap(at("2026-12-10", "09:00"), { fellows, posts: [{ ...twice, status: "posted" }] })).length, 1);
});

test("the 9 am report lists who owes last week's numbers, by the reminders' rule, never anyone left out (9 Dec 2026)", () => {
  const up = (id, creatorId, day) => post(id, creatorId, day, { status: "posted", postedAt: at(day, "19:00").toISOString() });
  const fellows = [fellow(1, "Ronak", { uploads: ["2026-12-01"] }), fellow(2, "Sara", { uploads: ["2026-12-06"] }), fellow(3, "Mitra", { friend: true }), fellow(12, "Harsh", { skip: true, skipUntil: "2026-12-13" })];
  const posts = [up(1, 1, "2026-12-02"), up(2, 2, "2026-12-02"), up(3, 3, "2026-12-02"), up(4, 12, "2026-12-02"), post(5, 1, "2026-12-08"), post(6, 12, "2026-12-08")];
  const s = snap(at("2026-12-09", "09:00"), { fellows, posts });
  assert.deepEqual(R.numbersOverdue(s).map((x) => x.fellow.name), ["Ronak"], "Sara uploaded since Saturday; friends and paused fellows left out");
  const text = R.plan(s).find((x) => x.kind === "daily-report").email.text;
  assert.match(text, /Last week's LinkedIn numbers not in yet \(due Sunday, Sun 29 Nov to Sat 5 Dec\)\. They get a reminder every weekday until they upload:\n- Ronak/);
  assert.doesNotMatch(text.split("Last week's")[1].split("No post on")[0], /Harsh|Sara/);
  assert.match(text, /The 1 fellow who didn't post get a reminder email at 10 am today/, "Harsh isn't counted");
  assert.match(text, /No reminder to Harsh: left out on your request\./);
});

test("last week's numbers (8 Dec 2026): due Sunday; every weekday until they upload, a line in the post email or an email on its own", () => {
  // Week Sun 6 – Sat 12 Dec. Ronak posted in it and uploaded nothing; Sara uploaded on Sunday; Kartik didn't post.
  const ronak = fellow(1, "Ronak", { uploads: ["2026-12-01"] });
  const sara = fellow(2, "Sara", { uploads: ["2026-12-13"] });
  const kartik = fellow(3, "Kartik");
  const mitra = fellow(4, "Mitra", { friend: true });
  const up = (id, creatorId, day) => post(id, creatorId, day, { status: "posted", postedAt: at(day, "19:00").toISOString() });
  const posts = [up(1, 1, "2026-12-08"), up(2, 2, "2026-12-09"), up(3, 4, "2026-12-09"), post(4, 1, "2026-12-14"), post(5, 3, "2026-12-14")];
  const fellows = [ronak, sara, kartik, mitra];
  const mon = (t, log = []) => snap(at("2026-12-14", t), { fellows, posts, log });
  assert.deepEqual(fellows.map((f) => R.numbersDue(mon("10:00"), f)?.saturday ?? null), ["2026-12-12", null, null, null], "only Ronak: posted, nothing since Saturday; never a friend");
  assert.equal(R.numbersDue(snap(at("2026-12-13", "10:00"), { fellows, posts }), ronak), null, "not before Sunday's deadline has passed");
  // Ronak has a post today: the line rides in his 10 am email, and no separate email is planned.
  const ten = R.plan(mon("10:00"));
  assert.equal(ten.filter((x) => x.kind === "numbers-nudge").length, 0);
  const c = R.composeFellow(mon("10:00"), "fellow-day", 1);
  assert.match(c.email.text, /Also: your LinkedIn numbers for Sun 6 Dec to Sat 12 Dec aren't on your page yet\. They were due on Sunday\. Upload the file in the Numbers tab: https:\/\/studojo\.com\/fellowship-growth\/ronak-x\/numbers/);
  assert.equal(c.numbers, "2026-12-12");
  // No post today (he put it up before 10 am): the reminder goes on its own, every weekday until he uploads.
  const done = posts.map((p) => (p.id === 4 ? { ...p, status: "posted", postedAt: at("2026-12-14", "09:00").toISOString() } : p));
  const own = R.plan(snap(at("2026-12-14", "10:00"), { fellows, posts: done })).filter((x) => x.kind === "numbers-nudge");
  assert.deepEqual(own.map((x) => [x.creatorId, x.key]), [[1, "numbers:2026-12-14:1"]]);
  const e = R.composeNumbers(snap(at("2026-12-14", "10:05"), { fellows, posts: done }), 1);
  assert.equal(e.subject, "Upload last week's LinkedIn numbers");
  assert.match(e.text, /Your LinkedIn numbers for last week \(Sun 6 Dec to Sat 12 Dec\) aren't on your fellowship page yet\. They were due on Sunday\./);
  assert.match(e.text, /https:\/\/studojo\.com\/fellowship-growth\/ronak-x\/numbers/);
  const sent = { key: "numbers:2026-12-14:1", kind: "numbers-nudge", status: "sent", creatorId: 1, scheduledFor: null, sentAt: at("2026-12-14", "10:05").toISOString(), createdAt: at("2026-12-14", "10:00").toISOString(), meta: null };
  assert.equal(R.plan(snap(at("2026-12-14", "12:00"), { fellows, posts: done, log: [sent] })).filter((x) => x.kind === "numbers-nudge").length, 0, "once a day");
  assert.deepEqual(R.plan(snap(at("2026-12-15", "10:00"), { fellows, posts: done, log: [sent] })).filter((x) => x.kind === "numbers-nudge").map((x) => x.key), ["numbers:2026-12-15:1"], "and again the next day until he uploads");
  assert.equal(R.plan(snap(at("2026-12-19", "10:00"), { fellows, posts: done, log: [sent] })).filter((x) => x.kind === "numbers-nudge").length, 0, "not at the weekend, when the next file is asked for");
  // Uploaded since: nothing, and a queued one doesn't go.
  const uploaded = [{ ...ronak, uploads: ["2026-12-14"] }, sara, kartik];
  assert.equal(R.composeNumbers(snap(at("2026-12-14", "10:05"), { fellows: uploaded, posts: done }), 1), null);
  assert.doesNotMatch(R.composeFellow(snap(at("2026-12-14", "10:00"), { fellows: uploaded, posts }), "fellow-day", 1).email.text, /LinkedIn numbers/);
});

test("numbers missed 2 weeks: one email to the founder on Monday at 9 am, then again only after 2 more", () => {
  const ronak = fellow(1, "Ronak", { uploads: ["2026-11-29"] });
  const sara = fellow(2, "Sara", { uploads: ["2026-12-06"] });
  const up = (id, creatorId, day) => post(id, creatorId, day, { status: "posted", postedAt: at(day, "19:00").toISOString() });
  // Ronak posted in the weeks to 5 and 12 Dec and uploaded neither by its Sunday; Sara missed only the week to 12 Dec.
  const posts = [up(1, 1, "2026-12-02"), up(2, 1, "2026-12-09"), up(3, 2, "2026-12-02"), up(4, 2, "2026-12-09")];
  const s = snap(at("2026-12-14", "09:00"), { fellows: [ronak, sara], posts });
  assert.deepEqual(R.numbersTwice(s).map((x) => [x.fellow.name, x.weeks]), [["Ronak", ["2026-12-05", "2026-12-12"]]]);
  const p = R.plan(s).filter((x) => x.kind === "numbers-twice");
  assert.equal(p[0].to.email, PRANAV.email);
  assert.equal(p[0].email.subject, "Ronak hasn't uploaded numbers for 2 weeks");
  assert.match(p[0].email.text, /Ronak: 2 weeks\n- Sun 29 Nov to Sat 5 Dec\n- Sun 6 Dec to Sat 12 Dec/);
  assert.deepEqual(p[0].meta.misses, ["1:2026-12-05", "1:2026-12-12"]);
  const told = { key: "numbers2:2026-12-14", kind: "numbers-twice", status: "sent", creatorId: null, scheduledFor: null, sentAt: at("2026-12-14", "09:00").toISOString(), createdAt: at("2026-12-14", "09:00").toISOString(), meta: { misses: p[0].meta.misses } };
  assert.equal(R.numbersTwice(snap(at("2026-12-21", "09:00"), { fellows: [ronak, sara], posts, log: [told] })).length, 0, "not again for the same weeks");
  assert.equal(R.plan(snap(at("2026-12-15", "09:00"), { fellows: [ronak, sara], posts })).filter((x) => x.kind === "numbers-twice").length, 0, "Mondays only");
});

test("the 9 am report accounts for every active fellow: who had no post that day, and why (10 Dec 2026 audit)", () => {
  const fellows = [
    fellow(1, "Sara", { talkedAt: "2026-11-01T05:00:00Z", stories: 9 }),
    fellow(2, "Tanish", { talkedAt: "2026-12-09T05:00:00Z", stories: 5 }),
    fellow(3, "Eeshani", { talkedAt: "2026-12-09T05:00:00Z", stories: 2 }),
    fellow(4, "Aman", { onboardingMailAt: "2026-12-01T08:00:00Z" }),
    fellow(5, "Harsh", { skip: true, skipUntil: "2026-12-13" }),
    fellow(6, "Rochana", { talkedAt: "2026-11-01T05:00:00Z", stories: 4 }),
    fellow(7, "Divv", { friend: true, talkedAt: "2026-12-08T05:00:00Z", stories: 4 }),
  ];
  const posts = [post(1, 1, "2026-12-09", { status: "posted", postUrl: "https://lnkd.in/a" }), post(2, 6, "2026-12-11")];
  const r = R.plan(snap(at("2026-12-10", "09:00"), { fellows, posts })).find((x) => x.kind === "daily-report");
  assert.match(r.email.text, /^1 of 1 fellow posted their Wed 9 Dec post\.\n6 other fellows had no post that day \(who and why, at the end\)/);
  assert.match(r.email.text, /No post on Wed 9 Dec \(6 fellows\):/);
  assert.match(r.email.text, /Stories in, no posts written yet: Tanish \(5 stories\)/);
  assert.match(r.email.text, /under 3 stories so far: Eeshani \(2 stories\)/);
  assert.match(r.email.text, /Haven't started talking to their page: Aman \(onboarding email Tue 1 Dec\)/);
  assert.match(r.email.text, /Paused or left out: Harsh \(until Sun 13 Dec\)/);
  assert.match(r.email.text, /Next post on a later day: Rochana \(next Fri 11 Dec\)/);
  assert.match(r.email.text, /Friend of the team, no reminders: Divv \(4 stories, no posts written\)/, "named, never counted (12 Dec 2026)");
});

test("10 pm every day: Vanshika gets every story told since the last such email, and who still has nothing written (12 Dec 2026)", () => {
  const fellows = [
    fellow(1, "Tanish", { talkedAt: "2026-12-09T05:00:00Z", stories: 6 }),
    fellow(2, "Sara", { talkedAt: "2026-11-01T05:00:00Z", stories: 34 }),
    fellow(3, "Divv", { friend: true, talkedAt: "2026-12-08T05:00:00Z", stories: 4 }),
    fellow(4, "Ronak", { talkedAt: "2026-11-01T05:00:00Z", stories: 9 }),
  ];
  const story = (id, creatorId, at, text, prompt = null) => ({ id, creatorId, at, text, prompt });
  const long = "I ran the college fest's sponsorship desk. ".repeat(10);
  const stories = [
    story(1, 1, "2026-12-12T10:00:00Z", "My first internship was at a fintech in Pune.", "Tell us about your first internship"),
    story(2, 1, "2026-12-12T11:00:00Z", long),
    story(3, 2, "2026-12-12T12:00:00Z", "Winning Srushti Startup changed how I pitch."),
    story(4, 4, "2026-12-10T12:00:00Z", "An old story, already sent."),
  ];
  const posts = [post(1, 2, "2026-12-14"), post(2, 2, "2026-12-15"), post(3, 4, "2026-12-14")];
  const sent = { key: "stories-day:2026-12-11", kind: "stories-day", status: "sent", creatorId: null, scheduledFor: null, sentAt: at("2026-12-11", "22:00").toISOString(), createdAt: at("2026-12-11", "22:00").toISOString(), meta: null };
  const s = snap(at("2026-12-12", "22:00"), { fellows, posts, stories, log: [sent] });
  assert.equal(R.plan({ ...s, now: at("2026-12-12", "21:59") }).filter((x) => x.kind === "stories-day").length, 0, "not before 10 pm");
  assert.equal(R.plan({ ...s, now: at("2026-12-12", "10:00") }).filter((x) => x.kind === "stories-ready").length, 0, "the 10 am email is gone");
  const p = R.plan(s).filter((x) => x.kind === "stories-day");
  assert.equal(p.length, 1);
  assert.equal(p[0].to.email, VANSHIKA.email);
  assert.equal(p[0].email.subject, "New stories today: 2 fellows");
  const t = p[0].email.text;
  assert.match(t, /^2 fellows told their page 3 new stories today:/);
  assert.match(t, /Sara: 1 new \(34 in all\)\. 2 posts written ahead\.\n- Winning Srushti Startup changed how I pitch\./);
  assert.match(t, /Tanish: 2 new \(6 in all\)\. Nothing written for them to post next\.\n- Tell us about your first internship: My first internship was at a fintech in Pune\./);
  assert.match(t, /- I ran the college fest's sponsorship desk\. .{100,}…\n/, "a long story is cut short");
  assert.doesNotMatch(t, /old story|Ronak/, "only stories since the last email");
  assert.match(t, /Still waiting for posts \(stories in, nothing written\): Divv \(friend\)\./);
  assert.deepEqual(p[0].meta.storyIds, [3, 1, 2]);
  const quiet = R.plan(snap(at("2026-12-13", "22:00"), { fellows, posts, stories, log: [{ ...sent, key: "stories-day:2026-12-12", sentAt: at("2026-12-12", "22:00").toISOString() }] })).find((x) => x.kind === "stories-day");
  assert.equal(quiet.email, undefined);
  assert.equal(quiet.skip, "No new stories since the last email");
});

test("Saturday and Monday: fellows with no stories and nothing ever written are named once, not counted (10 Dec 2026)", () => {
  const fellows = [fellow(1, "Sara", { talkedAt: "2026-11-01T05:00:00Z" }), fellow(2, "Aman"), fellow(3, "Abhinav", { lastWrittenAt: "2026-12-07T05:00:00Z" })];
  const sat = R.plan(snap(at("2026-12-12", "10:00"), { fellows })).find((x) => x.kind === "sat-need");
  assert.match(sat.email.subject, /^2 fellows still need posts/);
  assert.match(sat.email.text, /- Abhinav: 5 more/, "no stories, but posts are written from their application");
  assert.doesNotMatch(sat.email.text, /- Aman/);
  assert.match(sat.email.text, /Not listed: Aman\. They haven't told their page any stories yet/);
  const mon = R.plan(snap(at("2026-12-14", "18:00"), { fellows })).find((x) => x.kind === "mon-deadline");
  assert.doesNotMatch(mon.email.text, /- Aman/);
  assert.match(mon.email.text, /Not listed: Aman\./);
});

test("10:30 pm: the founder hears whether Vanshika wrote what she was asked for (12 Dec 2026)", () => {
  const fellows = [
    fellow(1, "Sara", { talkedAt: "2026-11-01T05:00:00Z" }),
    fellow(2, "Ronak", { talkedAt: "2026-11-01T05:00:00Z", postsPerWeek: 2 }),
    fellow(3, "Aman"),
    fellow(4, "Tanish", { talkedAt: "2026-12-09T05:00:00Z", stories: 6 }),
    fellow(5, "Eeshani", { talkedAt: "2026-12-09T05:00:00Z", stories: 4 }),
  ];
  const log = (key, kind, when, meta = null) => ({ key, kind, status: "sent", creatorId: null, scheduledFor: null, sentAt: when, createdAt: when, meta });
  const later = at("2026-12-12", "15:00").toISOString(), before = at("2026-12-11", "15:00").toISOString();
  const posts = [
    post(1, 1, "2026-12-16", { createdAt: before }), // written before Saturday's email
    post(2, 1, "2026-12-17", { createdAt: later }), post(3, 1, "2026-12-18", { createdAt: later }),
    post(4, 2, "2026-12-16", { createdAt: before }), post(5, 2, "2026-12-21", { createdAt: before }),
    post(6, 4, "2026-12-16", { createdAt: later }),
    post(7, 4, "2026-12-14", { createdAt: before }), // Mon 14: last week's, not counted
  ];
  // The 12 Dec Saturday email went out under the old Monday week (its key says 14 Dec); the check still uses Wed 16.
  const s = snap(at("2026-12-12", "22:30"), {
    fellows, posts,
    log: [log("sat-need:2026-12-14", "sat-need", at("2026-12-12", "10:00").toISOString()), log("sat-need:2026-12-14:copy", "sat-need", at("2026-12-12", "10:00").toISOString()),
      log("stories-ready:2026-12-12", "stories-ready", at("2026-12-12", "10:52").toISOString(), { creatorIds: [4, 5] })],
  });
  assert.equal(R.plan({ ...s, now: at("2026-12-12", "22:29") }).filter((x) => x.kind === "vanshika-check").length, 0, "not before 10:30 pm");
  const p = R.plan(s).filter((x) => x.kind === "vanshika-check");
  assert.equal(p.length, 1);
  assert.equal(p[0].to.email, PRANAV.email);
  assert.equal(p[0].key, "vanshika-check:2026-12-12");
  const t = p[0].email.text;
  assert.equal(p[0].email.subject, "Vanshika's posts: 3 posts written so far, 11 to go by Mon 6 pm", "before the deadline");
  assert.match(t, /^Posts for Wed 16 Dec to Tue 22 Dec\. Vanshika's deadline is Mon 14 Dec at 6 pm\./);
  assert.match(t, /Written since Sat 12 Dec 10:00 am: 3 posts\n- Tanish: 1 \(now 1 of 5\)\n- Sara: 2 \(now 3 of 5\)/);
  assert.match(t, /Still missing: 11 posts for 3 fellows\n- Eeshani: 5 more \(0 of 5 written\)\n- Tanish: 4 more \(1 of 5 written\)\n- Sara: 2 more \(3 of 5 written\)/);
  assert.doesNotMatch(t, /- Ronak/, "Ronak's week was already written");
  assert.match(t, /Not counted \(no stories, nothing to write from\): Aman\./);
  assert.match(t, /This morning's stories email \(10:52 am\) named 2 fellows with stories in and nothing written for them\.\nWritten for since: Tanish \(1 post\)\.\nStill nothing written for: Eeshani\./);

  // Sunday night: Saturday's email is over a day old and there's no deadline yet, so nothing to check.
  const sun = R.plan({ ...s, now: at("2026-12-13", "22:30") }).find((x) => x.kind === "vanshika-check");
  assert.equal(sun.skip, "Vanshika wasn't asked for posts in the last day");

  // Monday night, after the 6 pm deadline: counted from Saturday 10 am.
  const monPosts = [...posts, post(8, 5, "2026-12-17", { createdAt: at("2026-12-14", "13:00").toISOString() })];
  const mon = R.plan({ ...s, posts: monPosts, now: at("2026-12-14", "22:30"), log: [...s.log, log("mon-deadline:2026-12-16", "mon-deadline", at("2026-12-14", "18:00").toISOString())] })
    .find((x) => x.kind === "vanshika-check");
  assert.equal(mon.email.subject, "Did Vanshika write the posts? 4 posts written, 10 still missing");
  assert.match(mon.email.text, /^Posts for Wed 16 Dec to Tue 22 Dec\. Vanshika's deadline was Mon 14 Dec at 6 pm\.\n\nWritten since Sat 12 Dec 10:00 am: 4 posts/);
  assert.match(mon.email.text, /- Eeshani: 1 \(now 1 of 5\)/);
  assert.doesNotMatch(mon.email.text, /stories email/, "this morning's stories email is over a day old");

  // Last night's 10 pm stories email counts; tonight's doesn't (it went half an hour ago).
  const tue = R.plan(snap(at("2026-12-15", "22:30"), { fellows, posts, log: [
    log("stories-day:2026-12-14", "stories-day", at("2026-12-14", "22:00").toISOString(), { storyIds: [1], waitingIds: [4, 5] }),
    log("stories-day:2026-12-15", "stories-day", at("2026-12-15", "22:00").toISOString(), { storyIds: [2], waitingIds: [5] }),
  ] })).find((x) => x.kind === "vanshika-check");
  assert.match(tue.email.text, /^Last night's stories email \(10:00 pm\) named 2 fellows/);
  assert.match(tue.email.subject, /2 still waiting for posts$/);

  // Nothing asked: nothing sent.
  const none = R.plan(snap(at("2026-12-16", "22:30"), { fellows, posts })).find((x) => x.kind === "vanshika-check");
  assert.equal(none.email, undefined);
  assert.equal(none.skip, "Vanshika wasn't asked for posts in the last day");
});
