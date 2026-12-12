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

export const PAGE_BASE = "https://studojo.com/fellowship-growth/";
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
/** Missed posts in this many days before the founder hears: 2 (7 Dec 2026: "after they miss posts 2 times i need to get a mail"). */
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
  /** ready, posted or blocked */
  status: string;
  postUrl: string | null; rewriteBody: string | null; rewriteAt: string | null;
  kind?: string;
  /** Days it was missed and moved up the queue (fellowship-queue.ts), oldest first. */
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

/** "RISHABH RAJ" and "rishabh raj" both give "Rishabh". */
export const firstName = (name: string) => {
  const w = name.trim().split(/\s+/)[0] || name;
  return (w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w);
};
export const pageUrl = (f: { slug: string | null }) => (f.slug ? PAGE_BASE + f.slug : null);
const isUp = (p: PostRow) => p.status === "posted";
const counts = (p: PostRow) => p.status !== "blocked";
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** A post was due on `date`: it's due then, or it was missed that day and moved up the queue since. */
export const wasDueOn = (p: PostRow, date: string) => p.due === date || (p.missedFrom ?? []).includes(date);
/** Fellows (not friends) with a post due on `date`, each with that day's posts. */
export function dueOn(s: Snapshot, date: string) {
  return s.fellows.filter((f) => !f.friend).map((f) => ({ fellow: f, posts: s.posts.filter((p) => p.creatorId === f.id && wasDueOn(p, date) && counts(p)) }))
    .filter((x) => x.posts.length > 0);
}
/** Of those, the ones with a post on `date` that isn't up. */
export function notPostedOn(s: Snapshot, date: string) {
  return dueOn(s, date).map((x) => ({ ...x, posts: x.posts.filter((p) => !isUp(p)) })).filter((x) => x.posts.length > 0);
}
/** Stories in before the team can write a fellow's posts (their onboarding email asks for 3). */
export const STORIES_TO_WRITE = 3;
/** Posts and drafts written for a fellow that are due `from` or later and not up yet. */
const aheadOf = (s: Snapshot, f: FellowRow, from: string) =>
  s.posts.filter((p) => p.creatorId === f.id && p.due >= from && !isUp(p) && counts(p)).length + s.drafts.filter((d) => d.creatorId === f.id && d.due >= from).length;

/**
 * Fellows (not friends) with no post on `date`, and why, so the report accounts for every active fellow
 * (10 Dec 2026 audit: "5 of 14" left 16 fellows unmentioned).
 */
export type IdleGroup = "ready" | "few" | "silent" | "paused" | "later" | "friend";
export function noPostOn(s: Snapshot, date: string): { fellow: FellowRow; group: IdleGroup; note: string }[] {
  const due = new Set(dueOn(s, date).map((x) => x.fellow.id));
  return s.fellows.filter((f) => !due.has(f.id)).map((f) => {
    const next = s.posts.filter((p) => p.creatorId === f.id && p.due > date && !isUp(p) && counts(p)).map((p) => p.due).sort()[0];
    const stories = f.stories ?? (f.talkedAt ? STORIES_TO_WRITE : 0);
    // A friend of the team gets no reminders and isn't counted, but is still named (12 Dec 2026: "I want to see this").
    if (f.friend) return { fellow: f, group: "friend" as const, note: next ? `next post ${dayLabel(next)}` : stories ? `${plural(stories, "story", "stories")}, no posts written` : "no stories yet" };
    if (f.skip) return { fellow: f, group: "paused" as const, note: f.skipUntil ? `until ${dayLabel(f.skipUntil)}` : "left out on your request" };
    if (!f.talkedAt) return { fellow: f, group: "silent" as const, note: f.onboardingMailAt ? `onboarding email ${dayLabel(ist(new Date(f.onboardingMailAt)).date)}` : "no onboarding email yet" };
    if (next) return { fellow: f, group: "later" as const, note: `next ${dayLabel(next)}` };
    if (stories < STORIES_TO_WRITE) return { fellow: f, group: "few" as const, note: plural(stories, "story", "stories") };
    return { fellow: f, group: "ready" as const, note: plural(stories, "story", "stories") };
  }).sort((a, b) => a.fellow.name.localeCompare(b.fellow.name));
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
  s.posts.filter((p) => p.creatorId === f.id && (p.createdAt ?? "") > since).length + s.drafts.filter((d) => d.creatorId === f.id && (d.createdAt ?? "") > since).length;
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
  return s.posts.filter((p) => p.rewriteBody && p.rewriteAt && byId.has(p.creatorId)).map((p) => ({ post: p, fellow: byId.get(p.creatorId)! }));
}
export const versionKey = (p: PostRow) => `approval:${p.id}:${Date.parse(p.rewriteAt ?? "")}`;

// ---------------------------------------------------------------- onboarding
/** Their replies since the onboarding email (each reply the inbox read is a log row). */
const repliesOf = (s: Snapshot, f: FellowRow) => s.log.filter((l) => l.kind === "onboard-reply" && l.creatorId === f.id && f.onboardingMailAt && l.createdAt >= f.onboardingMailAt);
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
export const ONBOARD_SUBJECT = "Start talking to your fellowship page";
export function composeOnboard(s: Snapshot, creatorId: number): Email | null {
  const f = s.fellows.find((x) => x.id === creatorId);
  if (!f) return null;
  const o = onboarding(s, f);
  if (!o.active) return null;
  const url = pageUrl(f);
  return {
    subject: ONBOARD_SUBJECT,
    text: [
      `Hi ${firstName(f.name)},`, "",
      o.day === 1 ? "Your fellowship page is ready, but you haven't started talking to it yet." : "Just a reminder: you haven't started talking to your fellowship page yet.",
      "", TALK_LINE, ...(url ? ["", url] : []), "",
      "It takes about 10 minutes. If you're stuck or have a question, just reply to this email.", "", "Team Studojo",
    ].join("\n"),
  };
}
/** A fellow's reply, passed on to the founder. Replying to it answers the fellow. */
export function composeOnboardAlert(f: { name: string }, reply: string, which: ReplyWhich = "onboard", subject?: string | null): Email {
  const theirs = (subject ?? "").replace(/^\s*((re|fwd?)\s*:\s*)+/i, "").trim();
  const isReply = /^\s*re\s*:/i.test(subject ?? "");
  const body = ["", reply.trim() ? `"${reply.trim()}"` : "(an empty email)", ""];
  if (which === "other") {
    const head = isReply ? `${f.name} replied to "${theirs}"` : theirs ? `${f.name} emailed us: "${theirs}"` : `${f.name} emailed us`;
    return { subject: head, text: [`${head}:`, ...body, "Reply to this email to answer them."].join("\n") };
  }
  const what = which === "refill" ? "the new stories reminder" : "the dashboard reminder";
  const about = which === "refill" ? "the reminder to tell their fellowship page new stories" : "the reminder to start talking to their fellowship page";
  return { subject: `${f.name} replied to ${what}`, text: [`${f.name} replied to ${about}:`, ...body, "The daily reminders to them have stopped. Reply to this email to answer them."].join("\n") };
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
  const replied = last && s.log.some((l) => l.kind === "onboard-reply" && l.creatorId === f.id && l.createdAt > last);
  const why = f.friend ? "a friend of the team" : f.skip ? "left out on the founder's request" : !f.email ? "no email on file" : !last ? "hasn't talked to their page yet"
    : s.now.getTime() - Date.parse(last) < STALE_DAYS * 86400000 ? "told their page a story in the last week"
    : !(f.lastWrittenAt && f.lastWrittenAt > last) ? "no posts written since their last story"
    : writtenAhead(s, f) >= f.postsPerWeek ? "a week's posts are written ahead" : replied ? "replied" : "";
  return { active: !why, day: nudges + 1, why: why || "out of stories" };
}
const REFILL_LINE = "Open your page, go to the Talk tab and tell it a few new stories: something from this week, a project, an internship, a conversation that stuck with you.";
export const REFILL_SUBJECT = "Your posts need new stories";
export function composeRefill(s: Snapshot, creatorId: number): Email | null {
  const f = s.fellows.find((x) => x.id === creatorId);
  if (!f) return null;
  const r = refill(s, f);
  if (!r.active) return null;
  const url = pageUrl(f);
  return {
    subject: REFILL_SUBJECT,
    text: [
      `Hi ${firstName(f.name)},`, "",
      r.day === 1 ? "We've written posts from the stories you've told your fellowship page so far, and nothing new has come in for over a week, so we're running out of stories for your next posts." : "Just a reminder: we're out of new stories for your next posts.",
      "", REFILL_LINE, ...(url ? ["", url] : []), "",
      "It takes about 10 minutes. If you're stuck or have a question, just reply to this email.", "", "Team Studojo",
    ].join("\n"),
  };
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
    add({ key: `report:${yesterday}`, kind: "daily-report", audience: "team", to: PRANAV, meta: { reportDate: yesterday }, ...(items.length ? { email: composeReport(items, yesterday, numbersOverdue(s), noPostOn(s, yesterday)) } : { skip: `Nobody had a post due ${dayLabel(yesterday)}` }) });
    // Fellows who have now missed 2 posts: one email to the founder, right after the report.
    const twice = missedTwice(s);
    add({ key: `missed2:${today}`, kind: "missed-twice", audience: "team", to: PRANAV, meta: { misses: twice.flatMap((x) => x.misses.map((m) => m.key)), creatorIds: twice.map((x) => x.fellow.id) },
      ...(twice.length ? { email: composeMissedTwice(twice) } : { skip: `Nobody has missed ${MISSES_TO_TELL} posts` }) });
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
  const dayPlanned = new Set<number>();
  const queuedToday = (fid: number) => dayPlanned.has(fid) || s.log.some((l) => l.key === `fellow-day:${today}:${fid}` && (l.status === "queued" || l.status === "sending"));
  if (posting && inWindow(minutes, AT.fellowEmail, LATE.fellowEmail)) {
    const todo = shuffle(notPostedOn(s, today).filter((x) => x.fellow.email && !x.fellow.skip && !have.has(`fellow-day:${today}:${x.fellow.id}`)), rand);
    for (const x of todo) {
      dayPlanned.add(x.fellow.id);
      add({ key: `fellow-day:${today}:${x.fellow.id}`, kind: "fellow-day", audience: "fellows", to: { key: `fellow-${x.fellow.id}`, name: x.fellow.name, email: x.fellow.email! }, creatorId: x.fellow.id, scheduledFor: nextSlot() });
    }
  }
  // Missed posts (automatic from 10 am the next day, or the founder's "send reminder"): folded into that fellow's
  // 10 am email when it hasn't gone yet, otherwise its own email.
  for (const ask of openAsks(s)) {
    const f = byId.get(ask.creatorId);
    if (!f || f.friend || f.skip || !f.email) continue;
    const willMerge = queuedToday(f.id) || (posting && minutes < AT.fellowEmail && notPostedOn(s, today).some((x) => x.fellow.id === f.id));
    if (willMerge) continue;
    add({ key: `fellow-missed:${ask.reportDate}:${f.id}`, kind: "fellow-missed", audience: "fellows", to: { key: `fellow-${f.id}`, name: f.name, email: f.email }, creatorId: f.id, scheduledFor: nextSlot(), meta: { reportDate: ask.reportDate } });
  }
  // Last week's numbers (8 Dec 2026), the same way as a missed post: due Sunday; from Monday, every weekday until they
  // upload ("daily till they actually submit"), the reminder rides in that day's post email, otherwise it goes on its own.
  if (posting && inWindow(minutes, AT.fellowEmail, LATE.fellowEmail)) {
    const dayEmail = (fid: number) => dayPlanned.has(fid) || s.log.some((l) => l.key === `fellow-day:${today}:${fid}` && (["queued", "sending"].includes(l.status) || WENT(l.status)));
    for (const f of s.fellows) {
      const due = numbersDue(s, f);
      if (!due || have.has(`numbers:${today}:${f.id}`) || dayEmail(f.id)) continue;
      add({ key: `numbers:${today}:${f.id}`, kind: "numbers-nudge", audience: "fellows", to: { key: `fellow-${f.id}`, name: f.name, email: f.email! }, creatorId: f.id, scheduledFor: nextSlot(), meta: { saturday: due.saturday } });
    }
  }
  // Onboarding: one email a day from the day after the onboarding email. A fellow with a 10 am email today gets the
  // line in that email instead (still one email that day); if theirs was skipped because they posted, this goes.
  if (inWindow(minutes, AT.onboarding, LATE.onboarding)) {
    const dayEmail = (fid: number) => dayPlanned.has(fid) || s.log.some((l) => l.key === `fellow-day:${today}:${fid}` && (["queued", "sending"].includes(l.status) || WENT(l.status)));
    for (const f of s.fellows) {
      if (have.has(`onboard:${today}:${f.id}`) || !onboarding(s, f).active || ist(new Date(f.onboardingMailAt!)).date >= today || dayEmail(f.id)) continue;
      add({ key: `onboard:${today}:${f.id}`, kind: "onboard-nudge", audience: "fellows", to: { key: `fellow-${f.id}`, name: f.name, email: f.email! }, creatorId: f.id, scheduledFor: nextSlot() });
    }
    // Out of stories: the same slot and the same rules, its own wording.
    for (const f of s.fellows) {
      if (have.has(`refill:${today}:${f.id}`) || !refill(s, f).active || dayEmail(f.id)) continue;
      add({ key: `refill:${today}:${f.id}`, kind: "refill-nudge", audience: "fellows", to: { key: `fellow-${f.id}`, name: f.name, email: f.email! }, creatorId: f.id, scheduledFor: nextSlot() });
    }
  }
  return out;
}

function shuffle<T>(xs: T[], rand: () => number) {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Missed posts still to remind fellows of, one entry per fellow and day: yesterday's, automatically from 10 am
 * (7 Dec 2026: "start sending reminder mails to people who have missed posts"), and any day the founder asked for
 * with "send reminder". Missed posts that went up since are dropped.
 */
export function openAsks(s: Snapshot) {
  const have = new Set(s.log.map((l) => l.key));
  const out: { reportDate: string; creatorId: number }[] = [];
  const left = new Set(s.fellows.filter((f) => f.skip).map((f) => f.id));
  const { date: today, minutes } = ist(s.now);
  const yesterday = addDays(today, -1);
  if (isPostingDay(yesterday, s.postingDays) && minutes >= AT.fellowEmail) {
    for (const x of notPostedOn(s, yesterday)) {
      if (!x.fellow.email || x.fellow.skip || have.has(`fellow-missed:${yesterday}:${x.fellow.id}`)) continue;
      out.push({ reportDate: yesterday, creatorId: x.fellow.id });
    }
  }
  for (const l of s.log) {
    if (l.kind !== "reminder-request" || l.status !== "received") continue;
    const reportDate = String(l.meta?.reportDate ?? "");
    const ids = Array.isArray(l.meta?.creatorIds) ? (l.meta!.creatorIds as unknown[]).map(Number) : [];
    for (const id of ids) {
      if (left.has(id) || have.has(`fellow-missed:${reportDate}:${id}`) || out.some((o) => o.reportDate === reportDate && o.creatorId === id)) continue;
      if (missedPosts(s, id, reportDate).length) out.push({ reportDate, creatorId: id });
    }
  }
  return out;
}
export const missedPosts = (s: Snapshot, creatorId: number, date: string) => s.posts.filter((p) => p.creatorId === creatorId && wasDueOn(p, date) && counts(p) && !isUp(p));

/**
 * Fellows (not friends, not left out) with MISSES_TO_TELL or more misses in the last MISS_WINDOW_DAYS that the founder
 * hasn't been told about. A miss: a post's day passed without it going up (it moved up the queue, or it's still
 * waiting from before the queue). The same post missed on two days is two misses. Each email covers the misses in it.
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
    const out: { post: PostRow; day: string; key: string }[] = [];
    for (const p of s.posts) {
      if (p.creatorId !== f.id || !counts(p)) continue;
      const ds = new Set(p.missedFrom ?? []);
      if (p.due < today && !isUp(p)) ds.add(p.due);
      for (const d of ds) {
        const key = `${p.id}:${d}`;
        const legacy = toldPosts.get(p.id);
        if (d < from || d >= today || told.has(key) || (legacy && d <= legacy)) continue;
        out.push({ post: p, day: d, key });
      }
    }
    return out.sort((a, b) => a.day.localeCompare(b.day) || a.post.id - b.post.id);
  };
  return s.fellows.filter((f) => !f.friend && !f.skip).map((f) => ({ fellow: f, misses: missesOf(f) }))
    .filter((x) => x.misses.length >= MISSES_TO_TELL).sort((a, b) => b.misses.length - a.misses.length || a.fellow.name.localeCompare(b.fellow.name));
}
export function composeMissedTwice(items: ReturnType<typeof missedTwice>): Email {
  const subject = items.length === 1 ? `${items[0].fellow.name} has missed ${items[0].misses.length} posts` : `${items.length} fellows have missed ${MISSES_TO_TELL} or more posts`;
  const lines = [`${items.length === 1 ? "This fellow has" : "These fellows have"} missed ${MISSES_TO_TELL} or more posts in the last ${MISS_WINDOW_DAYS} days. Missed posts move up their queue, so nothing is lost:`, ""];
  for (const x of items) {
    const url = pageUrl(x.fellow);
    lines.push(`${x.fellow.name}: ${plural(x.misses.length, "missed post")}`, ...x.misses.map((m) => `- ${dayLabel(m.day)}: "${m.post.title}"`),
      `WhatsApp: ${x.fellow.whatsapp || "none on file"}${x.fellow.email ? ` | Email: ${x.fellow.email}` : ""}`, ...(url ? [url] : []), "");
  }
  lines.push(`You'll hear about a fellow again after ${MISSES_TO_TELL} more missed posts.`);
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

/**
 * A fellow email as it goes out: today's posts still not up, plus any day the founder asked to be reminded of.
 * Null when there is nothing left to remind them of (they posted in the meantime).
 */
export function composeFellow(s: Snapshot, kind: "fellow-day" | "fellow-missed", creatorId: number, reportDate?: string): { email: Email; merged: string[]; onboard: boolean; refill: boolean; numbers: string | null } | null {
  const f = s.fellows.find((x) => x.id === creatorId);
  if (!f || f.friend || f.skip) return null;
  const today = ist(s.now).date;
  const todays = kind === "fellow-day" ? missedPosts(s, f.id, today) : [];
  const days = kind === "fellow-missed" ? (reportDate ? [reportDate] : []) : openAsks(s).filter((a) => a.creatorId === f.id).map((a) => a.reportDate);
  const missedAll = days.flatMap((d) => missedPosts(s, f.id, d).map((p) => ({ day: d, post: p })));
  // A missed post that moved up to today is today's post: it's named once, as today's.
  const missed = missedAll.filter((m) => !todays.some((t) => t.id === m.post.id));
  if (!todays.length && !missed.length) return null;
  const url = pageUrl(f);
  const first = firstName(f.name);
  const lines: string[] = [`Hi ${first},`, ""];
  if (todays.length) {
    lines.push(todays.length === 1 ? `Your post for today, "${todays[0].title}", is ready on your fellowship page.` : `Your ${todays.length} posts for today are ready on your fellowship page: ${todays.map((p) => `"${p.title}"`).join(" and ")}.`);
    const moved = todays.filter((p) => (p.missedFrom ?? []).length);
    const was = (d: string) => (d >= addDays(today, -6) ? DOWL[dowOf(d)] : dayLabel(d));
    if (moved.length) lines.push("", moved.length === 1 && todays.length === 1 ? `It was planned for ${was(moved[0].missedFrom![0])} and moved to today, since it wasn't up yet.`
      : `${moved.map((p) => `"${p.title}"`).join(" and ")} ${moved.length === 1 ? "was" : "were"} planned for an earlier day and moved to today, since ${moved.length === 1 ? "it wasn't" : "they weren't"} up yet.`);
    if (missed.length) lines.push("", `Your post for ${missed.map((m) => DOWL[dowOf(m.day)]).filter((v, i, a) => a.indexOf(v) === i).join(" and ")}, ${missed.map((m) => `"${m.post.title}"`).join(" and ")}, isn't up yet either. Please post it today as well.`);
  } else {
    lines.push(`Your post for ${missed.map((m) => DOWL[dowOf(m.day)]).filter((v, i, a) => a.indexOf(v) === i).join(" and ")}, ${missed.map((m) => `"${m.post.title}"`).join(" and ")}, isn't up on LinkedIn yet. It's still on your fellowship page.`);
  }
  if (url) lines.push("", url);
  lines.push("", "Copy it, post it on LinkedIn, then paste the post's link on your page so we know it's up. If you've already posted it, just paste the link.");
  // Still onboarding, and the nudges have started: the day's "talk to your page" line rides in this email.
  const onboard = kind === "fellow-day" && onboarding(s, f).active && ist(new Date(f.onboardingMailAt!)).date < today;
  if (onboard) lines.push("", `One more thing: you haven't started talking to your fellowship page yet. ${TALK_LINE}`);
  const refilling = kind === "fellow-day" && !onboard && refill(s, f).active;
  if (refilling) lines.push("", `One more thing: we're running out of stories for your next posts. ${REFILL_LINE}`);
  // Last week's numbers not in yet: the line rides in every post email until they upload (8 Dec 2026).
  const nums = numbersDue(s, f);
  if (nums) lines.push("", `Also: your LinkedIn numbers for ${weekLabel(nums.saturday)} aren't on your page yet. They were due on Sunday. Upload the file in the Numbers tab: ${numbersUrl(f) ?? "on your fellowship page"}`);
  lines.push("", "Team Studojo");
  const subject = todays.length ? (todays.length === 1 ? "Your post for today" : "Your posts for today") : (missed.length === 1 ? `Your post for ${DOWL[dowOf(missed[0].day)]} isn't up yet` : "Your posts that aren't up yet");
  return { email: { subject, text: lines.join("\n") }, merged: kind === "fellow-day" ? [...new Set(missedAll.map((m) => m.day))] : [], onboard, refill: refilling, numbers: nums?.saturday ?? null };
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
  const { date: today, dow } = ist(s.now);
  if (dow === 0 || dow === 6 || f.friend || f.skip || !f.email) return null;
  const saturday = lastSaturday(today);
  if (!postedIn(s, f, addDays(saturday, -6), saturday)) return null;
  if ((f.uploads ?? []).some((d) => d >= saturday)) return null;
  return { saturday };
}
export const NUMBERS_SUBJECT = "Upload last week's LinkedIn numbers";
/** The reminder on its own, for a day with no post email. Null once they've uploaded. */
export function composeNumbers(s: Snapshot, creatorId: number): Email | null {
  const f = s.fellows.find((x) => x.id === creatorId);
  if (!f) return null;
  const due = numbersDue(s, f);
  if (!due) return null;
  const url = numbersUrl(f);
  return {
    subject: NUMBERS_SUBJECT,
    text: [`Hi ${firstName(f.name)},`, "", `Your LinkedIn numbers for last week (${weekLabel(due.saturday)}) aren't on your fellowship page yet. They were due on Sunday.`, "",
      "Open the Numbers tab on your page and upload LinkedIn's analytics file for last week. The tab shows how to get the file from LinkedIn.", ...(url ? ["", url] : []), "",
      "If you're stuck, just reply to this email.", "", "Team Studojo"].join("\n"),
  };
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
  const subject = items.length === 1 ? `${items[0].fellow.name} hasn't uploaded numbers for ${items[0].weeks.length} weeks` : `${items.length} fellows haven't uploaded numbers for ${MISSES_TO_TELL} or more weeks`;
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
  ["friend", "Friend of the team, no reminders"],
];
export function composeReport(items: ReturnType<typeof dueOn>, date: string, numbers: ReturnType<typeof numbersOverdue> = [], idle: ReturnType<typeof noPostOn> = []): Email {
  const up = items.filter((x) => x.posts.every(isUp));
  const down = items.filter((x) => !x.posts.every(isUp));
  const lines = [`${up.length} of ${plural(items.length, "fellow")} posted their ${dayLabel(date)} post.`];
  if (idle.length) lines.push(`${plural(idle.length, "other fellow")} had no post that day (who and why, at the end).`);
  lines.push("");
  if (down.length) lines.push("Not posted:", ...down.map((x) => `- ${x.fellow.name}: "${x.posts.filter((p) => !isUp(p)).map((p) => p.title).join('", "')}"`), "");
  if (up.length) lines.push("Posted:", ...up.map((x) => `- ${x.fellow.name}${x.posts[0].postUrl ? `: ${x.posts[0].postUrl}` : ""}`), "");
  const reminded = down.filter((x) => !x.fellow.skip), left = down.filter((x) => x.fellow.skip);
  if (reminded.length) lines.push(`The ${plural(reminded.length, "fellow")} who didn't post get a reminder email at 10 am today, inside their email for today's post when they have one. Reply "send reminder" to send them now instead.`);
  if (left.length) lines.push(`No reminder to ${left.map((x) => x.fellow.name).join(" or ")}: left out on your request.`);
  if (down.length) lines.push("");
  if (numbers.length) lines.push(`Last week's LinkedIn numbers not in yet (due Sunday, ${weekLabel(numbers[0].saturday)}). They get a reminder every weekday until they upload:`, ...numbers.map((x) => `- ${x.fellow.name}`), "");
  if (idle.length) {
    lines.push(`No post on ${dayLabel(date)} (${plural(idle.length, "fellow")}):`);
    for (const [g, head] of IDLE_HEADS) {
      const xs = idle.filter((x) => x.group === g);
      if (xs.length) lines.push(`${head}: ${xs.map((x) => `${x.fellow.name} (${x.note})`).join(", ")}`);
    }
  }
  return { subject: `${REPORT_SUBJECT}: ${dayLabel(date)}`, text: lines.join("\n").trim() };
}
export const WHATSAPP_MESSAGE = "Hi! Today's post isn't up on LinkedIn yet. It's ready on your fellowship page. Once it's up, please paste the post's link on your page. Team Studojo";
export function composeWhatsAppList(items: ReturnType<typeof notPostedOn>, date: string): Email {
  return {
    subject: `9 pm WhatsApp: ${plural(items.length, "fellow")} haven't posted today`,
    text: [
      `${plural(items.length, "fellow")} with a post on ${dayLabel(date)} ${items.length === 1 ? "hasn't" : "haven't"} posted yet. Send each of them this message on WhatsApp:`, "",
      "----------", WHATSAPP_MESSAGE, "----------", "",
      ...items.map((x) => `- ${x.fellow.name}: ${x.fellow.whatsapp || "no WhatsApp number on file"}`),
    ].join("\n"),
  };
}
export function composeReplyAck(reportDate: string, names: string[]): Email {
  return names.length ? {
    subject: `Re: ${REPORT_SUBJECT}: ${dayLabel(reportDate)}`,
    text: `Done. Reminder emails are going out to ${names.join(", ")}, one at a time a few minutes apart. Anyone whose email for today hasn't gone yet gets it in that same email.`,
  } : {
    subject: `Re: ${REPORT_SUBJECT}: ${dayLabel(reportDate)}`,
    text: `Everyone who had a post on ${dayLabel(reportDate)} has posted it since, so no reminder went out.`,
  };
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
/** What the founder wrote above the quoted report. */
export function replyText(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*>/.test(l) || /^-+\s*Original Message\s*-+$/i.test(l) || /^\s*From:\s/.test(l)) break;
    if (/^\s*On\b.*\bwrote:\s*$/.test(l) || (/^\s*On\b/.test(l) && /^.*\bwrote:\s*$/.test(lines[i + 1] ?? ""))) break;
    out.push(l);
  }
  return out.join("\n").trim();
}
/** "send reminder", "remind them", "yes send", "go ahead"; not "don't send". */
export function asksForReminder(reply: string): boolean {
  const t = reply.toLowerCase();
  if (/\b(don'?t|do not|no need|stop|cancel|wait|hold)\b/.test(t)) return false;
  return /\b(send|remind|reminder|reminders|nudge|go ahead|do it|yes)\b/.test(t);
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
  return type.startsWith("text/html") ? decoded.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'") : decoded;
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

