// The Growth Fellowship desk's rules without the database: dates (weeks run Wednesday to Tuesday, India time),
// what a post may be, how a fellow's weeks count, what counts as a miss, and the versions that keep a save from
// overwriting newer work. No imports, so scripts/fellowship-desk.test.mjs tests the very code the admin runs.
// fellowship.server.ts and ugc-creators.server.ts use these (and re-export what other modules import from them).

const DAY = 86400000;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const IST_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });

/** "YYYY-MM-DD" for a moment, in India time. */
export function istDate(t: Date | string | number = new Date()): string {
  return IST_DATE.format(new Date(t));
}

/** The Wednesday of the week a "YYYY-MM-DD" date falls in: weeks run Wednesday to Tuesday (the founder, 5 Nov 2026). */
export function weekOf(day: string): string {
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  const t = Date.UTC(y, m - 1, d);
  const dow = (new Date(t).getUTCDay() + 4) % 7; // Wednesday = 0
  return new Date(t - dow * DAY).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY).toISOString().slice(0, 10);
}

export const isDay = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DEFAULT_POSTING_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
/** The programme's posting days (rules.postingDays), Monday to Friday when it names none. */
export function postingDaysOf(days: unknown): string[] {
  const list = Array.isArray(days) ? days.map(String).filter((d) => DAY_NAMES.includes(d)) : [];
  return list.length ? DAY_NAMES.filter((d) => list.includes(d)) : DEFAULT_POSTING_DAYS;
}
export const dayNameOf = (day: string) => DAY_LONG[new Date(`${day}T00:00:00Z`).getUTCDay()];
/** Whether fellows post on this day (a post never goes on a weekend under the default rules). */
export const onPostingDay = (day: string, postingDays?: unknown) => postingDaysOf(postingDays).includes(DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()]);
/** "Thursday 17 Dec is not a posting day: fellows post Mon, Tue, Wed, Thu, Fri." */
export function notPostingDay(day: string, postingDays?: unknown): string {
  return `${dayNameOf(day)} ${day} isn't a posting day: fellows post ${postingDaysOf(postingDays).join(", ")}.`;
}

// ---------------------------------------------------------------------------
// Programme rules
// ---------------------------------------------------------------------------

// The founder (4 Nov 2026): no 2-week certificate, and the 12-week milestone is a hiring opportunity for top performers.
export const MILESTONES = [
  { id: "month", weeks: 4, name: "1-month fellowship certificate", detail: "A certificate for your first month in the Studojo Growth Fellowship." },
  { id: "outreach", weeks: 8, name: "The new outreach tool", detail: "Exclusive access to Studojo's new outreach tool." },
  { id: "long", weeks: 12, name: "Hiring opportunity for top performers", detail: "Top performers are considered for roles at Studojo or referred to people hiring in our network." },
] as const;

export const jsonOf = <T,>(v: unknown, fallback: T): T => {
  if (v == null) return fallback;
  if (typeof v === "string") { try { return JSON.parse(v) as T; } catch { return fallback; } }
  return v as T;
};

/** A fellow's own weekly plan in place of the programme's: how many posts, and how many of them Studojo posts. */
export interface FellowPlan { postsPerWeek: number; studojoPerWeek: number }
export const planOf = (v: unknown): FellowPlan | null => {
  const o = jsonOf<Record<string, unknown> | null>(v, null);
  const posts = Number(o?.postsPerWeek), studojo = Number(o?.studojoPerWeek);
  if (!Number.isInteger(posts) || posts < 1 || posts > 7 || !Number.isInteger(studojo) || studojo < 0 || studojo > posts) return null;
  return { postsPerWeek: posts, studojoPerWeek: studojo };
};
/**
 * The programme's rules with this fellow's own plan on top. A friend never gets Studojo posts, whatever the plan says.
 * A week has only so many posting days (audit, 12 Dec 2026: a plan of 6 or 7 a week could only be met on weekends),
 * so a plan never asks for more posts than that.
 */
export const rulesFor = <R extends { postsPerWeek: number; postingDays?: unknown }>(f: { plan: FellowPlan | null; friend?: boolean }, rules: R): R => {
  const most = postingDaysOf(rules.postingDays).length;
  const posts = f.plan ? Math.min(f.plan.postsPerWeek, most) : rules.postsPerWeek;
  const own = f.plan ? { ...rules, postsPerWeek: posts, studojoPerWeek: Math.min(f.plan.studojoPerWeek, posts) } : rules;
  return f.friend ? { ...own, studojoPerWeek: 0 } : own;
};

/** How many of a fellow's weekly posts are Studojo posts, when the team has set it (ugc_programme.rules.studojoPerWeek). */
export const studojoPerWeek = (rules: object): number | null => {
  const n = Number((rules as Record<string, unknown>).studojoPerWeek);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

// ---------------------------------------------------------------------------
// Rules for every post Claude writes or the team edits
// ---------------------------------------------------------------------------

export const POST_MAX = 3000; // LinkedIn's limit for one post
const PHOTO_IDEA_MIN = 12;
const SAME_POST = 0.5; // share of three-word runs that makes a post a repeat

/** Three-word runs, for catching a post that repeats one already written. */
export function runs(text: string): Set<string> {
  const w = String(text).toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 3 <= w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
}
export function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size < 8 || b.size < 8) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / Math.min(a.size, b.size);
}

export interface CheckContext {
  today: string;
  fellow: { id: number; name: string; friend?: boolean };
  /** This fellow's posts and drafts (for one-a-day and the week's mix) and earlier posts (for repeats). */
  own: { id: string; due?: string; kind?: string; title: string; body: string }[];
  /** Other fellows' posts and drafts from the last 60 days. */
  others: { owner: string; title: string; body: string }[];
  /** Every other fellow's full name. */
  otherNames: string[];
  /** Each week's posts: this many Studojo and this many personal. */
  mix: WeekMix;
  /** The days fellows post on (rules.postingDays); Monday to Friday when missing. */
  postingDays?: string[];
}
export interface CheckOptions { skipId?: string; extra?: { title: string; body: string; due: string; kind: string }[]; allowPast?: boolean; strict?: boolean }

/** Every week (Wednesday to Tuesday) has exactly 2 Studojo posts and 3 personal ones (the founder, 2 and 8 Nov 2026). */
export interface WeekMix { studojo: number; personal: number }
export function weekMix(rules: { postsPerWeek: number }): WeekMix {
  const studojo = studojoPerWeek(rules) ?? 2;
  return { studojo, personal: Math.max(0, rules.postsPerWeek - studojo) };
}
export const mixLine = (m: WeekMix) => `Every week (Wednesday to Tuesday) has exactly ${m.studojo === 0 ? `${m.personal} personal ${m.personal === 1 ? "post" : "posts"} and no Studojo posts` : `${m.studojo} Studojo and ${m.personal} personal posts`}.`;
const friendOnly = (name: string) => `${name} is a friend, not a fellow: personal posts only.`;

/**
 * A week that hasn't started yet and doesn't come out at exactly the mix once
 * this batch is in, in plain words, or null. So a fellow's week is written in
 * one batch. The week under way only has to stay within the mix (problemWith).
 */
export function weekShort(made: { due: string; kind: string }[], ctx: CheckContext): string | null {
  const thisWeek = weekOf(ctx.today);
  for (const week of [...new Set(made.map((x) => weekOf(x.due)))].sort()) {
    if (week <= thisWeek) continue;
    const all = [...ctx.own.filter((p) => p.due && weekOf(p.due) === week), ...made.filter((x) => weekOf(x.due) === week)];
    const studojo = all.filter((p) => p.kind === "studojo").length, personal = all.filter((p) => p.kind === "personal").length;
    if (studojo !== ctx.mix.studojo || personal !== ctx.mix.personal) {
      return `The week of ${week} would have ${studojo} Studojo and ${personal} personal posts for ${ctx.fellow.name}. ${mixLine(ctx.mix)} Send their whole week in one batch.`;
    }
  }
  return null;
}

/**
 * The problem with one post, in plain words, or null. `strict` (Claude's
 * writing) adds the repeat and other-fellow checks; the team's own edits skip
 * them. Ids in `own` are "p<id>" for posts, "d<id>" for drafts, "e<id>" for
 * earlier posts.
 */
export function problemWith(x: { title: string; body: string; kind: string; due: string; photoIdea?: string }, ctx: CheckContext, o: CheckOptions = {}): string | null {
  const name = x.title ? `"${x.title}"` : "A post";
  if (x.title.length < 2) return "Every post needs a short title.";
  if (x.body.length < (o.strict ? 80 : 20)) return `${name}: the post text is missing or too short.`;
  if (x.body.length > POST_MAX) return `${name} is ${x.body.length} characters. LinkedIn allows ${POST_MAX}.`;
  if (x.kind !== "studojo" && x.kind !== "personal") return `${name}: the type must be "studojo" or "personal".`;
  if (x.kind === "studojo" && ctx.fellow.friend) return friendOnly(ctx.fellow.name);
  // The partnership line on Studojo posts is optional (the team's decision, 4 Nov 2026).
  if (!isDay(x.due)) return `${name}: the due date must be a date like 2026-11-03.`;
  if (!o.allowPast && x.due < ctx.today) return `${name}: ${x.due} has already passed.`;
  // Posts go up on the programme's posting days only (audit, 12 Dec 2026: weekend dates were let through).
  if (!onPostingDay(x.due, ctx.postingDays)) return `${name}: ${notPostingDay(x.due, ctx.postingDays)}`;
  const extra = o.extra ?? [];
  const taken = ctx.own.some((p) => p.id !== o.skipId && p.due === x.due) || extra.some((p) => p.due === x.due);
  if (taken) return `${name}: ${ctx.fellow.name} already has a post due on ${x.due}. One post a day.`;
  const week = weekOf(x.due);
  const sameKind = [...ctx.own.filter((p) => p.id !== o.skipId), ...extra].filter((p) => p.due && p.kind === x.kind && weekOf(p.due) === week).length + 1;
  if (sameKind > (x.kind === "studojo" ? ctx.mix.studojo : ctx.mix.personal)) {
    return `${name}: the week of ${week} would have ${sameKind} ${x.kind === "studojo" ? "Studojo" : "personal"} posts for ${ctx.fellow.name}. ${mixLine(ctx.mix)}`;
  }
  if (o.strict) {
    // No post goes up without a photo (the founder, 3 Nov 2026), so Claude says which of the fellow's own photos fits.
    if ((x.photoIdea ?? "").length < PHOTO_IDEA_MIN) {
      return `${name}: add "photoIdea", one sentence on which of their own photos to post with it (for example "a photo of you and your team at the hackathon"). Fellows can't post without a photo.`;
    }
    // The fellow reads photoIdea on their page (the founder, 7 Nov 2026), so it's said to them, not about them.
    const first = ctx.fellow.name.trim().split(/\s+/)[0] ?? "";
    if (/\b(she|her|hers|herself|he|him|his|himself)\b/i.test(x.photoIdea ?? "") || (first.length > 1 && new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(x.photoIdea ?? ""))) {
      return `${name}: write "photoIdea" to the fellow, who reads it on their page: "you" and "your", not their name, she or he (for example "A photo of you at your desk, or any photo from your internship"). Suggest a photo they very likely already have on their phone.`;
    }
    const mine = runs(x.body);
    for (const p of extra) if (overlap(mine, runs(p.body)) >= SAME_POST) return `${name} repeats too much of another post in this batch ("${p.title}"). Write it fresh.`;
    for (const p of ctx.own) if (p.id !== o.skipId && overlap(mine, runs(p.body)) >= SAME_POST) return `${name} repeats too much of their post "${p.title || "from before the dashboard"}". Write it fresh.`;
    for (const p of ctx.others) if (overlap(mine, runs(p.body)) >= SAME_POST) return `${name} repeats too much of ${p.owner}'s post "${p.title}". Write it fresh.`;
    // A fellow's details must never end up in another fellow's post.
    const text = `${x.title}\n${x.body}`;
    for (const n of ctx.otherNames) {
      if (!/\s/.test(n.trim())) continue;
      const re = new RegExp(`\\b${n.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}\\b`, "i");
      if (re.test(text)) return `${name} mentions ${n.trim()}, another fellow. Each post may only use its own fellow's material.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// A post's status: 'ready' (approved, on the fellow's page), 'posted', or 'blocked' (taken back by the team, on hold).
// The queue retires old missed personal posts beyond a two-week backlog ('retired', review.retired = { at, why:
// "backlog" }; the founder, 12 Dec 2026): those are gone from the fellow's page and from every count here. Any other
// status is treated the same way: never as ready.
// ---------------------------------------------------------------------------

export const POST_STATUSES = ["ready", "posted", "blocked"] as const;
/** On the fellow's page (ready, posted or on hold): the posts every view and count works from. */
export const isLivePost = (p: { status: string }) => (POST_STATUSES as readonly string[]).includes(p.status);

/**
 * This fellow's posts as the post checks see them (problemWith): each live post takes its day and counts in its
 * week; a retired post takes no day and no place in the week, though it still counts for repeats.
 */
export function checkPosts(posts: { id: number; status: string; due: string; kind: string; title: string; body: string }[]): CheckContext["own"] {
  return posts.map((p) => (isLivePost(p) ? { id: `p${p.id}`, due: p.due, kind: p.kind, title: p.title, body: p.body } : { id: `p${p.id}`, title: p.title, body: p.body }));
}

// ---------------------------------------------------------------------------
// Misses. The queue (fellowship-rollover.server.ts) moves a missed post up the calendar, so its due date is never
// in the past for long: a miss is read from the post's review.moved (why "missed"; before moves said why, a move
// made after its day had passed, as the calendar's week grid reads it), or a post still sitting past its day.
// ---------------------------------------------------------------------------

export interface Move { from: string; to: string; at: string; why?: string }
/**
 * A move that records a miss: one the queue logged as "missed". Moves for other reasons ("pushed", "studojo first",
 * "off day", "paused", "waiting") aren't. A move from before moves said why is a miss when its day had passed.
 */
export const isMissMove = (m: Move | null | undefined): boolean =>
  !!m && typeof m.from === "string" && (m.why ? m.why === "missed" : typeof m.at === "string" && m.from < istDate(m.at));

export interface MissPost { status: string; due: string; review?: { moved?: Move[] | null } | null }
/** Every day this post was due and didn't go up, oldest first. A retired post (or any status not on the page) has none. */
export function missDays(p: MissPost, today: string): string[] {
  if (!isLivePost(p)) return [];
  const days = (p.review?.moved ?? []).filter(isMissMove).map((m) => m.from);
  if (p.status === "ready" && p.due < today) days.push(p.due);
  return [...new Set(days)].sort();
}
/** The first day this post was missed, or null if it never was. */
export const missedOn = (p: MissPost, today: string): string | null => missDays(p, today)[0] ?? null;
/** Missed and still not up: past due. A post on hold (blocked) is the team's, never past due. */
export const pastDue = (p: MissPost, today: string): boolean => p.status === "ready" && missedOn(p, today) != null;

// ---------------------------------------------------------------------------
// A fellow's weeks
// ---------------------------------------------------------------------------

export interface StandingPost extends MissPost {
  /** The day it was first meant for, when it has moved up the calendar; weeks are counted by it. */
  planned: string | null;
  copiedAt: string | null; postedAt: string | null; metricsAt: string | null; impressions: number | null;
}

/**
 * A fellow's week-by-week standing, from their posts (same rules as the fellow's page). A paused fellow's open posts
 * aren't due or missed (their page shows no posts while paused), though their weeks still count as they stand.
 */
export function standing(allPosts: StandingPost[], today: string, postsPerWeek: number, paused = false, now: number = Date.now()) {
  // Retired posts (and any status not on the page) count nowhere.
  const posts = allPosts.filter(isLivePost);
  const isPosted = (p: StandingPost) => p.status === "posted";
  const imp = (p: StandingPost) => p.impressions ?? 0;
  const thisWeek = weekOf(today);
  const byWeek = new Map<string, StandingPost[]>();
  // By the week a post was first meant for: a missed post that moved up the calendar still counts against that week.
  for (const p of posts) { const w = weekOf(p.planned ?? p.due); if (!byWeek.has(w)) byWeek.set(w, []); byWeek.get(w)!.push(p); }
  // A blocked post is neither posted nor due (the fellow can't post it): a week is complete once its other posts are
  // up. A week where every post is blocked has nothing on the fellow's page, so, as there, it ends the run (audit,
  // 12 Dec 2026: the admin skipped such a week and showed a longer run than the fellow's page).
  const live = (ps: StandingPost[] | undefined) => (ps ?? []).filter((p) => p.status !== "blocked");
  const complete = (w: string) => { const ps = live(byWeek.get(w)); return ps.length > 0 && ps.every(isPosted); };
  let run = complete(thisWeek) ? 1 : 0;
  for (let w = addDays(thisWeek, -7); complete(w); w = addDays(w, -7)) run++;
  const completedWeeks = [...byWeek.keys()].filter(complete).length;
  const dueOf = (ps: StandingPost[] | undefined) => live(ps).filter((p) => !paused || isPosted(p));
  const due = dueOf(byWeek.get(thisWeek));
  const lastWeek = dueOf(byWeek.get(addDays(thisWeek, -7)));
  const posted = posts.filter(isPosted);
  const weekday = Math.round((Date.parse(today) - Date.parse(thisWeek)) / DAY);
  const activity = posts.flatMap((p) => [p.copiedAt, p.postedAt, p.metricsAt]).filter((t): t is string => !!t).sort();
  const next = MILESTONES.find((m) => completedWeeks < m.weeks) ?? null;
  return {
    thisWeek: { due: due.length, posted: due.filter(isPosted).length, missed: due.filter((p) => pastDue(p, today)).length },
    lastWeek: { due: lastWeek.length, posted: lastWeek.filter(isPosted).length },
    run, completedWeeks, postsPublished: posted.length, impressions: posted.reduce((s, p) => s + imp(p), 0),
    awaitingNumbers: posted.filter((p) => p.impressions == null && p.postedAt && Date.parse(p.postedAt) < now - 7 * DAY).length,
    atRisk: !paused && due.length > 0 && due.filter(isPosted).length === 0 && due.some((p) => missedOn(p, today) != null) && weekday >= 1,
    lastActivity: activity.length ? activity[activity.length - 1] : null,
    nextMilestone: next ? { id: next.id, name: next.name, weeksToGo: next.weeks - completedWeeks } : null,
    milestonesReached: MILESTONES.filter((m) => completedWeeks >= m.weeks).map((m) => m.id),
    postsPerWeek,
  };
}

// The same rules over raw rows, for /ugc-creators. A post belongs to the week of its due date (the day it was first
// meant for, once it has moved). A week is complete when it has posts and every one of them is posted. The run is the
// complete weeks in a row counting back from last week, plus this week once it is complete (an unfinished current
// week does not break the run yet).

export interface PostRow {
  id: number;
  creator_id: number;
  title: string;
  body: string;
  kind: string;
  due_date: string;
  /** The day it was first meant for, when it has moved up the calendar since; weeks are counted by it. */
  planned_due?: string | Date | null;
  /** 'ready' (approved, on their page), 'posted', or 'blocked' (taken back by the team). */
  status: string;
  copied_at: string | null;
  own_line: string | null;
  posted_at: string | null;
  post_url: string | null;
  impressions: number | null;
  reactions: number | null;
  comments: number | null;
  screenshot_url: string | null;
  metrics_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatorStats {
  thisWeek: { start: string; due: number; posted: number };
  completedWeeks: number;
  run: number;
  postsPublished: number;
  impressions: number;
  /** Posted 7+ days ago and still without numbers. */
  awaitingNumbers: number;
  /** Posts due this week, none posted, and it is Wednesday or later. */
  atRisk: boolean;
  lastActivity: string | null;
  nextMilestone: { id: string; name: string; weeksToGo: number } | null;
  milestonesReached: string[];
}

// db.execute (drizzle) hands DATE and TIMESTAMPTZ back as text, but plain pg
// hands back Date objects; accept both so the numbers never depend on the driver.
const dayOf = (v: unknown): string => (v instanceof Date ? istDate(v) : String(v).slice(0, 10));
const msOf = (v: unknown): number => (v instanceof Date ? v.getTime() : v ? new Date(String(v)).getTime() : NaN);

export function creatorStats(allPosts: PostRow[], now: Date = new Date()): CreatorStats {
  const today = istDate(now);
  const thisWeek = weekOf(today);
  // A 'blocked' post was taken back by the team after approval. It is not posted, and it is never the fellow's miss:
  // it doesn't count as due. A week whose posts are all blocked has nothing on the fellow's page, so, as there, it
  // ends the run (audit, 12 Dec 2026).
  // Retired posts (and any status not on the page) count nowhere either.
  const posts = allPosts.filter((p) => p.status === "ready" || p.status === "posted");
  // A post belongs to the week it was first meant for, even after it moved up the calendar.
  const weekOfPost = (p: PostRow) => weekOf(dayOf(p.planned_due ?? p.due_date));
  const byWeek = new Map<string, PostRow[]>();
  for (const p of posts) {
    const w = weekOfPost(p);
    if (!byWeek.has(w)) byWeek.set(w, []);
    byWeek.get(w)!.push(p);
  }
  const complete = (w: string) => {
    const ps = byWeek.get(w);
    return Boolean(ps && ps.length && ps.every((p) => p.status === "posted"));
  };
  let run = complete(thisWeek) ? 1 : 0;
  for (let w = addDays(thisWeek, -7); complete(w); w = addDays(w, -7)) run++;
  const completedWeeks = [...byWeek.keys()].filter(complete).length;

  const due = byWeek.get(thisWeek) ?? [];
  const postedThisWeek = due.filter((p) => p.status === "posted").length;
  const weekday = Math.round((Date.parse(today) - Date.parse(thisWeek)) / DAY);

  const posted = posts.filter((p) => p.status === "posted");
  const sevenDaysAgo = now.getTime() - 7 * DAY;
  const activity = posts
    .flatMap((p) => [p.copied_at, p.posted_at, p.metrics_at])
    .map(msOf)
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);

  const next = MILESTONES.find((m) => completedWeeks < m.weeks) ?? null;
  return {
    thisWeek: { start: thisWeek, due: due.length, posted: postedThisWeek },
    completedWeeks,
    run,
    postsPublished: posted.length,
    impressions: posted.reduce((s, p) => s + (p.impressions ?? 0), 0),
    awaitingNumbers: posted.filter((p) => p.impressions === null && p.posted_at && msOf(p.posted_at) < sevenDaysAgo).length,
    atRisk: due.length > 0 && postedThisWeek === 0 && weekday >= 2,
    // Postgres text timestamps ("2026-10-19 13:49:55+05:30") don't parse in
    // every browser; hand the page an ISO string.
    lastActivity: activity.length ? new Date(activity[activity.length - 1]).toISOString() : null,
    nextMilestone: next ? { id: next.id, name: next.name, weeksToGo: next.weeks - completedWeeks } : null,
    milestonesReached: MILESTONES.filter((m) => completedWeeks >= m.weeks).map((m) => m.id),
  };
}

// ---------------------------------------------------------------------------
// Versions: what the reviewer saw. The team's saves send back the version they opened, and the desk refuses a save
// when the thing changed since (Claude revised it, the queue moved it, the fellow sent a version, or a teammate
// saved first), instead of putting the stale copy over the new one (audit, 12 Dec 2026).
// ---------------------------------------------------------------------------

/** A short fingerprint of a text (53-bit cyrb53 and the length). Not for security: only to tell whether it changed. */
export function textVersion(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}-${s.length.toString(36)}`;
}
/** An approved post's version: the fields the team's post editor writes (title, text, type and day). */
export const postVersion = (p: { title: string; body: string; kind: string; due: string }) => textVersion(JSON.stringify([p.title, p.body, p.kind, p.due]));
/** Whether the version a save came with is the one there now. A save without one (a page opened before versions) is stale too. */
export const sameVersion = (seen: unknown, now: string) => typeof seen === "string" && seen.length > 0 && seen === now;

/**
 * Notes added at the end of a field that holds at most `max` characters, or null when they don't fit. Never cut:
 * cutting the end drops the newest notes, and cutting the start drops the team's oldest ones.
 */
export function appendNote(current: string, note: string, max: number): string | null {
  const next = [current.trim(), note.trim()].filter(Boolean).join("\n\n");
  return next.length <= max ? next : null;
}

// ---------------------------------------------------------------------------
// Approve all
// ---------------------------------------------------------------------------

/** A draft "Approve all" takes: waiting for review (not sent back) and not yet past its day. */
export const isApprovable = (d: { status: string; due: string }, today: string) => d.status === "review" && d.due >= today;

/**
 * "Approve all (everyone)": each person (fellow or friend) still on the desk with drafts Approve all would take, and
 * those drafts, earliest due first. Removed fellows are left out, as the desk leaves them out.
 */
export function approvableByPerson<F extends { id: number; name: string; status: string; drafts: { id: number; status: string; due: string }[] }>(
  people: F[],
  today: string,
): { f: F; drafts: F["drafts"][number][] }[] {
  return people
    .filter((f) => f.status !== "removed")
    .map((f) => ({ f, drafts: f.drafts.filter((d) => isApprovable(d, today)).sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id) }))
    .filter((x) => x.drafts.length > 0)
    .sort((a, b) => a.drafts[0].due.localeCompare(b.drafts[0].due) || a.f.name.localeCompare(b.f.name) || a.f.id - b.f.id);
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// A link runs to the next space, angle bracket or quote, and never ends on punctuation that ends a sentence or
// closes a bracket (audit, 12 Dec 2026: `https://x/y"` became href="https://x/y&quot").
const LINK = /https?:\/\/[^\s<>"'“”‘’]*[^\s<>"'“”‘’.,!?;:)\]}]/g;
/** The team's plain-text message as simple HTML: its paragraphs and line breaks, with links clickable. */
export function emailHtml(text: string) {
  const para = (p: string) => {
    let out = "", at = 0;
    for (const m of p.matchAll(LINK)) {
      const u = escapeHtml(m[0]);
      out += `${escapeHtml(p.slice(at, m.index))}<a href="${u}">${u}</a>`;
      at = m.index! + m[0].length;
    }
    return (out + escapeHtml(p.slice(at))).replace(/\n/g, "<br>");
  };
  return `<div style="font:15px/1.55 Arial,Helvetica,sans-serif;color:#1d1d1f">${text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${para(p)}</p>`).join("")}</div>`;
}
