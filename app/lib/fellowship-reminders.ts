// FELLOWSHIP REMINDERS (29 Nov 2026): the founder's own design, built as given. Pure: no database, no network, so
// scripts/fellowship-reminders.test.mjs can check every rule. The sending and the database are in
// fellowship-reminders.server.ts.
//
// For the founder and Vanshika (the team):
//  - A fellow sends their own version of a post for approval: both are emailed at once. If nobody has approved it
//    or kept the original 12 hours after Vanshika's email, the founder is emailed again.
//  - Safety net, every day at 10 am: posts due in the next 2 days that aren't approved yet (Vanshika).
//  - Saturday 10 am: the fellows who still need posts for next week, with counts (Vanshika only).
//  - Sunday 6 pm: the deadline for next week's posts, and anyone still missing (Vanshika only).
//  - 9 am after each posting day: who had a post due yesterday and who posted (the founder only). They reply
//    "send reminder" and the fellows who missed it are emailed.
//  - Sunday 6 pm: the one message for the fellows' WhatsApp group, for one of them to paste. WhatsApp lets no
//    system post into a group it didn't create.
//  - 9 pm on posting days: who still hasn't posted, with the WhatsApp message to send each of them by hand. The
//    founder: never through career-agent's WhatsApp number.
//  - A new fellow replies to the onboarding nudge below: the founder is emailed with their reply.
// For fellows: one email at 10 am on a posting day, only to those whose post isn't up, one at a time with 4 to 6
// minutes between any two. A friend of the team gets nothing (FRIEND_NOTE in fellowship.server.ts).
// Onboarding (1 Dec 2026): once a new fellow's onboarding email has gone (ugc_creators.onboarding_mail_at, set when
// it is sent), one email a day from the next day at 11 am until they start talking to their page (their first story
// in the Talk tab) or reply. The moment they reply, the daily emails stop and the founder is emailed.
// Out of stories (1 Dec 2026): a fellow who has talked to their page but stopped, so their posts have used up what
// they told it, gets a second sequence with its own wording, the same way: one email a day at 11 am until they tell
// their page a new story or reply. "Stopped" means all of: stories before; none new for STALE_DAYS; posts written for
// them since their last story; and fewer than a week's posts written ahead.
// Nothing is sent until the founder switches the page to Test (every email to the test address) or Live.

import { createHash } from "node:crypto";

export type Mode = "off" | "test" | "live";
export type Audience = "team" | "fellows";
export type Kind =
  | "approval" | "approval-12h" | "safety-net" | "sat-need" | "sun-deadline" | "sun-group" | "daily-report" | "wa-list"
  | "reminder-request" | "reply-ack" | "fellow-day" | "fellow-missed"
  | "onboard-nudge" | "onboard-reply" | "onboard-alert" | "refill-nudge" | "fellow-reply" | "missed-twice"
  | "numbers-nudge" | "numbers-twice" | "stories-ready" | "fellow-warning" | "stories-day" | "vanshika-check" | "mon-deadline" | "mon-group";

export interface Person { key: string; name: string; email: string }
/**
 * The founder and Vanshika. Their addresses live in the database (fellowship_reminder_settings), not here: this
 * repository is public.
 */
export interface Team { pranav: Person; vanshika: Person }
export const teamOf = (pranavEmail: string, vanshikaEmail: string): Team => ({
  pranav: { key: "pranav", name: "Pranav", email: pranavEmail },
  vanshika: { key: "vanshika", name: "Vanshika", email: vanshikaEmail },
});

// Fellow pages live on app.studojo.com (studojo.com/fellowship-growth/<slug> only redirects there), as studentLink in
// ugc-creators.server.ts.
export const PAGE_BASE = "https://app.studojo.com/fellowship-growth/";
export const CALENDAR_URL = "https://admin.studojo.com/fellowship-program/calendar";
/**
 * The inbox the server reads (studojo@gmail.com). Every fellow email and the founder's daily report reply here, so
 * no reply goes unseen: each fellow's reply is passed straight on to the founder (7 Dec 2026: two fellows' replies to
 * "Your post isn't up yet" sat unread in info@studojo.com, which nothing reads).
 */
export const INBOX = "studojo@gmail.com";
/** Team emails (approvals, Vanshika's reminders): a reply reaches the team. */
export const TEAM_REPLY_TO = "info@studojo.com";
/**
 * Any email a fellow sends us from this moment on reaches the founder (7 Dec 2026: "i need all the emails that get
 * replies to come to me"). Older ones were passed on by hand, so the first check doesn't flood the founder.
 */
export const REPLIES_FROM = "2026-12-07T00:00:00+05:30";
/** Missed posting days in this many days before the founder hears: 2 (7 Dec 2026: "after they miss posts 2 times i need to get a mail"). */
export const MISSES_TO_TELL = 2;
export const MISS_WINDOW_DAYS = 7;

/** Times of day, in minutes after midnight India time. */
export const AT = {
  report: 9 * 60, // 9 am
  fellowEmail: 10 * 60, // 10 am
  safetyNet: 10 * 60,
  saturday: 10 * 60,
  sunday: 18 * 60, // 6 pm (until 12 Dec 2026: Sunday's deadline; now Monday's, see `deadline`)
  deadline: 18 * 60, // 6 pm Monday: Vanshika's deadline for the Wednesday-to-Tuesday week
  whatsapp: 21 * 60, // 9 pm
  onboarding: 11 * 60, // 11 am, every day
  storiesDay: 22 * 60, // 10 pm, every day: the day's new stories, to Vanshika
  vanshikaCheck: 22 * 60 + 30, // 10:30 pm: did Vanshika write what she was asked for today, to the founder
} as const;
/** How long after its time a job still runs, if the server was down at the time. */
const LATE = { report: 180, fellowEmail: 480, safetyNet: 240, saturday: 240, sunday: 240, deadline: 240, whatsapp: 150, onboarding: 420, storiesDay: 110, vanshikaCheck: 85 } as const;
/** Minutes between any two fellow emails: a random gap in this range. */
export const GAP = { min: 4, max: 6 } as const;
/** Days without a new story before a fellow who used to talk counts as stopped. */
export const STALE_DAYS = 7;
/** Hours after Vanshika's approval email before the founder hears again. */
export const ESCALATE_HOURS = 12;

// ---------------------------------------------------------------- India time (UTC+5:30, no daylight saving)
const IST_MS = 330 * 60000;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const DOWS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOWL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function ist(now: Date): { date: string; dow: number; minutes: number } {
  const d = new Date(now.getTime() + IST_MS);
  return { date: d.toISOString().slice(0, 10), dow: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
/** The moment `minutes` after midnight India time on `date`. */
export const istAt = (date: string, minutes: number) => new Date(Date.parse(`${date}T00:00:00Z`) - IST_MS + minutes * 60000);
export function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const dowOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
/** "Mon 30 Nov" */
export function dayLabel(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  return `${DOWS[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}
/** "Monday 30 November"-style, short month: "Monday 30 Nov" */
const longDay = (date: string) => { const d = new Date(`${date}T00:00:00Z`); return `${DOWL[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };
/** "10:05 am" India time */
export function timeLabel(t: Date | string) {
  const d = new Date(new Date(t).getTime() + IST_MS);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
export const isPostingDay = (date: string, postingDays: string[]) => postingDays.includes(DOWS[dowOf(date)]);
/** The Monday that starts next week: Saturday gives the Monday after it, Sunday gives tomorrow. */
export function nextMonday(today: string) {
  const dow = dowOf(today);
  return addDays(today, dow === 0 ? 1 : 8 - dow);
}
/**
 * The Wednesday that starts the next week Vanshika writes for. The programme's week runs Wednesday to Tuesday, and she
 * writes on Monday for the week that starts that Wednesday (12 Dec 2026: the founder chose to match the emails to it).
 * Saturday, Sunday and Monday all give the coming Wednesday.
 */
export const nextWriteWeek = (today: string) => addDays(today, (3 - dowOf(today) + 7) % 7 || 7);
/** Saturday 10 am before the week starting `start`: when Vanshika is first asked for it. */
const askedFrom = (start: string) => istAt(addDays(start, -((dowOf(start) + 1) % 7 || 7)), AT.saturday).toISOString();

// ---------------------------------------------------------------- the data a tick sees
export interface FellowRow {
  id: number; name: string; email: string | null; whatsapp: string | null; slug: string | null;
  /** A friend of the team, not a fellow: no reminders. */
  friend: boolean;
  /**
   * Left out of reminders on the founder's request (8 Dec 2026): no fellow emails, not on the 9 pm WhatsApp list or
   * in the 2-missed-posts email. Still in the 9 am report, and their emails still reach the founder.
   */
  skip?: boolean;
  /** When the skip is only for a while: the last day left out (India time). */
  skipUntil?: string | null;
  /**
   * The last day of a skip-until, even one that has ended (the founder's settings keep it). Days up to it were paused,
   * so a post not up on them is not a miss (12 Dec 2026 audit: a fellow back from a pause was emailed about the day
   * before). Only the end is known, so every day on or before it counts as paused.
   */
  pausedThrough?: string | null;
  /** Their own plan's posts a week, or the programme's. */
  postsPerWeek: number;
  /** When their onboarding email went (the nudges start the next day), or null. */
  onboardingMailAt: string | null;
  /** Their first story in the Talk tab of their page, or null: they haven't started talking to it. */
  talkedAt: string | null;
  /** Their latest story, or null. */
  lastStoryAt: string | null;
  /** How many stories they've told their page. */
  stories?: number;
  /** When the team last wrote a post or draft for them, or null. */
  lastWrittenAt: string | null;
  /** Days (India time) their LinkedIn analytics file came in, the last 45 days. */
  uploads?: string[];
}
export interface PostRow {
  id: number; creatorId: number; title: string; due: string;
  /** ready, posted, blocked or retired (only ready and posted count: see `counts`) */
  status: string;
  postUrl: string | null; rewriteBody: string | null; rewriteAt: string | null;
  kind?: string;
  /**
   * Days it was missed and moved up the queue (fellowship-queue.ts), oldest first: only moves the queue wrote down as
   * "missed". A move for a paused fellow ("paused") or for a post waiting on the team ("waiting") is not a miss.
   */
  missedFrom?: string[];
  postedAt?: string | null;
  impressions?: number | null;
  /** When the team wrote it. */
  createdAt?: string | null;
}
export interface DraftRow { id: number; creatorId: number; title: string; due: string; status: string; createdAt?: string | null }
/** An email that went: sent, or written down in Preview as if sent. */
export const WENT = (status: string) => status === "sent" || status === "preview";
const FELLOW_KINDS: Kind[] = ["fellow-day", "fellow-missed", "onboard-nudge", "refill-nudge", "numbers-nudge", "fellow-warning"];
export interface LogRow {
  key: string; kind: Kind; status: string; creatorId: number | null;
  scheduledFor: string | null; sentAt: string | null; createdAt: string; meta: Record<string, unknown> | null;
  /** Only for a team-written warning still waiting to go (its text is in the row). */
  subject?: string | null; body?: string | null;
}
/** A story a fellow told their page (the Talk tab). */
export interface StoryRow { id: number; creatorId: number; at: string; prompt: string | null; text: string }
export interface Snapshot {
  now: Date;
  team: Team;
  postingDays: string[];
  /** Active fellows only (friends included, marked). */
  fellows: FellowRow[];
  posts: PostRow[];
  drafts: DraftRow[];
  log: LogRow[];
  /** Active fellows' stories from the last week. */
  stories?: StoryRow[];
}

/**
 * The name to greet a fellow by: "ASHA RAO" and "asha rao" both give "Asha". Initials ("K. Priya" gives
 * "Priya"), titles and emoji are skipped; with nothing left, "there" ("Hi there,").
 */
export const firstName = (name: string) => {
  const words = String(name ?? "").trim().split(/[\s.]+/)
    .map((w) => w.replace(/^[^\p{L}]+/u, "").replace(/[^\p{L}\p{M}'’-]+$/u, "").replace(/[-'’]+$/u, ""))
    .filter((w) => (w.match(/\p{L}/gu) ?? []).length >= 2 && !/^(dr|mr|mrs|ms|miss|prof)$/i.test(w));
  const w = words[0];
  if (!w) return "there";
  return (w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w);
};
export const pageUrl = (f: { slug: string | null }) => (f.slug ? PAGE_BASE + f.slug : null);
const isUp = (p: PostRow) => p.status === "posted";
/**
 * A post that counts at all: waiting to go up ("ready") or up ("posted"). Never one on hold ("blocked") or one the
 * queue retired from an old backlog ("retired", 12 Dec 2026): those are never due, missed, written ahead or named.
 */
const counts = (p: PostRow) => p.status === "ready" || p.status === "posted";
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
/** "a", "a and b", "a, b and c" */
const andList = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * A fellow's own version of the post waits for the team: the post is locked on their page until one of you approves
 * it or keeps the original, so it can't be posted, and not being up is never their miss.
 */
export const locked = (p: PostRow) => !!(p.rewriteBody && p.rewriteAt) && !isUp(p);
/** A fellow was paused (left out) on `date`: left out now, or the day is on or before the end of a pause. */
export const pausedOn = (f: FellowRow, date: string) => !!f.skip || (!!f.pausedThrough && date <= f.pausedThrough);
/** The days a post was due, oldest first: each day it was missed and moved from, then its day now. */
const dueDays = (p: PostRow) => [...new Set([...(p.missedFrom ?? []), p.due])].sort();
/**
 * When a day's posting is judged: 9 am the next day, when the founder's report about it goes. The report and the
 * 2-missed email both judge by it, so they never disagree (12 Dec 2026 audit: a post moved after midnight and posted
 * before 9 am showed as posted in the report and as missed in the alert).
 */
export const cutoffOf = (date: string) => istAt(addDays(date, 1), AT.report).toISOString();
/**
 * Up by `date`'s cutoff. A post marked posted with no time (from before posted_at was kept) counts as up, except on a
 * day the queue moved it from, which it can only have left because it wasn't up.
 */
const upBy = (p: PostRow, date: string) =>
  isUp(p) && (p.postedAt ? Date.parse(p.postedAt) <= Date.parse(cutoffOf(date)) : !(p.missedFrom ?? []).includes(date));
/**
 * A post was due on `date`: it's due then, or it was missed that day and moved up the queue since. A post already up
 * by the cutoff of an earlier day it was due is that day's post, never the next day's too.
 */
export const wasDueOn = (p: PostRow, date: string) => {
  const days = dueDays(p);
  return days.includes(date) && !days.some((d) => d < date && upBy(p, d));
};
/** Fellows (not friends) with a post due on `date`, each with that day's posts. */
export function dueOn(s: Snapshot, date: string) {
  return s.fellows.filter((f) => !f.friend).map((f) => ({ fellow: f, posts: s.posts.filter((p) => p.creatorId === f.id && wasDueOn(p, date) && counts(p)) }))
    .filter((x) => x.posts.length > 0);
}
/**
 * Of those, the ones with a post on `date` that isn't up now: never a post locked for the team's approval, and never
 * a day the fellow was paused (those aren't misses).
 */
export function notPostedOn(s: Snapshot, date: string) {
  return dueOn(s, date).filter((x) => !pausedOn(x.fellow, date)).map((x) => ({ ...x, posts: x.posts.filter((p) => !isUp(p) && !locked(p)) })).filter((x) => x.posts.length > 0);
}
/** Stories in before the team can write a fellow's posts (their onboarding email asks for 3). */
export const STORIES_TO_WRITE = 3;
/** Posts and drafts written for a fellow that are due `from` or later and not up yet. */
const aheadOf = (s: Snapshot, f: FellowRow, from: string) =>
  s.posts.filter((p) => p.creatorId === f.id && p.due >= from && !isUp(p) && counts(p)).length + s.drafts.filter((d) => d.creatorId === f.id && d.due >= from).length;

/**
 * Fellows with no post on `date`, and why, so the report accounts for every active fellow (10 Dec 2026 audit: "5 of
 * 14" left 16 fellows unmentioned). Paused fellows whose post wasn't up are here too: a paused day is no miss.
 */
export type IdleGroup = "ready" | "few" | "silent" | "paused" | "later" | "friend";
export interface Idle { fellow: FellowRow; group: IdleGroup; note: string }
/**
 * Everything the 9 am report says about `date`, judged at the day's cutoff (cutoffOf), the same way as the 2-missed
 * email (missedTwice):
 * - posted / missed: fellows counted, "X of N posted". A missed post carried from an earlier day says so.
 * - waiting: posts locked while their own version waits for the team; not counted, not missed.
 * - idle: every other fellow (not friends), and why; friends are named apart, never counted (12 Dec 2026 audit).
 */
export function reportOn(s: Snapshot, date: string) {
  const posted: { fellow: FellowRow; posts: PostRow[] }[] = [];
  const missed: { fellow: FellowRow; posts: { post: PostRow; since: string | null }[] }[] = [];
  const waiting: { fellow: FellowRow; posts: PostRow[] }[] = [];
  const idle: Idle[] = [];
  const friends: Idle[] = [];
  for (const f of s.fellows) {
    const ps = s.posts.filter((p) => p.creatorId === f.id && counts(p) && wasDueOn(p, date));
    const up = ps.filter((p) => upBy(p, date));
    const held = ps.filter((p) => !upBy(p, date) && locked(p));
    const miss = ps.filter((p) => !upBy(p, date) && !locked(p));
    const titles = (xs: PostRow[]) => xs.map((p) => `"${p.title}"`).join(", ");
    if (f.friend) {
      const note = !ps.length ? idleOf(s, f, date).note : miss.length ? `post not up: ${titles(miss)}` : held.length && !up.length ? `own version waiting for approval: ${titles(held)}` : "posted";
      friends.push({ fellow: f, group: "friend", note });
      continue;
    }
    if (!ps.length) { idle.push(idleOf(s, f, date)); continue; }
    if (held.length) waiting.push({ fellow: f, posts: held });
    if (pausedOn(f, date)) {
      if (up.length) posted.push({ fellow: f, posts: up });
      else idle.push({ fellow: f, group: "paused", note: `${pauseNote(f)}${miss.length ? `, ${titles(miss)} not up` : ""}` });
      continue;
    }
    if (miss.length) missed.push({ fellow: f, posts: miss.map((p) => ({ post: p, since: dueDays(p).find((d) => d < date && wasDueOn(p, d) && !upBy(p, d)) ?? null })) });
    else if (up.length) posted.push({ fellow: f, posts: up });
  }
  const byName = (a: { fellow: FellowRow }, b: { fellow: FellowRow }) => a.fellow.name.localeCompare(b.fellow.name);
  return { posted: posted.sort(byName), missed: missed.sort(byName), waiting: waiting.sort(byName), idle: idle.sort(byName), friends: friends.sort(byName) };
}
const pauseNote = (f: FellowRow) => (f.skipUntil ? `until ${dayLabel(f.skipUntil)}` : f.skip ? "left out on your request" : f.pausedThrough ? `paused until ${dayLabel(f.pausedThrough)}` : "paused");
/** Why a fellow had no post on `date`. Drafts count as written: a draft waiting for approval is a post on its way. */
function idleOf(s: Snapshot, f: FellowRow, date: string): Idle {
  const nextPost = s.posts.filter((p) => p.creatorId === f.id && p.due > date && !isUp(p) && counts(p)).map((p) => p.due).sort()[0];
  const nextDraft = s.drafts.filter((d) => d.creatorId === f.id && d.due > date).map((d) => d.due).sort()[0];
  const next = [nextPost, nextDraft].filter(Boolean).sort()[0] as string | undefined;
  const nextNote = next ? `${dayLabel(next)}${next !== nextPost ? ", not approved yet" : ""}` : "";
  const stories = f.stories ?? (f.talkedAt ? STORIES_TO_WRITE : 0);
  // A friend of the team gets no reminders and isn't counted, but is still named (12 Dec 2026: "I want to see this").
  if (f.friend) return { fellow: f, group: "friend", note: next ? `next post ${nextNote}` : stories ? `${plural(stories, "story", "stories")}, no posts written` : "no stories yet" };
  if (pausedOn(f, date)) return { fellow: f, group: "paused", note: pauseNote(f) };
  if (!f.talkedAt) return { fellow: f, group: "silent", note: f.onboardingMailAt ? `onboarding email ${dayLabel(ist(new Date(f.onboardingMailAt)).date)}` : "no onboarding email yet" };
  if (next) return { fellow: f, group: "later", note: `next ${nextNote}` };
  if (stories < STORIES_TO_WRITE) return { fellow: f, group: "few", note: plural(stories, "story", "stories") };
  return { fellow: f, group: "ready", note: plural(stories, "story", "stories") };
}
/** Fellows with no post on `date`, and friends, with why. */
export function noPostOn(s: Snapshot, date: string): Idle[] {
  const r = reportOn(s, date);
  return [...r.idle, ...r.friends].sort((a, b) => a.fellow.name.localeCompare(b.fellow.name));
}

/**
 * Fellows whose stories are in but who have nothing written ahead: Vanshika's to write, the day it happens rather
 * than on Saturday (10 Dec 2026). `isNew`: not in an earlier email of this kind, or written for since.
 */
export function readyForPosts(s: Snapshot, today: string) {
  return s.fellows.filter((f) => !f.skip && (f.stories ?? 0) >= STORIES_TO_WRITE && aheadOf(s, f, today) === 0).map((f) => {
    const told = s.log.filter((l) => l.kind === "stories-ready" && WENT(l.status) && Array.isArray(l.meta?.creatorIds) && (l.meta!.creatorIds as unknown[]).map(Number).includes(f.id))
      .map((l) => l.sentAt ?? l.createdAt).sort().pop();
    return { fellow: f, isNew: !told || (!!f.lastWrittenAt && f.lastWrittenAt > told) };
  }).sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.fellow.name.localeCompare(b.fellow.name));
}

/** Stories told since the last end-of-day email went (or in the last 24 hours), by fellow. */
export function newStories(s: Snapshot) {
  const last = s.log.filter((l) => l.kind === "stories-day" && WENT(l.status)).map((l) => l.sentAt ?? l.createdAt).sort().pop();
  const from = last ?? new Date(s.now.getTime() - 24 * 3600000).toISOString();
  const nowIso = s.now.toISOString();
  return s.fellows.map((f) => ({ fellow: f, stories: (s.stories ?? []).filter((t) => t.creatorId === f.id && t.at > from && t.at <= nowIso).sort((a, b) => a.at.localeCompare(b.at)) }))
    .filter((x) => x.stories.length > 0).sort((a, b) => a.fellow.name.localeCompare(b.fellow.name));
}

/** Posts and drafts the team wrote for a fellow after `since`. */
const writtenSince = (s: Snapshot, f: FellowRow, since: string) =>
  s.posts.filter((p) => p.creatorId === f.id && p.status !== "retired" && (p.createdAt ?? "") > since).length + s.drafts.filter((d) => d.creatorId === f.id && (d.createdAt ?? "") > since).length;
/**
 * What Vanshika was asked to write and what she has written since, for the founder at 10:30 pm. Two asks count:
 * - the Saturday list or Monday deadline sent in the last day: that week's needs recounted now, and what she wrote
 *   since Saturday 10 am;
 * - the fellows last night's stories email (or this morning's one-off stories email) named with nothing written.
 * Null when she wasn't asked for anything.
 */
export function writingCheck(s: Snapshot) {
  const nowIso = s.now.toISOString(), dayAgo = new Date(s.now.getTime() - 24 * 3600000).toISOString();
  const yesterday = addDays(ist(s.now).date, -1);
  const at = (l: LogRow) => l.sentAt ?? l.createdAt;
  const toHer = (l: LogRow) => !l.key.endsWith(":copy") && WENT(l.status) && at(l) <= nowIso;
  const byTime = (a: LogRow, b: LogRow) => at(a).localeCompare(at(b));
  const isAsk = (l: LogRow) => (l.kind === "sat-need" || l.kind === "sun-deadline" || l.kind === "mon-deadline") && toHer(l);
  const latest = s.log.filter((l) => isAsk(l) && at(l) >= dayAgo).sort(byTime).pop();
  let week: null | { since: string; due: boolean; start: string; rows: { fellow: FellowRow; wrote: number; missing: number; written: number; expected: number }[]; silent: FellowRow[] } = null;
  if (latest) {
    // The week she's writing for now, counted from Saturday 10 am (so the 12 Dec email, sent for a Monday week, still
    // gives this week's Wednesday).
    const start = nextWriteWeek(ist(new Date(at(latest))).date), since = askedFrom(start);
    const needs = weekNeeds(s, start);
    const rows = needs.filter((n) => !noMaterial(s, n.fellow)).map((n) => ({ fellow: n.fellow, wrote: writtenSince(s, n.fellow, since), missing: n.missing, written: n.written, expected: n.expected }))
      .filter((r) => r.missing > 0 || r.wrote > 0);
    week = { since, due: latest.kind !== "sat-need", start, rows, silent: silentOf(s, needs) };
  }
  const ids = (l: LogRow, k: string) => (Array.isArray(l.meta?.[k]) ? (l.meta![k] as unknown[]).map(Number) : []);
  const told = s.log.filter((l) => toHer(l) && ((l.kind === "stories-day" && l.key === `stories-day:${yesterday}` && ids(l, "waitingIds").length)
    || (l.kind === "stories-ready" && at(l) >= dayAgo && ids(l, "creatorIds").length))).sort(byTime)[0];
  const byId = new Map(s.fellows.map((f) => [f.id, f]));
  const waiting = told ? ids(told, told.kind === "stories-day" ? "waitingIds" : "creatorIds").map((id) => byId.get(id)).filter((f): f is FellowRow => !!f)
    .map((f) => ({ fellow: f, wrote: writtenSince(s, f, at(told)) })) : [];
  if (!week && !waiting.length) return null;
  return { week, storiesAt: told ? at(told) : null, storiesKind: told?.kind ?? null, waiting };
}

/** Each active fellow's posts written for the week starting `monday` (approved or waiting for review) against their plan. */
export function weekNeeds(s: Snapshot, monday: string) {
  const end = addDays(monday, 6);
  return s.fellows.map((f) => {
    const inWeek = (d: string) => d >= monday && d <= end;
    const written = s.posts.filter((p) => p.creatorId === f.id && inWeek(p.due) && counts(p)).length
      + s.drafts.filter((d) => d.creatorId === f.id && inWeek(d.due)).length;
    return { fellow: f, written, expected: f.postsPerWeek, missing: Math.max(0, f.postsPerWeek - written) };
  }).sort((a, b) => b.missing - a.missing || a.fellow.name.localeCompare(b.fellow.name));
}
/** Drafts due today or in the next 2 days that nobody has approved. */
export function atRisk(s: Snapshot, today: string) {
  const until = addDays(today, 2);
  const byId = new Map(s.fellows.map((f) => [f.id, f]));
  return s.drafts.filter((d) => d.due >= today && d.due <= until && byId.has(d.creatorId))
    .map((d) => ({ draft: d, fellow: byId.get(d.creatorId)! }))
    .sort((a, b) => a.draft.due.localeCompare(b.draft.due) || a.fellow.name.localeCompare(b.fellow.name));
}
/** Posts holding a fellow's own version that waits for the team. */
export function pendingVersions(s: Snapshot) {
  const byId = new Map(s.fellows.map((f) => [f.id, f]));
  return s.posts.filter((p) => p.rewriteBody && p.rewriteAt && p.status !== "retired" && byId.has(p.creatorId)).map((p) => ({ post: p, fellow: byId.get(p.creatorId)! }));
}
export const versionKey = (p: PostRow) => `approval:${p.id}:${Date.parse(p.rewriteAt ?? "")}`;

// ---------------------------------------------------------------- onboarding
/** Which sequence a reply answered (each reply the inbox read is a log row; older rows without it count for both). */
const answered = (l: LogRow, which: "onboard" | "refill") => l.kind === "onboard-reply" && (l.meta?.which == null || l.meta.which === which);
/** Their replies to the onboarding emails since the onboarding email. */
const repliesOf = (s: Snapshot, f: FellowRow) => s.log.filter((l) => answered(l, "onboard") && l.creatorId === f.id && f.onboardingMailAt && l.createdAt >= f.onboardingMailAt);
/**
 * Whether a fellow still gets the daily "talk to your dashboard" email, and which day this would be: after their
 * onboarding email, until their first story or their first reply.
 */
export function onboarding(s: Snapshot, f: FellowRow): { active: boolean; day: number; why: string } {
  const nudges = s.log.filter((l) => l.kind === "onboard-nudge" && l.creatorId === f.id && (WENT(l.status) || l.status === "merged") && f.onboardingMailAt && l.createdAt >= f.onboardingMailAt).length;
  const why = f.friend ? "a friend of the team" : f.skip ? "left out on the founder's request" : !f.email ? "no email on file" : !f.onboardingMailAt ? "no onboarding email yet" : f.talkedAt ? "talking to their page" : repliesOf(s, f).length ? "replied" : "";
  return { active: !why, day: nudges + 1, why: why || "waiting for them to start" };
}
export type ReplyWhich = "onboard" | "refill" | "other";
/**
 * Fellows whose email the inboxes watch, so everything they send us reaches the founder: every fellow with an email
 * address. Onboarding and out-of-stories replies count from the start of that sequence (and stop it); any other email
 * counts from REPLIES_FROM, at most 14 days back.
 */
export function replyWatch(s: Snapshot) {
  const since = s.now.getTime() - 14 * 86400000;
  const nudged = (f: FellowRow, kind: Kind) => s.log.some((l) => l.kind === kind && l.creatorId === f.id && Date.parse(l.sentAt ?? l.createdAt) > since);
  const floor = new Date(Math.max(since, Date.parse(REPLIES_FROM))).toISOString();
  const out: { id: number; name: string; email: string; since: string; which: ReplyWhich }[] = [];
  for (const f of s.fellows) {
    if (!f.email) continue;
    if (f.onboardingMailAt && !f.talkedAt && (onboarding(s, f).active || nudged(f, "onboard-nudge"))) out.push({ id: f.id, name: f.name, email: f.email, since: f.onboardingMailAt, which: "onboard" });
    else if (f.lastStoryAt && (refill(s, f).active || nudged(f, "refill-nudge"))) out.push({ id: f.id, name: f.name, email: f.email, since: f.lastStoryAt, which: "refill" });
    else out.push({ id: f.id, name: f.name, email: f.email, since: floor, which: "other" });
  }
  return out;
}
const TALK_LINE = "Open your page, go to the Talk tab and tell it a few stories about your work, your college or your internships. Your posts are written from what you tell it, so nothing can be written for you until you do.";
/**
 * The same ask when a post is already written for them (a Studojo post needs no stories): never "nothing can be
 * written for you" in an email that says a post is ready (12 Dec 2026 audit).
 */
const TALK_LINE_WRITTEN = "Open your page, go to the Talk tab and tell it a few stories about your work, your college or your internships. Your next posts are written from what you tell it.";
const talkLine = (s: Snapshot, f: FellowRow, hasPost: boolean) => (hasPost || aheadOf(s, f, ist(s.now).date) > 0 ? TALK_LINE_WRITTEN : TALK_LINE);
export const ONBOARD_SUBJECT = "Start talking to your fellowship page";
/** The onboarding nudge as it goes out, with anything else due for them today folded in. Null once it isn't needed. */
export function composeOnboard(s: Snapshot, creatorId: number): Email | null {
  return composeFellowMail(s, "onboard-nudge", creatorId)?.email ?? null;
}
/** A fellow's reply, passed on to the founder. Replying to it answers the fellow. */
/**
 * A fellow's email, passed on to the founder. `which`: the email of ours it answers (replyWhich), for the label.
 * `stopped`: the daily emails it stopped (replyStops); by default the sequence it answers.
 */
export function composeOnboardAlert(f: { name: string }, reply: string, which: ReplyWhich = "onboard", subject?: string | null, stopped: "onboard" | "refill" | null = which === "other" ? null : which): Email {
  const theirs = (subject ?? "").replace(/^\s*((re|fwd?)\s*:\s*)+/i, "").trim();
  const isReply = /^\s*re\s*:/i.test(subject ?? "");
  const body = ["", reply.trim() ? `"${reply.trim()}"` : "(an empty email)", ""];
  if (which === "other") {
    const head = isReply ? `${f.name} replied to "${theirs}"` : theirs ? `${f.name} emailed us: "${theirs}"` : `${f.name} emailed us`;
    // A new fellow's email of any kind stops their onboarding emails (the founder's rule: they usually answer the
    // onboarding email itself, which this system didn't send).
    const stop = stopped === "onboard" ? "Their daily reminders to start talking to their fellowship page have stopped. " : stopped === "refill" ? "Their daily reminders to tell their page new stories have stopped. " : "";
    return { subject: head, text: [`${head}:`, ...body, `${stop}Reply to this email to answer them.`].join("\n") };
  }
  const what = which === "refill" ? "the new stories reminder" : "the dashboard reminder";
  const about = which === "refill" ? "the reminder to tell their fellowship page new stories" : "the reminder to start talking to their fellowship page";
  // The reminder rode in another email that day (a post email, say): name the email they actually answered.
  const own = which === "refill" ? REFILL_SUBJECT : ONBOARD_SUBJECT;
  const inside = isReply && theirs && normSubject(theirs) !== normSubject(own) ? theirs : "";
  return {
    subject: inside ? `${f.name} replied to "${inside}" (with ${what})` : `${f.name} replied to ${what}`,
    // An old reminder answered after its sequence ended stops nothing, and says so by saying nothing.
    text: [inside ? `${f.name} replied to "${inside}", which had ${about} in it:` : `${f.name} replied to ${about}:`, ...body, `${stopped ? "The daily reminders to them have stopped. " : ""}Reply to this email to answer them.`].join("\n"),
  };
}

// ---------------------------------------------------------------- out of stories
/** Posts and drafts written for a fellow, due from today through the next 6 days. */
export const writtenAhead = (s: Snapshot, f: FellowRow) => {
  const today = ist(s.now).date, end = addDays(today, 6);
  return s.posts.filter((p) => p.creatorId === f.id && p.due >= today && p.due <= end && p.status === "ready").length
    + s.drafts.filter((d) => d.creatorId === f.id && d.due >= today && d.due <= end).length;
};
/**
 * Whether a fellow who used to talk to their page has stopped, so the second sequence goes: stories before, none
 * new for STALE_DAYS, posts written since their last story, fewer than a week's posts ahead, and no reply since
 * their last story. A new story ends it (and starts the clock again).
 */
export function refill(s: Snapshot, f: FellowRow): { active: boolean; day: number; why: string } {
  const last = f.lastStoryAt;
  const nudges = s.log.filter((l) => l.kind === "refill-nudge" && l.creatorId === f.id && (WENT(l.status) || l.status === "merged") && last && l.createdAt > last).length;
  const replied = last && s.log.some((l) => answered(l, "refill") && l.creatorId === f.id && l.createdAt > last);
  const why = f.friend ? "a friend of the team" : f.skip ? "left out on the founder's request" : !f.email ? "no email on file" : !last ? "hasn't talked to their page yet"
    : s.now.getTime() - Date.parse(last) < STALE_DAYS * 86400000 ? "told their page a story in the last week"
    : !(f.lastWrittenAt && f.lastWrittenAt > last) ? "no posts written since their last story"
    : writtenAhead(s, f) >= f.postsPerWeek ? "a week's posts are written ahead" : replied ? "replied" : "";
  return { active: !why, day: nudges + 1, why: why || "out of stories" };
}
const REFILL_LINE = "Open your page, go to the Talk tab and tell it a few new stories: something from this week, a project, an internship, a conversation that stuck with you.";
export const REFILL_SUBJECT = "Your posts need new stories";
/** The out-of-stories nudge as it goes out, with anything else due for them today folded in. */
export function composeRefill(s: Snapshot, creatorId: number): Email | null {
  return composeFellowMail(s, "refill-nudge", creatorId)?.email ?? null;
}

// ---------------------------------------------------------------- what to send now
export interface Email { subject: string; text: string }
export interface Planned {
  key: string; kind: Kind; audience: Audience; to: Person;
  creatorId?: number; postId?: number;
  /** A team email is sent in the same tick; a fellow email waits in the queue until this time. */
  scheduledFor?: Date;
  /** Set when there is nothing to send this time (the page still shows the check ran). */
  skip?: string;
  email?: Email;
  meta?: Record<string, unknown>;
  /** Where a reply goes, when not the usual address for its kind. */
  replyTo?: string;
}
const inWindow = (minutes: number, start: number, late: number) => minutes >= start && minutes < start + late;

/**
 * Everything due at `s.now` that the log doesn't already hold. Team emails come with their text; fellow emails come
 * as queue entries, spaced 4 to 6 minutes apart after the last fellow email already queued or sent. Their text is
 * written when they go out (composeFellow), so a fellow who posts in the meantime gets nothing.
 */
export function plan(s: Snapshot, rand: () => number = Math.random): Planned[] {
  const { date: today, dow, minutes } = ist(s.now);
  const { pranav: PRANAV, vanshika: VANSHIKA } = s.team;
  const have = new Set(s.log.map((l) => l.key));
  const out: Planned[] = [];
  const add = (p: Planned) => { if (!have.has(p.key)) { have.add(p.key); out.push(p); } };
  const byId = new Map(s.fellows.map((f) => [f.id, f]));

  // A fellow's own version: both of you at once; the founder again after 12 hours with no action.
  for (const { post, fellow } of pendingVersions(s)) {
    const k = versionKey(post);
    for (const who of [PRANAV, VANSHIKA]) add({ key: `${k}:${who.key}`, kind: "approval", audience: "team", to: who, creatorId: fellow.id, postId: post.id, email: composeApproval(fellow, post) });
    const first = s.log.find((l) => l.key === `${k}:${VANSHIKA.key}` && WENT(l.status) && l.sentAt);
    if (first && s.now.getTime() - Date.parse(first.sentAt!) >= ESCALATE_HOURS * 3600000) {
      add({ key: `approval-12h:${post.id}:${Date.parse(post.rewriteAt!)}`, kind: "approval-12h", audience: "team", to: PRANAV, creatorId: fellow.id, postId: post.id, email: composeEscalation(fellow, post, first.sentAt!) });
    }
  }

  if (inWindow(minutes, AT.safetyNet, LATE.safetyNet)) {
    const items = atRisk(s, today);
    add({ key: `safety:${today}`, kind: "safety-net", audience: "team", to: VANSHIKA, ...(items.length ? { email: composeSafetyNet(items) } : { skip: "Nothing due in the next 2 days is waiting for approval" }) });
  }

  // 10 pm, every day: every story a fellow told their page since the last such email, to Vanshika, with who still has
  // nothing written (12 Dec 2026: "She needs to know every time a story is updated. At the end of the day"). This
  // replaced the 10 am "stories in, nothing written" email.
  if (inWindow(minutes, AT.storiesDay, LATE.storiesDay)) {
    const fresh = newStories(s);
    add({ key: `stories-day:${today}`, kind: "stories-day", audience: "team", to: VANSHIKA, meta: { storyIds: fresh.flatMap((x) => x.stories.map((t) => t.id)), waitingIds: readyForPosts(s, today).map((x) => x.fellow.id) },
      ...(fresh.length ? { email: composeStoriesDay(fresh, readyForPosts(s, today).filter((x) => !fresh.some((y) => y.fellow.id === x.fellow.id)).map((x) => x.fellow), s, today) } : { skip: "No new stories since the last email" }) });
  }

  // Vanshika writes for the Wednesday-to-Tuesday week: asked on Saturday, deadline Monday 6 pm (12 Dec 2026, the
  // founder's option A; before, Monday-to-Sunday with a Sunday deadline).
  const start = nextWriteWeek(today);
  if (dow === 6 && inWindow(minutes, AT.saturday, LATE.saturday)) {
    // Fellows with no stories and nothing ever written aren't on it: there's nothing to write from (10 Dec 2026).
    const needs = weekNeeds(s, start), short = needs.filter((n) => n.missing > 0 && !noMaterial(s, n.fellow));
    add({ key: `sat-need:${start}`, kind: "sat-need", audience: "team", to: VANSHIKA, ...(short.length ? { email: composeSaturday(short, start, silentOf(s, needs)) } : { skip: "Every fellow's posts for that week are written" }) });
    // The founder gets the same email (12 Dec 2026), and at 10:30 pm what she wrote since (vanshika-check).
    if (short.length) add({ key: `sat-need:${start}:copy`, kind: "sat-need", audience: "team", to: PRANAV, email: copyOf(composeSaturday(short, start, silentOf(s, needs))) });
  }
  if (dow === 1 && inWindow(minutes, AT.deadline, LATE.deadline)) {
    const needs = weekNeeds(s, start);
    const deadline = composeDeadline(needs.filter((n) => !noMaterial(s, n.fellow)), start, silentOf(s, needs));
    add({ key: `mon-deadline:${start}`, kind: "mon-deadline", audience: "team", to: VANSHIKA, email: deadline });
    add({ key: `mon-deadline:${start}:copy`, kind: "mon-deadline", audience: "team", to: PRANAV, email: copyOf(deadline) });
    for (const who of [PRANAV, VANSHIKA]) add({ key: `mon-group:${start}:${who.key}`, kind: "mon-group", audience: "team", to: who, email: composeGroupMessage(start) });
  }

  const yesterday = addDays(today, -1);
  if (isPostingDay(yesterday, s.postingDays) && inWindow(minutes, AT.report, LATE.report)) {
    const items = dueOn(s, yesterday);
    add({ key: `report:${yesterday}`, kind: "daily-report", audience: "team", to: PRANAV, meta: { reportDate: yesterday }, ...(items.length ? { email: composeReport(reportOn(s, yesterday), yesterday, numbersOverdue(s)) } : { skip: `Nobody had a post due ${dayLabel(yesterday)}` }) });
    // Fellows who have now missed 2 posting days: one email to the founder, right after the report.
    const twice = missedTwice(s);
    add({ key: `missed2:${today}`, kind: "missed-twice", audience: "team", to: PRANAV, meta: { misses: twice.flatMap((x) => x.misses.flatMap((m) => m.keys)), creatorIds: twice.map((x) => x.fellow.id) },
      ...(twice.length ? { email: composeMissedTwice(twice) } : { skip: `Nobody has missed ${MISSES_TO_TELL} posting days` }) });
  }

  // 10:30 pm: what Vanshika was asked for in the last day (Saturday's list, Sunday's deadline, last night's "nothing
  // written" fellows) against what she has written since, to the founder (12 Dec 2026: "in the night you need to send
  // me a mail telling me if she wrote the posts or not"). Nothing asked, nothing sent.
  if (inWindow(minutes, AT.vanshikaCheck, LATE.vanshikaCheck)) {
    const c = writingCheck(s);
    add({ key: `vanshika-check:${today}`, kind: "vanshika-check", audience: "team", to: PRANAV, ...(c ? { email: composeWritingCheck(c) } : { skip: "Vanshika wasn't asked for posts in the last day" }) });
  }

  // Monday 9 am: fellows who have missed their numbers 2 weeks (not yet told), to the founder.
  if (dow === 1 && inWindow(minutes, AT.report, LATE.report)) {
    const twice = numbersTwice(s);
    add({ key: `numbers2:${today}`, kind: "numbers-twice", audience: "team", to: PRANAV, meta: { misses: twice.flatMap((x) => x.weeks.map((w) => `${x.fellow.id}:${w}`)), creatorIds: twice.map((x) => x.fellow.id) },
      ...(twice.length ? { email: composeNumbersTwice(twice) } : { skip: `Nobody has missed their numbers ${MISSES_TO_TELL} weeks` }) });
  }

  const posting = isPostingDay(today, s.postingDays);
  if (posting && inWindow(minutes, AT.whatsapp, LATE.whatsapp)) {
    const items = notPostedOn(s, today).filter((x) => !x.fellow.skip);
    for (const who of [PRANAV, VANSHIKA]) add({ key: `wa-list:${today}:${who.key}`, kind: "wa-list", audience: "team", to: who, ...(items.length ? { email: composeWhatsAppList(items, today) } : { skip: "Every fellow with a post today has posted" }) });
  }

  // Fellow emails, spaced after the last one queued or sent.
  const fellowRows = s.log.filter((l) => FELLOW_KINDS.includes(l.kind) && (l.status === "queued" || l.status === "sending" || WENT(l.status)));
  let last = Math.max(0, ...fellowRows.map((l) => Date.parse(l.scheduledFor ?? l.sentAt ?? l.createdAt)), ...fellowRows.map((l) => (l.sentAt ? Date.parse(l.sentAt) : 0)));
  const nextSlot = () => {
    const gap = (GAP.min + rand() * (GAP.max - GAP.min)) * 60000;
    last = last ? Math.max(s.now.getTime(), last + gap) : s.now.getTime();
    return new Date(last);
  };
  // One email per fellow per India day (12 Dec 2026 audit: a missed-post email and the 11 am nudge, or a missed-post
  // email and the numbers email, went to one fellow the same day). The first email of the day carries everything due
  // for them (composeFellowMail); once one is queued or gone, nothing else is queued for them that day. What waits
  // (a missed post) goes in the next day's email.
  const planned = new Set<number>();
  const busy = (fid: number) => planned.has(fid) || emailedOn(s, fid, today);
  const toFellow = (f: FellowRow): Person => ({ key: `fellow-${f.id}`, name: f.name, email: f.email! });
  if (posting && inWindow(minutes, AT.fellowEmail, LATE.fellowEmail)) {
    const todo = shuffle(notPostedOn(s, today).filter((x) => x.fellow.email && !x.fellow.skip && !have.has(`fellow-day:${today}:${x.fellow.id}`) && !busy(x.fellow.id)), rand);
    for (const x of todo) {
      planned.add(x.fellow.id);
      add({ key: `fellow-day:${today}:${x.fellow.id}`, kind: "fellow-day", audience: "fellows", to: toFellow(x.fellow), creatorId: x.fellow.id, scheduledFor: nextSlot() });
    }
  }
  // Missed posts (automatic from 10 am the next day, or the founder's "send reminder"): folded into that fellow's
  // 10 am email when it hasn't gone yet, otherwise its own email. Nothing to fellows in the evening, and an ask left
  // from an earlier day waits for 10 am, so nothing goes out in the night.
  for (const ask of openAsks(s)) {
    const f = byId.get(ask.creatorId);
    if (!f || f.friend || f.skip || !f.email || busy(f.id) || minutes >= FELLOW_UNTIL) continue;
    if (minutes < AT.fellowEmail && ist(new Date(ask.asked)).date < today) continue;
    if (posting && minutes < AT.fellowEmail && notPostedOn(s, today).some((x) => x.fellow.id === f.id)) continue;
    planned.add(f.id);
    add({ key: `fellow-missed:${ask.reportDate}:${f.id}`, kind: "fellow-missed", audience: "fellows", to: toFellow(f), creatorId: f.id, scheduledFor: nextSlot(), meta: { reportDate: ask.reportDate } });
  }
  // Last week's numbers (8 Dec 2026), the same way as a missed post: due Sunday; from Monday, every weekday until they
  // upload ("daily till they actually submit"), the reminder rides in that day's email, otherwise it goes on its own.
  if (posting && inWindow(minutes, AT.fellowEmail, LATE.fellowEmail)) {
    for (const f of s.fellows) {
      const due = numbersDue(s, f);
      if (!due || have.has(`numbers:${today}:${f.id}`) || busy(f.id)) continue;
      planned.add(f.id);
      add({ key: `numbers:${today}:${f.id}`, kind: "numbers-nudge", audience: "fellows", to: toFellow(f), creatorId: f.id, scheduledFor: nextSlot(), meta: { saturday: due.saturday } });
    }
  }
  // Onboarding: one email a day from the day after the onboarding email. A fellow with an email today already gets the
  // line in that email instead (still one email that day); if theirs was skipped because they posted, this goes.
  if (inWindow(minutes, AT.onboarding, LATE.onboarding)) {
    for (const f of s.fellows) {
      if (have.has(`onboard:${today}:${f.id}`) || !onboarding(s, f).active || ist(new Date(f.onboardingMailAt!)).date >= today || busy(f.id)) continue;
      planned.add(f.id);
      add({ key: `onboard:${today}:${f.id}`, kind: "onboard-nudge", audience: "fellows", to: toFellow(f), creatorId: f.id, scheduledFor: nextSlot() });
    }
    // Out of stories: the same slot and the same rules, its own wording.
    for (const f of s.fellows) {
      if (have.has(`refill:${today}:${f.id}`) || !refill(s, f).active || busy(f.id)) continue;
      planned.add(f.id);
      add({ key: `refill:${today}:${f.id}`, kind: "refill-nudge", audience: "fellows", to: toFellow(f), creatorId: f.id, scheduledFor: nextSlot() });
    }
  }
  return out;
}

/** Nothing goes to fellows from this time (8 pm India time) until the next morning. */
export const FELLOW_UNTIL = 20 * 60;
/**
 * A fellow already has their email for `date` (India time): one queued for that day or sending, or one that went
 * that day. Items folded into it ("merged") aren't emails of their own.
 */
export function emailedOn(s: Snapshot, creatorId: number, date: string) {
  return s.log.some((l) => l.creatorId === creatorId && FELLOW_KINDS.includes(l.kind) && (
    ((l.status === "queued" || l.status === "sending") && ist(new Date(l.scheduledFor ?? l.createdAt)).date === date)
    || (WENT(l.status) && !!l.sentAt && ist(new Date(l.sentAt)).date === date)));
}

function shuffle<T>(xs: T[], rand: () => number) {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Missed posts still to remind fellows of, one entry per fellow and day: yesterday's, automatically from 10 am
 * (7 Dec 2026: "start sending reminder mails to people who have missed posts"), and any day the founder asked for
 * with "send reminder". Missed posts that went up since are dropped. `asked`: when it was asked for.
 */
export function openAsks(s: Snapshot) {
  const have = new Set(s.log.map((l) => l.key));
  const out: { reportDate: string; creatorId: number; asked: string }[] = [];
  const left = new Set(s.fellows.filter((f) => f.skip).map((f) => f.id));
  const { date: today, minutes } = ist(s.now);
  const yesterday = addDays(today, -1);
  if (isPostingDay(yesterday, s.postingDays) && minutes >= AT.fellowEmail) {
    for (const x of notPostedOn(s, yesterday)) {
      if (!x.fellow.email || x.fellow.skip || have.has(`fellow-missed:${yesterday}:${x.fellow.id}`)) continue;
      out.push({ reportDate: yesterday, creatorId: x.fellow.id, asked: istAt(today, AT.fellowEmail).toISOString() });
    }
  }
  for (const l of s.log) {
    if (l.kind !== "reminder-request" || l.status !== "received") continue;
    const reportDate = String(l.meta?.reportDate ?? "");
    const ids = Array.isArray(l.meta?.creatorIds) ? (l.meta!.creatorIds as unknown[]).map(Number) : [];
    for (const id of ids) {
      if (left.has(id) || have.has(`fellow-missed:${reportDate}:${id}`) || out.some((o) => o.reportDate === reportDate && o.creatorId === id)) continue;
      if (missedPosts(s, id, reportDate).length) out.push({ reportDate, creatorId: id, asked: l.createdAt });
    }
  }
  return out;
}
/** A fellow's posts due on `date` that aren't up now: never one locked for the team, never on a day they were paused. */
export const missedPosts = (s: Snapshot, creatorId: number, date: string) => {
  const f = s.fellows.find((x) => x.id === creatorId);
  if (f && pausedOn(f, date)) return [];
  return s.posts.filter((p) => p.creatorId === creatorId && wasDueOn(p, date) && counts(p) && !isUp(p) && !locked(p));
};

/**
 * The days a post counts as missed, oldest first: each day it was due (wasDueOn) whose cutoff (cutoffOf) has passed
 * without it up. Never a day the fellow was paused, never a post locked for the team's approval: the 9 am report's
 * "Not posted" uses the same rule (reportOn), so the two always agree.
 */
export function missedDaysOf(s: Snapshot, f: FellowRow, p: PostRow) {
  if (p.creatorId !== f.id || !counts(p) || locked(p)) return [];
  const now = s.now.getTime();
  return dueDays(p).filter((d) => Date.parse(cutoffOf(d)) <= now && wasDueOn(p, d) && !upBy(p, d) && !pausedOn(f, d));
}
/**
 * Fellows (not friends, not left out) with MISSES_TO_TELL or more missed posting days in the last MISS_WINDOW_DAYS that
 * the founder hasn't been told about. Days, so a fellow who stops posting is still caught: under the queue one post
 * moves up and is missed again each day while the rest only move back (12 Dec 2026, the founder's call). Each post is
 * listed once, with the days it was missed (12 Dec 2026 audit: one post was listed twice as "2 missed posts"). Each
 * email covers the days in it; a fellow is named again only after MISSES_TO_TELL more.
 */
export function missedTwice(s: Snapshot) {
  const today = ist(s.now).date, from = addDays(today, -MISS_WINDOW_DAYS);
  const told = new Set<string>();
  const toldPosts = new Map<number, string>(); // emails before 8 Dec named posts, not days: told up to that email's day
  for (const l of s.log) {
    if (l.kind !== "missed-twice" || !WENT(l.status)) continue;
    if (Array.isArray(l.meta?.misses)) for (const k of l.meta!.misses as unknown[]) told.add(String(k));
    if (Array.isArray(l.meta?.postIds)) for (const id of l.meta!.postIds as unknown[]) toldPosts.set(Number(id), ist(new Date(l.sentAt ?? l.createdAt)).date);
  }
  const missesOf = (f: FellowRow) => {
    const all = s.posts.filter((p) => p.creatorId === f.id).map((p) => ({ post: p, days: missedDaysOf(s, f, p).filter((d) => d >= from && d < today) }));
    const isTold = (p: PostRow, d: string) => told.has(`${p.id}:${d}`) || (toldPosts.has(p.id) && d <= toldPosts.get(p.id)!);
    // A day told about for any of their posts is told (two posts missed on one day are one missed day).
    const toldDays = new Set(all.flatMap((x) => x.days.filter((d) => isTold(x.post, d))));
    const posts = all.map((x) => ({ post: x.post, days: x.days.filter((d) => !toldDays.has(d)) })).filter((x) => x.days.length > 0)
      .map((x) => ({ ...x, day: x.days[0], keys: x.days.map((d) => `${x.post.id}:${d}`) }))
      .sort((a, b) => a.day.localeCompare(b.day) || a.post.id - b.post.id);
    return { posts, days: [...new Set(posts.flatMap((x) => x.days))].sort() };
  };
  return s.fellows.filter((f) => !f.friend && !f.skip).map((f) => { const m = missesOf(f); return { fellow: f, misses: m.posts, days: m.days }; })
    .filter((x) => x.days.length >= MISSES_TO_TELL).sort((a, b) => b.days.length - a.days.length || a.fellow.name.localeCompare(b.fellow.name));
}
export function composeMissedTwice(items: ReturnType<typeof missedTwice>): Email {
  const subject = items.length === 1 ? `${items[0].fellow.name} has missed ${items[0].days.length} posting days` : `${items.length} fellows have missed ${MISSES_TO_TELL} or more posting days`;
  const lines = [`${items.length === 1 ? "This fellow has" : "These fellows have"} missed ${MISSES_TO_TELL} or more posting days in the last ${MISS_WINDOW_DAYS} days. A missed post moves up their queue, so nothing is lost; each post is listed once, with the days it was missed:`, ""];
  for (const x of items) {
    const url = pageUrl(x.fellow);
    lines.push(`${x.fellow.name}: ${plural(x.days.length, "missed posting day")}`,
      ...x.misses.map((m) => `- "${m.post.title}": missed ${m.days.map(dayLabel).join(", ")}`),
      `WhatsApp: ${x.fellow.whatsapp || "none on file"}${x.fellow.email ? ` | Email: ${x.fellow.email}` : ""}`, ...(url ? [url] : []), "");
  }
  lines.push(`You'll hear about a fellow again after ${MISSES_TO_TELL} more missed posting days.`);
  return { subject, text: lines.join("\n").trim() };
}

/**
 * Fellows whose numbers are overdue, by the same rule as their reminders (numbersDue): last week's LinkedIn file,
 * due Sunday, not in yet. Not friends or fellows left out (9 Dec 2026: the founder saw Harsh, paused, listed; and
 * counting posts without typed numbers listed fellows who upload the file every week).
 */
export function numbersOverdue(s: Snapshot) {
  return s.fellows.map((f) => ({ fellow: f, due: numbersDue(s, f) })).filter((x) => x.due)
    .map((x) => ({ fellow: x.fellow, saturday: x.due!.saturday })).sort((a, b) => a.fellow.name.localeCompare(b.fellow.name));
}

export type FellowKind = "fellow-day" | "fellow-missed" | "onboard-nudge" | "refill-nudge" | "numbers-nudge" | "fellow-warning";
export interface FellowMail {
  email: Email;
  /** Missed days it covers besides its own: their reminders are done. */
  merged: string[];
  /** Today's posts are in it. */
  today: boolean;
  onboard: boolean; refill: boolean; numbers: string | null;
  /** Team-written warnings in it. */
  warnings: number;
  /** Every kind of reminder in it, its own first. */
  carried: Kind[];
}
/** A team-written warning folded into another email: its greeting and sign-off go, the email has its own. */
const warningText = (t: string) => {
  const ls = t.replace(/\r\n/g, "\n").trim().split("\n");
  if (ls.length > 1 && /^\s*(hi|hello|hey|dear)\b[^\n]{0,60}$/i.test(ls[0])) ls.shift();
  const signoff = /^\s*(team studojo|thanks|thank you|regards|best|best regards|warm regards|cheers)[,.!]?\s*$/i;
  while (ls.length && (!ls[ls.length - 1].trim() || signoff.test(ls[ls.length - 1]))) ls.pop();
  while (ls.length && !ls[0].trim()) ls.shift();
  return ls.join("\n");
};
/**
 * A fellow's email as it goes out. One a day (12 Dec 2026 audit): whichever goes first that day carries everything due
 * for them: a team-written warning, today's posts still not up, missed days still open (yesterday's from 10 am, any day
 * the founder asked for), the onboarding or out-of-stories line, and last week's numbers. `kind` says why it was
 * queued; without that item it's not needed (null), and the others wait for their own email.
 */
export function composeFellowMail(s: Snapshot, kind: FellowKind, creatorId: number, opts: { reportDate?: string; warnings?: Email[] } = {}): FellowMail | null {
  const f = s.fellows.find((x) => x.id === creatorId);
  if (!f || f.friend || f.skip) return null;
  const today = ist(s.now).date;
  const warnings = (opts.warnings ?? []).map((w) => ({ subject: w.subject.trim(), text: warningText(w.text) })).filter((w) => w.subject && w.text);
  const todays = kind === "fellow-day" || isPostingDay(today, s.postingDays) ? missedPosts(s, f.id, today) : [];
  const queuedDays = s.log.filter((l) => l.kind === "fellow-missed" && l.creatorId === f.id && (l.status === "queued" || l.status === "sending") && l.meta?.reportDate).map((l) => String(l.meta!.reportDate));
  const days = [...new Set([...(kind === "fellow-missed" && opts.reportDate ? [opts.reportDate] : []), ...openAsks(s).filter((a) => a.creatorId === f.id).map((a) => a.reportDate), ...queuedDays])].sort();
  const covered = days.filter((d) => missedPosts(s, f.id, d).length > 0);
  // Each missed post once, under the first day it was asked about; a missed post that moved up to today is today's.
  const seen = new Set<number>(todays.map((p) => p.id));
  const missed: { day: string; post: PostRow }[] = [];
  for (const d of covered) for (const p of missedPosts(s, f.id, d)) if (!seen.has(p.id)) { seen.add(p.id); missed.push({ day: d, post: p }); }
  const posts = todays.length + missed.length > 0;
  const o = onboarding(s, f);
  const onboard = o.active && !!f.onboardingMailAt && (kind === "onboard-nudge" || ist(new Date(f.onboardingMailAt)).date < today);
  const r = refill(s, f);
  const refilling = !onboard && r.active;
  const nums = numbersDue(s, f);
  const primary = kind === "fellow-warning" ? warnings.length > 0 : kind === "fellow-day" || kind === "fellow-missed" ? posts
    : kind === "onboard-nudge" ? onboard : kind === "refill-nudge" ? refilling : !!nums;
  if (!primary) return null;

  const url = pageUrl(f);
  const was = (d: string) => (d >= addDays(today, -6) ? DOWL[dowOf(d)] : dayLabel(d));
  const quoted = (ps: PostRow[]) => andList(ps.map((p) => `"${p.title}"`));
  let urlShown = false;
  const page = () => (url && !urlShown ? ((urlShown = true), [url]) : []);
  const paras: string[] = warnings.map((w) => w.text);
  if (posts) {
    if (todays.length) {
      paras.push(todays.length === 1 ? `Your post for today, "${todays[0].title}", is ready on your fellowship page.` : `Your ${todays.length} posts for today are ready on your fellowship page: ${quoted(todays)}.`);
      const moved = todays.filter((p) => (p.missedFrom ?? []).length);
      if (moved.length) paras.push(moved.length === 1 && todays.length === 1 ? `It was planned for ${was(moved[0].missedFrom![0])} and moved to today, since it wasn't up yet.`
        : `${quoted(moved)} ${moved.length === 1 ? "was" : "were"} planned for an earlier day and moved to today, since ${moved.length === 1 ? "it wasn't" : "they weren't"} up yet.`);
    }
    if (missed.length) {
      const one = missed.length === 1;
      const when = andList([...new Set(missed.map((m) => m.day))].sort().map(was));
      const what = quoted(missed.map((m) => m.post));
      paras.push(todays.length
        ? `Your ${one ? "post" : "posts"} for ${when}, ${what}, ${one ? "isn't" : "aren't"} up yet either. Please post ${one ? "it" : "them"} today as well.`
        : `Your ${one ? "post" : "posts"} for ${when}, ${what}, ${one ? "isn't" : "aren't"} up on LinkedIn yet. ${one ? "It's" : "They're"} still on your fellowship page.`);
    }
    paras.push(...page());
    paras.push(todays.length + missed.length === 1
      ? "Copy it, post it on LinkedIn, then paste the post's link on your page so we know it's up. If you've already posted it, just paste the link."
      : "Copy each one, post it on LinkedIn, then paste the post's link on your page so we know it's up. If you've already posted them, just paste the links.");
  }
  // The first item leads the email; the rest ride along as a line each.
  let lead = paras.length === 0;
  if (onboard) {
    if (lead) paras.push(o.day === 1 ? "Your fellowship page is ready, but you haven't started talking to it yet." : "Just a reminder: you haven't started talking to your fellowship page yet.",
      talkLine(s, f, posts), ...page(), "It takes about 10 minutes. If you're stuck or have a question, just reply to this email.");
    else paras.push(`One more thing: you haven't started talking to your fellowship page yet. ${talkLine(s, f, posts)}`, ...page());
    lead = false;
  }
  if (refilling) {
    if (lead) paras.push(r.day === 1 ? "We've written posts from the stories you've told your fellowship page so far, and nothing new has come in for over a week, so we're running out of stories for your next posts." : "Just a reminder: we're out of new stories for your next posts.",
      REFILL_LINE, ...page(), "It takes about 10 minutes. If you're stuck or have a question, just reply to this email.");
    else paras.push(`One more thing: we're running out of stories for your next posts. ${REFILL_LINE}`, ...page());
    lead = false;
  }
  if (nums) {
    const nurl = numbersUrl(f);
    if (lead) paras.push(`Your LinkedIn numbers for last week (${weekLabel(nums.saturday)}) aren't on your fellowship page yet. They were due on Sunday.`,
      "Open the Numbers tab on your page and upload LinkedIn's analytics file for last week. The tab shows how to get the file from LinkedIn.", ...(nurl ? [nurl] : []), "If you're stuck, just reply to this email.");
    else paras.push(`Also: your LinkedIn numbers for ${weekLabel(nums.saturday)} aren't on your page yet. They were due on Sunday. Upload the file in the Numbers tab: ${nurl ?? "on your fellowship page"}`);
    lead = false;
  }
  const subject = warnings.length ? warnings[0].subject
    : todays.length ? (todays.length === 1 ? "Your post for today" : "Your posts for today")
    : missed.length ? (missed.length === 1 ? `Your post for ${was(missed[0].day)} isn't up yet` : "Your posts that aren't up yet")
    : onboard ? ONBOARD_SUBJECT : refilling ? REFILL_SUBJECT : NUMBERS_SUBJECT;
  const carried: Kind[] = [kind];
  if (todays.length) carried.push("fellow-day");
  if (covered.length) carried.push("fellow-missed");
  if (onboard) carried.push("onboard-nudge");
  if (refilling) carried.push("refill-nudge");
  if (nums) carried.push("numbers-nudge");
  if (warnings.length) carried.push("fellow-warning");
  return {
    email: { subject, text: [`Hi ${firstName(f.name)},`, ...paras, "Team Studojo"].join("\n\n") },
    merged: covered.filter((d) => !(kind === "fellow-missed" && d === opts.reportDate)),
    today: todays.length > 0, onboard, refill: refilling, numbers: nums?.saturday ?? null, warnings: warnings.length, carried: [...new Set(carried)],
  };
}
/** A post email (the 10 am one, or a missed post's) as it goes out; see composeFellowMail. */
export function composeFellow(s: Snapshot, kind: "fellow-day" | "fellow-missed", creatorId: number, reportDate?: string): FellowMail | null {
  return composeFellowMail(s, kind, creatorId, { reportDate });
}

// ---------------------------------------------------------------- last week's numbers (8 Dec 2026)
// The founder: fellows upload their numbers (LinkedIn's analytics file, on their page's Numbers tab) at the end of
// each week, by Sunday. The page asks for the 7 days to Saturday, from that Saturday, if they posted that week, and
// counts it done once a file comes in on or after that Saturday. These emails use the same rule.
/** The Saturday that ends the last finished week (Sunday to Saturday) before `date`. */
export const lastSaturday = (date: string) => addDays(date, -((dowOf(date) + 1) % 7 || 7));
export const weekLabel = (saturday: string) => `${dayLabel(addDays(saturday, -6))} to ${dayLabel(saturday)}`;
export const numbersUrl = (f: { slug: string | null }) => (f.slug ? `${PAGE_BASE}${f.slug}/numbers` : null);
const postedIn = (s: Snapshot, f: FellowRow, from: string, to: string) =>
  s.posts.filter((p) => p.creatorId === f.id && isUp(p) && p.postedAt && ist(new Date(p.postedAt)).date >= from && ist(new Date(p.postedAt)).date <= to).length;
/**
 * Whether a fellow's numbers for last week are overdue: Monday to Friday, after Sunday's deadline, if they posted
 * that week and no file came in since its Saturday. Never for friends, fellows left out, or anyone without an email.
 */
export function numbersDue(s: Snapshot, f: FellowRow): { saturday: string } | null {
  if (f.friend || f.skip || !f.email) return null;
  const posted = s.posts.filter((p) => p.creatorId === f.id && isUp(p) && p.postedAt).map((p) => ist(new Date(p.postedAt!)).date);
  const saturday = weekFileOwed(ist(s.now).date, posted, f.uploads ?? []);
  return saturday ? { saturday } : null;
}
/**
 * The rule behind numbersDue, on plain India-time dates, so the admin desk's "Numbers due" list asks the same
 * fellows the emails do: Monday to Friday, the Saturday ending last week (Sunday to Saturday) when they posted in
 * it and no LinkedIn file has come in since; otherwise null. One file a week covers every post in it (the founder,
 * 14 Dec 2026: ask for the week's analytics, never one post's numbers).
 */
export function weekFileOwed(today: string, postedDays: string[], uploadDays: string[]): string | null {
  const dow = dowOf(today);
  if (dow === 0 || dow === 6) return null;
  const saturday = lastSaturday(today);
  if (!postedDays.some((d) => d >= addDays(saturday, -6) && d <= saturday)) return null;
  if (uploadDays.some((d) => d >= saturday)) return null;
  return saturday;
}
export const NUMBERS_SUBJECT = "Upload last week's LinkedIn numbers";
/** The reminder for a day with no post email, with anything else due for them today folded in. Null once they've uploaded. */
export function composeNumbers(s: Snapshot, creatorId: number): Email | null {
  return composeFellowMail(s, "numbers-nudge", creatorId)?.email ?? null;
}
/** Fellows who missed their numbers 2 weeks in the last 4 (no file by that Sunday after a week they posted), not yet told. */
export function numbersTwice(s: Snapshot) {
  const today = ist(s.now).date;
  const told = new Set<string>();
  for (const l of s.log) if (l.kind === "numbers-twice" && WENT(l.status) && Array.isArray(l.meta?.misses)) for (const k of l.meta!.misses as unknown[]) told.add(String(k));
  const sats = [0, 1, 2, 3].map((i) => addDays(lastSaturday(today), -7 * i)).filter((sat) => addDays(sat, 1) < today);
  return s.fellows.filter((f) => !f.friend && !f.skip && f.email).map((f) => ({
    fellow: f,
    weeks: sats.filter((sat) => postedIn(s, f, addDays(sat, -6), sat) && !(f.uploads ?? []).some((d) => d >= sat && d <= addDays(sat, 1)) && !told.has(`${f.id}:${sat}`)).sort(),
  })).filter((x) => x.weeks.length >= MISSES_TO_TELL).sort((a, b) => b.weeks.length - a.weeks.length || a.fellow.name.localeCompare(b.fellow.name));
}
export function composeNumbersTwice(items: ReturnType<typeof numbersTwice>): Email {
  // "Missed the deadline", as the email says: a fellow who uploaded late has uploaded (12 Dec 2026 audit).
  const subject = items.length === 1 ? `${items[0].fellow.name} missed the Sunday numbers deadline ${items[0].weeks.length} weeks` : `${items.length} fellows missed the Sunday numbers deadline ${MISSES_TO_TELL} or more weeks`;
  const lines = [`${items.length === 1 ? "This fellow has" : "These fellows have"} missed the Sunday deadline for their LinkedIn numbers ${MISSES_TO_TELL} or more times in the last 4 weeks:`, ""];
  for (const x of items) {
    const url = pageUrl(x.fellow);
    lines.push(`${x.fellow.name}: ${plural(x.weeks.length, "week")}`, ...x.weeks.map((w) => `- ${weekLabel(w)}`),
      `WhatsApp: ${x.fellow.whatsapp || "none on file"}${x.fellow.email ? ` | Email: ${x.fellow.email}` : ""}`, ...(url ? [url] : []), "");
  }
  lines.push(`You'll hear about a fellow again after ${MISSES_TO_TELL} more missed weeks.`);
  return { subject, text: lines.join("\n").trim() };
}

// ---------------------------------------------------------------- the team's emails
const nameOf = (f: FellowRow) => `${f.name}${f.friend ? " (friend)" : ""}`;

export function composeApproval(f: FellowRow, p: PostRow): Email {
  return {
    subject: `${f.name} sent their own version of a post for approval`,
    text: [
      `${nameOf(f)} rewrote their post for ${longDay(p.due)}, "${p.title}", and is waiting for one of you to approve it.`,
      "", "Their version:", "", (p.rewriteBody ?? "").trim(), "",
      "Approve it, or keep the original, on the calendar:", CALENDAR_URL, "",
      "The post stays locked on their page until one of you does.",
    ].join("\n"),
  };
}
export function composeEscalation(f: FellowRow, p: PostRow, sentAt: string): Email {
  return {
    subject: `Still waiting: ${f.name}'s version of a post (12 hours)`,
    text: [
      `Nobody has approved ${nameOf(f)}'s own version of their ${longDay(p.due)} post, "${p.title}", or kept the original. Vanshika was emailed about it at ${timeLabel(sentAt)} on ${dayLabel(ist(new Date(sentAt)).date)}.`,
      "", "It's on the calendar:", CALENDAR_URL,
    ].join("\n"),
  };
}
export function composeSafetyNet(items: ReturnType<typeof atRisk>): Email {
  return {
    subject: `${plural(items.length, "post")} due in the next 2 days ${items.length === 1 ? "isn't" : "aren't"} approved yet`,
    text: [
      "These posts are due in the next 2 days and nobody has approved them yet:", "",
      ...items.map((x) => `- ${nameOf(x.fellow)}, ${dayLabel(x.draft.due)}: "${x.draft.title}"${x.draft.status === "changes" ? " (sent back for changes)" : ""}`),
      "", "Review them on the calendar:", CALENDAR_URL,
    ].join("\n"),
  };
}
/** No story told and nothing ever written for them: their posts can't be written yet. Named once, not counted. */
const noMaterial = (s: Snapshot, f: FellowRow) => !f.talkedAt && !f.lastWrittenAt && !s.posts.some((p) => p.creatorId === f.id) && !s.drafts.some((d) => d.creatorId === f.id);
const silentOf = (s: Snapshot, needs: ReturnType<typeof weekNeeds>) => needs.filter((n) => n.missing > 0 && noMaterial(s, n.fellow)).map((n) => n.fellow);
const silentLine = (silent: FellowRow[]) => silent.length
  ? ["", `Not listed: ${silent.map(nameOf).join(", ")}. They haven't told their page any stories yet, so there's nothing to write from.`] : [];
/** The founder's copy of an email to Vanshika. */
const copyOf = (e: Email): Email => ({ subject: `Sent to Vanshika: ${e.subject}`, text: `A copy of the email Vanshika just got. At 10:30 pm tonight you'll get what she has written since.\n\n----------\n\n${e.text}` });
export function composeWritingCheck(c: NonNullable<ReturnType<typeof writingCheck>>): Email {
  const lines: string[] = [];
  let wrote = 0, missing = 0;
  if (c.week) {
    const w = c.week;
    wrote += w.rows.reduce((n, r) => n + r.wrote, 0);
    missing = w.rows.reduce((n, r) => n + r.missing, 0);
    const deadline = dayLabel(addDays(w.start, -2));
    lines.push(`Posts for ${dayLabel(w.start)} to ${dayLabel(addDays(w.start, 6))}. Vanshika's deadline ${w.due ? "was" : "is"} ${deadline} at 6 pm.`);
    const did = w.rows.filter((r) => r.wrote > 0), owed = w.rows.filter((r) => r.missing > 0);
    const from = `${dayLabel(ist(new Date(w.since)).date)} ${timeLabel(w.since)}`;
    lines.push("", did.length ? `Written since ${from}: ${plural(did.reduce((n, r) => n + r.wrote, 0), "post")}` : `Written since ${from}: nothing.`);
    for (const r of did) lines.push(`- ${nameOf(r.fellow)}: ${r.wrote} (now ${r.written} of ${r.expected})`);
    lines.push("", owed.length ? `Still missing: ${plural(missing, "post")} for ${plural(owed.length, "fellow")}` : "Still missing: nothing. Every fellow's week is written.");
    for (const r of owed) lines.push(`- ${nameOf(r.fellow)}: ${r.missing} more (${r.written} of ${r.expected} written)`);
    if (w.silent.length) lines.push("", `Not counted (no stories, nothing to write from): ${w.silent.map(nameOf).join(", ")}.`);
  }
  if (c.waiting.length) {
    const done = c.waiting.filter((x) => x.wrote > 0), not = c.waiting.filter((x) => !x.wrote);
    const inWeek = new Set(c.week?.rows.map((r) => r.fellow.id) ?? []);
    wrote += done.filter((x) => !inWeek.has(x.fellow.id)).reduce((n, x) => n + x.wrote, 0);
    if (lines.length) lines.push("");
    lines.push(`${c.storiesKind === "stories-day" ? "Last night's" : "This morning's"} stories email (${timeLabel(c.storiesAt!)}) named ${plural(c.waiting.length, "fellow")} with stories in and nothing written for them.`);
    if (done.length) lines.push(`Written for since: ${done.map((x) => `${nameOf(x.fellow)} (${plural(x.wrote, "post")})`).join(", ")}.`);
    if (not.length) lines.push(`Still nothing written for: ${not.map((x) => nameOf(x.fellow)).join(", ")}.`);
  }
  lines.push("", CALENDAR_URL);
  const verdict = c.week ? (missing ? `${plural(wrote, "post")} written, ${missing} still missing` : `all written (${plural(wrote, "post")} since Saturday)`)
    : (c.waiting.some((x) => !x.wrote) ? `${c.waiting.filter((x) => !x.wrote).length} still waiting for posts` : "all written for");
  if (c.week && !c.week.due && missing) return { subject: `Vanshika's posts: ${plural(wrote, "post")} written so far, ${missing} to go by ${dayLabel(addDays(c.week.start, -2)).slice(0, 3)} 6 pm`, text: lines.join("\n") };
  return { subject: `Did Vanshika write the posts? ${verdict}`, text: lines.join("\n") };
}
const EXCERPT = 240;
const excerpt = (t: string) => { const x = t.replace(/\s+/g, " ").trim(); return x.length > EXCERPT ? `${x.slice(0, EXCERPT - 1).trimEnd()}…` : x; };
export function composeStoriesDay(fresh: ReturnType<typeof newStories>, waiting: FellowRow[], s: Snapshot, today: string): Email {
  const n = fresh.reduce((k, x) => k + x.stories.length, 0);
  const lines = [`${plural(fresh.length, "fellow")} told their page ${plural(n, "new story", "new stories")} today:`, ""];
  for (const x of fresh) {
    const ahead = aheadOf(s, x.fellow, today);
    lines.push(`${nameOf(x.fellow)}: ${x.stories.length} new (${x.fellow.stories ?? x.stories.length} in all). ${ahead ? `${plural(ahead, "post")} written ahead.` : "Nothing written for them to post next."}`);
    for (const t of x.stories) lines.push(`- ${t.prompt ? `${excerpt(t.prompt)}: ` : ""}${excerpt(t.text)}`);
    lines.push("");
  }
  if (waiting.length) lines.push(`Still waiting for posts (stories in, nothing written): ${waiting.map(nameOf).join(", ")}.`, "");
  lines.push("Write their posts on the calendar:", CALENDAR_URL);
  return { subject: `New stories today: ${plural(fresh.length, "fellow")}`, text: lines.join("\n") };
}
export function composeStoriesReady(ready: ReturnType<typeof readyForPosts>): Email {
  const someOld = ready.some((x) => !x.isNew);
  return {
    subject: `${plural(ready.length, "fellow")} ready for posts: stories in, nothing written yet`,
    text: [
      `${ready.length === 1 ? "This fellow has" : "These fellows have"} told their page their stories, but nothing is written for them to post next:`, "",
      ...ready.map((x) => `- ${nameOf(x.fellow)}: ${plural(x.fellow.stories ?? 0, "story", "stories")}${x.fellow.lastStoryAt ? `, latest ${dayLabel(ist(new Date(x.fellow.lastStoryAt)).date)}` : ""}${someOld && x.isNew ? " (new)" : ""}`),
      "", "Write their posts on the calendar:", CALENDAR_URL,
    ].join("\n"),
  };
}
/** "Wed 16 Dec to Tue 22 Dec" */
const weekSpan = (start: string) => `${dayLabel(start)} to ${dayLabel(addDays(start, 6))}`;
export function composeSaturday(short: ReturnType<typeof weekNeeds>, start: string, silent: FellowRow[] = []): Email {
  const missing = short.reduce((n, x) => n + x.missing, 0);
  return {
    subject: `${plural(short.length, "fellow")} still need${short.length === 1 ? "s" : ""} posts for ${weekSpan(start)}`,
    text: [
      `These fellows still need posts for ${weekSpan(start)}, ${plural(missing, "post")} in all:`, "",
      ...short.map((x) => `- ${nameOf(x.fellow)}: ${x.missing} more (${x.written} of ${x.expected} written)`),
      ...silentLine(silent),
      "", `The deadline is ${longDay(addDays(start, -2))} at 6 pm.`, "", CALENDAR_URL,
    ].join("\n"),
  };
}
export function composeDeadline(all: ReturnType<typeof weekNeeds>, start: string, silent: FellowRow[] = []): Email {
  const short = all.filter((x) => x.missing > 0);
  return short.length ? {
    subject: `Deadline now: ${plural(short.length, "fellow")} still missing posts for ${weekSpan(start)}`,
    text: [
      `It's 6 pm on Monday, the deadline for the posts for ${weekSpan(start)}. Still missing:`, "",
      ...short.map((x) => `- ${nameOf(x.fellow)}: ${x.missing} more (${x.written} of ${x.expected} written)`),
      ...silentLine(silent),
      "", CALENDAR_URL,
    ].join("\n"),
  } : {
    subject: `Deadline: the posts for ${weekSpan(start)} are all written`,
    text: [`It's 6 pm on Monday, the deadline for the posts for ${weekSpan(start)}. Every active fellow's posts are written. Thank you.`, ...silentLine(silent)].join("\n"),
  };
}
export const GROUP_MESSAGE = [
  "Hi everyone! This week's posts are ready on your fellowship pages.",
  "",
  "You can schedule them on LinkedIn in advance: start a post, tap the clock icon next to Post, and pick the day and time.",
  "",
  "Once a post goes live, paste its link on your page so we know it's up.",
].join("\n");
export function composeGroupMessage(start: string): Email {
  return {
    subject: "Paste this in the fellows' WhatsApp group",
    text: [`For the week of ${weekSpan(start)}. Copy the message below into the fellows' WhatsApp group:`, "", "----------", GROUP_MESSAGE, "----------"].join("\n"),
  };
}
export const REPORT_SUBJECT = "Posting report";
const IDLE_HEADS: [IdleGroup, string][] = [
  ["ready", "Stories in, no posts written yet"],
  ["few", "Started talking to their page, under 3 stories so far"],
  ["silent", "Haven't started talking to their page"],
  ["paused", "Paused or left out"],
  ["later", "Next post on a later day"],
];
/**
 * The founder's 9 am report about `date` (reportOn): who posted and who didn't, judged at 9 am, the same way as the
 * 2-missed email. Posts waiting for the team's approval and paused fellows are named, never counted as missed; friends
 * are named, never counted.
 */
export function composeReport(r: ReturnType<typeof reportOn>, date: string, numbers: ReturnType<typeof numbersOverdue> = []): Email {
  const counted = r.posted.length + r.missed.length;
  const lines = [`${r.posted.length} of ${plural(counted, "fellow")} posted their ${dayLabel(date)} post.`];
  if (r.idle.length) lines.push(`${plural(r.idle.length, "other fellow")} had no post that day (who and why, at the end).`);
  lines.push("");
  const said = (m: { post: PostRow; since: string | null }) => `"${m.post.title}"${m.since ? ` (from ${dayLabel(m.since)}, still not up)` : ""}`;
  if (r.missed.length) lines.push("Not posted:", ...r.missed.map((x) => `- ${x.fellow.name}: ${x.posts.map(said).join(", ")}`), "");
  if (r.posted.length) lines.push("Posted:", ...r.posted.map((x) => `- ${x.fellow.name}${x.posts[0].postUrl ? `: ${x.posts[0].postUrl}` : ""}`), "");
  if (r.waiting.length) lines.push("Waiting for you or Vanshika to approve their own version, so it can't go up yet (not counted as missed):",
    ...r.waiting.map((x) => `- ${x.fellow.name}: ${x.posts.map((p) => `"${p.title}"`).join(", ")}`), CALENDAR_URL, "");
  const reminded = r.missed.filter((x) => x.fellow.email), noEmail = r.missed.filter((x) => !x.fellow.email);
  if (reminded.length) lines.push(`${reminded.length === 1 ? "The 1 fellow who didn't post gets a reminder email" : `The ${reminded.length} fellows who didn't post get a reminder email`} at 10 am today, inside their email for today's post when they have one. Reply "send reminder" to send them now instead.`);
  if (noEmail.length) lines.push(`No reminder email to ${andList(noEmail.map((x) => x.fellow.name))}: no email address on file.`);
  if (r.missed.length) lines.push("");
  if (numbers.length) lines.push(`Last week's LinkedIn numbers not in yet (due Sunday, ${weekLabel(numbers[0].saturday)}). They get a reminder every weekday until they upload:`, ...numbers.map((x) => `- ${x.fellow.name}`), "");
  if (r.idle.length) {
    lines.push(`No post on ${dayLabel(date)} (${plural(r.idle.length, "fellow")}):`);
    for (const [g, head] of IDLE_HEADS) {
      const xs = r.idle.filter((x) => x.group === g);
      if (xs.length) lines.push(`${head}: ${xs.map((x) => `${x.fellow.name} (${x.note})`).join(", ")}`);
    }
  }
  // A friend of the team: named (12 Dec 2026: "I want to see this"), never counted or reminded.
  if (r.friends.length) lines.push(`Friend of the team, no reminders: ${r.friends.map((x) => `${x.fellow.name} (${x.note})`).join(", ")}`);
  return { subject: `${REPORT_SUBJECT}: ${dayLabel(date)}`, text: lines.join("\n").trim() };
}
export const WHATSAPP_MESSAGE = "Hi! Today's post isn't up on LinkedIn yet. It's ready on your fellowship page. Once it's up, please paste the post's link on your page. Team Studojo";
export function composeWhatsAppList(items: ReturnType<typeof notPostedOn>, date: string): Email {
  return {
    subject: `9 pm WhatsApp: ${plural(items.length, "fellow")} ${items.length === 1 ? "hasn't" : "haven't"} posted today`,
    text: [
      `${plural(items.length, "fellow")} with a post on ${dayLabel(date)} ${items.length === 1 ? "hasn't" : "haven't"} posted yet. Send each of them this message on WhatsApp:`, "",
      "----------", WHATSAPP_MESSAGE, "----------", "",
      ...items.map((x) => `- ${x.fellow.name}: ${x.fellow.whatsapp || "no WhatsApp number on file"}`),
    ].join("\n"),
  };
}
/**
 * Who the founder's "send reminder" for `reportDate` reaches, from the fellows whose post that day still isn't up
 * (12 Dec 2026 audit: the confirmation named people who weren't emailed):
 * - send: emailed now (or in their 10 am email when it hasn't gone yet);
 * - tomorrow: already had their one email from us today, so it goes in tomorrow's;
 * - already: already reminded about that day;
 * - noEmail: no address on file; paused: left out on the founder's request.
 */
export function reminderTargets(s: Snapshot, reportDate: string) {
  const today = ist(s.now).date;
  const have = new Set(s.log.map((l) => l.key));
  const out = { send: [] as FellowRow[], tomorrow: [] as FellowRow[], already: [] as FellowRow[], noEmail: [] as FellowRow[], paused: [] as FellowRow[] };
  for (const x of dueOn(s, reportDate)) {
    const f = x.fellow;
    if (!x.posts.some((p) => !isUp(p) && !locked(p))) continue;
    if (pausedOn(f, reportDate)) out.paused.push(f);
    else if (!f.email) out.noEmail.push(f);
    else if (have.has(`fellow-missed:${reportDate}:${f.id}`)) out.already.push(f);
    // One that's queued but hasn't gone yet carries it (composeFellowMail); one that went already doesn't.
    else if (s.log.some((l) => l.creatorId === f.id && FELLOW_KINDS.includes(l.kind) && WENT(l.status) && !!l.sentAt && ist(new Date(l.sentAt)).date === today)) out.tomorrow.push(f);
    else out.send.push(f);
  }
  return out;
}
export function composeReplyAck(reportDate: string, t: ReturnType<typeof reminderTargets>): Email {
  const names = (xs: FellowRow[]) => andList(xs.map((f) => f.name));
  const lines: string[] = [];
  if (t.send.length) lines.push(`Done. Reminder emails are going out to ${names(t.send)}, one at a time a few minutes apart. Anyone whose email for today hasn't gone yet gets it in that same email.`);
  else if (t.tomorrow.length + t.already.length + t.noEmail.length + t.paused.length) lines.push("No reminder is going out now.");
  else lines.push(`Everyone who had a post on ${dayLabel(reportDate)} has posted it since, so no reminder went out.`);
  if (t.tomorrow.length) lines.push(`${names(t.tomorrow)} already had an email from us today (one a day), so the reminder goes in tomorrow's email.`);
  if (t.already.length) lines.push(`Already reminded about ${dayLabel(reportDate)}: ${names(t.already)}.`);
  if (t.noEmail.length) lines.push(`No email address on file for ${names(t.noEmail)}, so no reminder email: message them on WhatsApp.`);
  if (t.paused.length) lines.push(`Left out on your request: ${names(t.paused)}.`);
  return { subject: `Re: ${REPORT_SUBJECT}: ${dayLabel(reportDate)}`, text: lines.join("\n\n") };
}

// ---------------------------------------------------------------- the page (/fellowship-program/reminders)
export interface ViewLogRow {
  id: number; key: string; kind: string; audience: string; toName: string | null; toEmail: string | null; sentTo: string | null;
  subject: string | null; body: string | null; status: string; mode: string | null; scheduledFor: string | null; sentAt: string | null;
  error: string | null; createdAt: string | null; reply: string | null;
}
export interface ViewInput {
  now: Date; s: Snapshot; log: ViewLogRow[];
  settings: { mode: Mode; testTo: string; startAt: string | null; updatedBy: string | null; updatedAt: string | null; lastTickAt: string | null; lastInboxAt: string | null; lastInboxError: string | null };
  health: { sending: boolean; sender: string; inbox: boolean; infoInbox: boolean; team: boolean };
}
/**
 * What the page shows: the switch and what went out, the team's emails and the fellows' apart. Only what went out
 * (the founder, 1 Dec 2026): everything else reaches the founder and Vanshika by email.
 */
export function buildView({ now, s, log, settings: st, health }: ViewInput) {
  return {
    now: now.toISOString(), today: ist(now).date, mode: st.mode, testTo: st.testTo, startAt: st.startAt, updatedBy: st.updatedBy, updatedAt: st.updatedAt,
    health: { lastTickAt: st.lastTickAt, lastInboxAt: st.lastInboxAt, lastInboxError: st.lastInboxError, ...health },
    counts: { active: s.fellows.filter((f) => !f.friend).length },
    skipped: s.fellows.filter((f) => f.skip).map((f) => (f.skipUntil ? `${f.name} (until ${dayLabel(f.skipUntil)})` : f.name)),
    // A reply that wasn't a request to send reminders isn't something that went out.
    log: log.filter((l) => !(l.kind === "reminder-request" && l.status === "ignored")),
  };
}

// ---------------------------------------------------------------- the founder's reply
/** The report day a reply is about, from its subject ("Re: Posting report: Mon 30 Nov"), within the last 10 days. */
export function reportDateOf(subject: string, today: string): string | null {
  const m = subject.match(/Posting report:?\s*(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/i);
  if (!m) return null;
  const label = `${m[1][0].toUpperCase()}${m[1].slice(1, 3).toLowerCase()} ${Number(m[2])} ${m[3][0].toUpperCase()}${m[3].slice(1, 3).toLowerCase()}`;
  for (let i = 0; i <= 10; i++) { const d = addDays(today, -i); if (dayLabel(d) === label) return d; }
  return null;
}
/** Where the quoted email starts in a reply, by the common mail apps' markers. */
const QUOTE_START = [
  /^\s*>/, // quoted lines
  /^\s*-{2,}\s*(original message|forwarded message)\s*-{2,}/i, // "-----Original Message-----"
  /^\s*-{2,}\s*On\b.*\bwrote\b.*-{2,}\s*$/i, // "---- On Tue, 01 Dec 2026 Studojo wrote ----"
  /^\s*_{5,}\s*$/, // Outlook's rule above the quoted email
  /^\s*\*?(From|Sent|Date|To|Subject)\s*:\*?\s/i, // the quoted email's headers (Outlook, Gmail forwards)
  /^\s*On\b.*\bwrote:?\s*$/i, // "On Tue, 1 Dec 2026 at 09:00 X wrote:"
  /^--\s?$/, // signature
  /^\s*Sent from my\b/i,
];
/** What the founder (or a fellow) wrote above the quoted email. */
export function replyText(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (QUOTE_START.some((re) => re.test(l))) break;
    // Gmail wraps a long "On ..., X <x@y> wrote:" over two or three lines.
    if (/^\s*On\b/.test(l) && [1, 2].some((n) => /\bwrote:\s*$/i.test(lines.slice(i, i + 1 + n).join(" ").trim()))) break;
    out.push(l);
  }
  return out.join("\n").trim();
}
const NEGATION = /\b(don'?t|dont|do not|no|not|never|nope|nah|stop|cancel|wait|hold|leave it|myself|later|already|didn'?t|won'?t|wont|shouldn'?t|needn'?t|isn'?t|aren'?t)\b/;
const AFFIRMATIVE = /^(?:(?:yes|yeah|yep|ok|okay|sure)\s+)?(?:please\s+)?(?:go ahead and\s+)?(?:send|remind)(?:\s+(?:the|a))?(?:\s+(?:reminders?|reminder emails?|emails?|it|them|now|out))*(?:\s+(?:please|thanks|thank you))*$/;
/**
 * Whether the founder's reply asks for the reminders: a line that is just "send reminder(s)", "send", "yes send",
 * "remind them" (and the like), and no "don't", "no", "not", "leave it", "myself"... anywhere (12 Dec 2026 audit:
 * "don’t send reminder", "no reminder needed" and "No, I'll remind them myself" all sent reminders).
 */
export function asksForReminder(reply: string): boolean {
  const lines = replyText(reply).split("\n")
    .map((l) => l.toLowerCase().replace(/[’‘`´]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (lines.some((l) => NEGATION.test(l))) return false;
  return lines.some((l) => AFFIRMATIVE.test(l));
}

// ---------------------------------------------------------------- replies from fellows
/** The address in a From header, lower-case: "Asha <asha@x.com>" and "asha@x.com" both give "asha@x.com". */
export function addressOf(from: string | null | undefined): string {
  const s = String(from ?? "");
  const m = s.match(/<\s*([^<>\s@]+@[^<>\s]+?)\s*>/) ?? s.match(/([^\s<>"'(),;:]+@[^\s<>"'(),;:]+)/);
  return m ? m[1].toLowerCase() : "";
}
const AUTO_SUBJECT = /^\s*(?:\[[^\]]*\]\s*)?(auto(?:matic)?[\s-]*(?:reply|response|antwort|svar|r[eé]ponse)|out of (?:the )?office|ooo\b|away from (?:the |my )?(?:office|desk)|on (?:annual |sick |maternity |paternity )?leave\b|vacation (?:reply|notice|response)|holiday (?:reply|notice)|i am (?:currently )?(?:out|away)\b|undeliver(?:able|ed)|delivery status notification|mail delivery (?:failed|subsystem)|returned mail|failure notice)/i;
/**
 * An out-of-office or other automatic answer, not a reply a person wrote (12 Dec 2026 audit: an auto-reply stopped a
 * fellow's onboarding emails): Auto-Submitted other than "no", X-Autoreply / X-Autorespond, Precedence bulk,
 * auto_reply, junk or list, a mailer-daemon, or a typical auto-reply subject.
 */
export function isAutoReply(h: Record<string, string>): boolean {
  const v = (k: string) => (h[k] ?? "").trim().toLowerCase();
  if (v("auto-submitted") && v("auto-submitted") !== "no") return true;
  for (const k of ["x-autoreply", "x-autorespond", "x-autoresponder", "x-autoresponse", "x-auto-response"]) if (k in h && !["no", "false", "0"].includes(v(k))) return true;
  if (["bulk", "auto_reply", "auto-reply", "junk", "list"].includes(v("precedence"))) return true;
  if (/^(mailer-daemon|postmaster)@/.test(addressOf(h.from))) return true;
  return AUTO_SUBJECT.test(h.subject ?? "");
}
/** A subject without its "Re:" / "Fwd:" prefixes, for matching a reply to the email it answers. */
export const normSubject = (s: string | null | undefined) =>
  String(s ?? "").replace(/^\s*((re|fwd?|fw|aw|sv|antw|wg|tr)\s*(\[\d+\])?\s*:\s*)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
/** One of our emails to a fellow, as the log has it: what it was sent as, and every reminder it carried. */
export interface SentMail { key: string; kind: Kind; subject: string | null; sentAt: string; carried?: Kind[] }
/**
 * The email of ours a fellow's message answers: the latest one sent to them before it with the same subject ("Re:
 * <ours>"). Null for a new email or a changed subject. (We can't match In-Reply-To: Azure gives our emails their
 * Message-ID and doesn't tell us what it was.)
 */
export function repliedTo(subject: string | null | undefined, sent: SentMail[], at?: number): SentMail | null {
  if (!/^\s*(re|aw|sv|antw)\s*(\[\d+\])?\s*:/i.test(subject ?? "")) return null;
  const want = normSubject(subject);
  if (!want) return null;
  const until = Number.isFinite(at) ? (at as number) + 5 * 60000 : Infinity;
  return sent.filter((m) => normSubject(m.subject) === want && Date.parse(m.sentAt) <= until).sort((a, b) => a.sentAt.localeCompare(b.sentAt)).pop() ?? null;
}
/**
 * Which sequence a reply answers, by the email it answers (12 Dec 2026 audit: replies were labelled by the fellow's
 * sequence): the onboarding or out-of-stories nudge, or a post email that carried its line. For the label.
 */
export function replyWhich(m: SentMail | null): ReplyWhich {
  const has = (k: Kind) => !!m && (m.kind === k || (m.carried ?? []).includes(k));
  return has("onboard-nudge") ? "onboard" : has("refill-nudge") ? "refill" : "other";
}
/**
 * The daily emails a fellow's message stops:
 * - onboarding: any email from a fellow still in it (replyWatch's "onboard"), whatever it answers or none (the
 *   founder's rule: new fellows usually reply to the onboarding email itself, sent outside this system);
 * - out of stories: only a reply to that email, or to a post email that carried its line (12 Dec 2026 audit);
 * - anything else: nothing.
 */
export function replyStops(w: { which: ReplyWhich }, answered: SentMail | null): "onboard" | "refill" | null {
  if (w.which === "onboard") return "onboard";
  return replyWhich(answered) === "refill" ? "refill" : null;
}

// ---------------------------------------------------------------- sending again, never twice
/**
 * Azure's repeatable requests: a request sent again with the same Repeatability-Request-Id and Repeatability-First-Sent
 * within 5 minutes of the first is answered for the first, never sent twice; with a first-sent older than 5 minutes
 * Azure refuses it (412). A tick's emails are tried at most SEND_ATTEMPTS times.
 */
export const SEND_ATTEMPTS = 3;
/** A repeat inside Azure's 5 minutes, with a minute to spare for clock drift. */
const SAFE_REPEAT_MS = 4 * 60000;
/** After this, Azure has forgotten the earlier try, so a new first-sent can start a new window. */
const FORGOTTEN_MS = 6 * 60000;
/** Why a send didn't go: "unsure" (no answer: it may have gone), "down" (Azure never reached), "server" (5xx), "busy" (429 or 408), "stale" (412), "final" (any other refusal). */
export type SendFail = "unsure" | "down" | "server" | "busy" | "stale" | "final";
/** What Azure's HTTP status means for an email. */
export function sendOutcome(status: number): "ok" | SendFail {
  if (status >= 200 && status < 300) return "ok";
  // A repeat of a request Azure is still working on: the first one was accepted, so this one counts as sent.
  if (status === 409) return "ok";
  if (status === 412) return "stale";
  if (status === 429 || status === 408) return "busy";
  if (status >= 500) return "server";
  return "final";
}
/**
 * No answer from Azure, by the network error's code: "down" when the request can't have reached it (no DNS, refused,
 * no connection, TLS failed), otherwise "unsure" (a timeout or a dropped connection: it may have gone).
 */
export const noAnswer = (code?: string | null): SendFail =>
  /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|ERR_TLS|CERT_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO)/.test(code ?? "") ? "down" : "unsure";
/**
 * After a failed try: when to try again, or give up. `unsure`: an earlier try got no answer and nothing since has
 * settled it. A try that may have gone is repeated only inside Azure's window (same id and first-sent, so Azure
 * answers for it); a new window (a fresh first-sent) only when no earlier try can have gone.
 */
export function nextTry(o: { attempts: number; firstTryAt: Date; unsure: boolean; fail: SendFail; now: Date }):
  { retryAt: Date; freshWindow: boolean; unsure: boolean } | { giveUp: string } {
  const unsure = o.unsure || o.fail === "unsure";
  if (o.fail === "final") return { giveUp: "Azure refused it, so it isn't tried again" };
  if (o.attempts >= SEND_ATTEMPTS) return { giveUp: `Tried ${o.attempts} times; not tried again` };
  const soon = o.now.getTime() + 60000;
  const inWindow = soon - o.firstTryAt.getTime() <= SAFE_REPEAT_MS;
  const repeatable = o.fail === "unsure" || o.fail === "down" || o.fail === "server";
  if (unsure) {
    return repeatable && inWindow ? { retryAt: new Date(soon), freshWindow: false, unsure: true }
      : { giveUp: "No answer from Azure, so it may have gone; not sent again, so it can't go twice" };
  }
  if (repeatable && o.attempts === 1 && inWindow) return { retryAt: new Date(soon), freshWindow: false, unsure: false };
  return { retryAt: new Date(Math.max(o.now.getTime() + 10 * 60000, o.firstTryAt.getTime() + FORGOTTEN_MS)), freshWindow: true, unsure: false };
}
/** A stable GUID for an email's Repeatability-Request-Id, from its log row. */
export function repeatId(seed: string): string {
  const h = createHash("sha256").update(seed, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ---------------------------------------------------------------- a raw email (the reply read from the inbox)
/** Headers (lower-case names) and the plain-text body of a raw RFC 822 message. */
export function parseMessage(raw: string): { headers: Record<string, string>; text: string } {
  const sep = raw.search(/\r?\n\r?\n/);
  const head = sep < 0 ? raw : raw.slice(0, sep);
  const body = sep < 0 ? "" : raw.slice(sep).replace(/^\r?\n\r?\n/, "");
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) { const k = line.slice(0, i).trim().toLowerCase(); if (!(k in headers)) headers[k] = decodeWords(line.slice(i + 1).trim()); }
  }
  return { headers, text: textOf(headers, body) };
}
function textOf(headers: Record<string, string>, body: string): string {
  const type = (headers["content-type"] ?? "text/plain").toLowerCase();
  if (type.startsWith("multipart/")) {
    const b = (headers["content-type"] ?? "").match(/boundary="?([^";]+)"?/i)?.[1];
    if (!b) return "";
    const parts = body.split(`--${b}`).slice(1).filter((p) => !p.startsWith("--"));
    let html = "";
    for (const part of parts) {
      const m = parseMessage(part.replace(/^\r?\n/, ""));
      const t = (m.headers["content-type"] ?? "text/plain").toLowerCase();
      if (t.startsWith("text/plain") || t.startsWith("multipart/")) { if (m.text.trim()) return m.text; }
      else if (t.startsWith("text/html") && !html) html = m.text;
    }
    return html;
  }
  const decoded = decodeBody(body, headers["content-transfer-encoding"] ?? "");
  if (!type.startsWith("text/html")) return decoded;
  // An HTML-only reply quotes in a blockquote (or Gmail's and Outlook's quote blocks), which loses its ">" once the
  // tags go: what's quoted is cut here, so a quoted 'Reply "send reminder"' never counts.
  const cut = decoded.search(/<blockquote\b|<div[^>]*class=["']?[^"'>]*\bgmail_quote|<div[^>]*id=["']?(divRplyFwdMsg|appendonsend)\b/i);
  const html = cut >= 0 ? decoded.slice(0, cut) : decoded;
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
function decodeBody(body: string, cte: string): string {
  const e = cte.trim().toLowerCase();
  if (e === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (e === "quoted-printable") return qp(body);
  return body;
}
function qp(s: string): string {
  const bytes: number[] = [];
  const t = s.replace(/=\r?\n/g, "");
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { bytes.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else for (const b of Buffer.from(t[i], "utf8")) bytes.push(b);
  }
  return Buffer.from(bytes).toString("utf8");
}
function decodeWords(v: string): string {
  return v.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, _cs, enc, data) =>
    enc.toLowerCase() === "b" ? Buffer.from(data, "base64").toString("utf8") : qp(data.replace(/_/g, " ")));
}

