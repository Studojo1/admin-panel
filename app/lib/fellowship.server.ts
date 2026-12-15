import db from "~/lib/db.server";
import { deletePhoto, isAnalyticsRef, isPhotoRef, newPhotoRef, PHOTOS_PER_POST, proofRefs, putPhoto } from "~/lib/fellow-proof.server";
import { sendDirectGmail } from "~/lib/gmail-direct.server";
import { sql } from "drizzle-orm";
import { numbersFromFiles, type FileWeek } from "./fellowship-files";
import { weekFileOwed } from "./fellowship-reminders";
import { startRollover } from "./fellowship-rollover.server";
import {
  POST_MAX,
  addDays,
  appendNote,
  approvableByPerson,
  checkPosts,
  dayNameOf,
  emailHtml,
  isDay,
  isApprovable,
  isLivePost,
  istDate,
  jsonOf,
  mixLine,
  missDays,
  missedOn,
  notPostingDay,
  onPostingDay,
  overlap,
  pastDue,
  planOf,
  postVersion,
  problemWith,
  rulesFor,
  runs,
  sameVersion,
  standing,
  studojoPerWeek,
  textVersion,
  weekMix,
  weekOf,
  weekShort,
  type CheckContext,
  type FellowPlan,
  type Move,
} from "./fellowship-desk";
import { HIRING_PIPELINE, PROGRAMME_RULES, ensureCreatorTables, studentLink } from "~/lib/ugc-creators.server";

// The rules themselves live in fellowship-desk.ts (no database, so its tests run the same code); these were
// always exported from here, and other modules import some of them from here.
export { POST_MAX, emailHtml, overlap, planOf, problemWith, rulesFor, runs, standing, weekMix, weekShort } from "./fellowship-desk";
export type { CheckContext, CheckOptions, FellowPlan, WeekMix } from "./fellowship-desk";

// The Growth Fellowship's editorial desk: the calendar the team works from
// (/fellowship-program/calendar) and the connection Vanshika's Claude Code uses to
// write posts (/api/agent). Claude only ever writes drafts. A draft lives in
// ugc_creator_drafts, which no student query reads, and reaches a fellow's page
// only when someone on the team approves it.
//
// Dates: Postgres DATE values are read as text (to_char) so a due day never
// shifts with the server's time zone. Timestamps go out as ISO strings.

const PHOTO_IDEA_MAX = 500;
const REPEAT_WINDOW_DAYS = 60;
const DAY = 86400000;

export type Kind = "personal" | "studojo";
export interface Feedback { id: string; t: string; text: string; by?: string; resolvedAt?: string; reply?: string }
export interface Version { t: string; by: "claude" | "team"; title: string; body: string; note?: string }
/** A post the team took back after approving it: the fellow sees a warning until it's released. */
export interface Block { at: string; by: string; reason: string; releasedAt?: string; releasedBy?: string }
export interface Review {
  draftedAt: string; approvedAt: string; approvedBy: string | null; batch: string | null; angle: string;
  claudeTitle: string; claudeBody: string; editedByTeam: boolean; feedback: Feedback[]; versions: Version[];
  blocked?: Block | null; blocks?: Block[];
  /** Each time the queue moved it up the calendar, and why (fellowship-rollover.server.ts); "missed" is a miss. */
  moved?: Move[];
  /** Set when the queue retired it (status 'retired': an old missed personal post beyond the two-week backlog). */
  retired?: { at: string; why: string } | null;
  /** Photos the team added because the fellow had none (refs in photo_url). */
  teamPhotos?: string[];
  /** Each version the fellow wrote themselves, and what the team did with it. */
  fellowVersions?: FellowVersion[];
}
/** A fellow's own rewrite of an approved post: approved (as final, maybe edited by the team) or the original kept, with a note to them. */
export interface FellowVersion { sentAt: string; text: string; before: string; decidedAt: string; decidedBy: string; final?: string; keptOriginal?: boolean; reply?: string }
export interface Draft {
  id: number; creatorId: number; title: string; body: string; kind: Kind; due: string; angle: string; photoIdea: string;
  status: "review" | "changes"; batch: string | null; feedback: Feedback[]; versions: Version[]; createdAt: string; updatedAt: string;
  /** The day it was first meant for, when the queue has moved it (ugc_creator_drafts.planned_due); approval carries it to the post. */
  planned: string | null;
}
export interface Post {
  id: number; creatorId: number; title: string; body: string; kind: Kind; due: string; status: string;
  /** The day it was first meant for, when a missed post has moved up the calendar (fellowship-rollover.server.ts); weeks are counted by it. */
  planned: string | null;
  copiedAt: string | null; ownLine: string | null; postedAt: string | null; url: string | null;
  impressions: number | null; reactions: number | null; comments: number | null; screenshot: string | null; metricsAt: string | null;
  review: Review | null; insight: string | null; insightAt: string | null; createdAt: string; createdBy: string | null;
  /** What photo fits the post, the photos added to it (refs), and when the fellow said they have none. */
  photoIdea: string | null; photos: string[]; photoHelpAt: string | null;
  /** The post's LinkedIn analytics export, parsed by studojo.com (the latest upload), and every file uploaded (refs). */
  analytics: PostAnalytics | null; analyticsFiles: string[];
  /** The fellow's own version, waiting for the team (the post is locked on their page meanwhile), and the team's note when they kept the original. */
  fellowVersion: { text: string; at: string } | null; versionReply: string | null;
  /** Set when the impressions shown come from the fellow's LinkedIn file rather than typed in (fellowship-files.ts). */
  numbersFromFile?: { uploadedAt: string; periodEnd: string | null } | null;
  /** What the team's post editor opened (postVersion: title, text, type, day); a save over a changed post is refused. */
  version: string;
}
/** studojo.com's parse of a LinkedIn post analytics export (fellow-page side, 3 Nov 2026). */
export interface PostAnalytics {
  uploadedAt: string; file: string; postedOn: string | null; postUrl: string | null;
  metrics: Record<string, number>;
  demographics: Record<string, { value: string; pct: number }[]>;
}
function analyticsOf(v: unknown): PostAnalytics | null {
  const a = jsonOf<Record<string, unknown> | null>(v, null);
  if (!a || typeof a !== "object" || !a.metrics || typeof a.metrics !== "object") return null;
  const metrics = Object.fromEntries(Object.entries(a.metrics as Record<string, unknown>).filter(([, n]) => typeof n === "number" && Number.isFinite(n))) as Record<string, number>;
  const demographics: PostAnalytics["demographics"] = {};
  for (const [k, rows] of Object.entries((a.demographics as Record<string, unknown>) ?? {})) {
    if (Array.isArray(rows)) demographics[k] = rows.filter((r) => r && typeof r.value === "string" && typeof r.pct === "number").map((r) => ({ value: r.value as string, pct: r.pct as number }));
  }
  return {
    uploadedAt: String(a.uploadedAt ?? ""), file: String(a.file ?? ""), postedOn: typeof a.postedOn === "string" ? a.postedOn : null,
    postUrl: typeof a.postUrl === "string" ? a.postUrl : null, metrics, demographics,
  };
}
export interface Fellow {
  id: number; name: string; first: string; slug: string | null; link: string | null; applicationId: number | null;
  college: string | null; field: string | null; cohort: string | null; status: string; email: string | null;
  whatsapp: string | null; linkedin: string | null; joined: string; connectionsAtJoin: number | null;
  learnings: string; teamNotes: string; nudgedAt: string | null;
  /** The versions of the notes and "what works" (textVersion), sent back with a save so it can't wipe what Claude added. */
  teamNotesVersion: string; learningsVersion: string;
  /** The programme they're on when it isn't the fellowship itself ("Internship 2.0"); shown on their page and here. */
  programme: string | null;
  /** Their own posting plan, when the team set one (the founder, 15 Nov 2026); null means the programme's rule. */
  plan: FellowPlan | null;
  /**
   * A friend of the team, not a fellow (24 Nov 2026): personal posts only, no reminders or nudges, not held to
   * the programme's rules and not counted in its numbers. Their drafts are reviewed like anyone's.
   */
  friend: boolean;
  /** Admin-only: taken on as a Growth intern / referred to someone hiring (set on the applicant profile). */
  internAt: string | null; referredAt: string | null;
}
/** What Claude and the team are told about a friend (Fellow.friend). */
export const FRIEND_NOTE = "A fellow marked friend isn't in the programme: personal posts only (no Studojo), no reminders, not counted in programme numbers. Write for them like a fellow otherwise.";
export interface PostInput { title?: unknown; body?: unknown; kind?: unknown; due?: unknown; angle?: unknown; photoIdea?: unknown }
/** The team's edit of a draft, with the version (the draft's updatedAt) the reviewer opened. */
export interface TeamInput extends PostInput { version?: unknown }

// Timestamps arrive as text from this app's db ("2026-10-29 08:47:00.12+00") or as Date objects; send ISO either way.
const iso = (v: unknown): string | null => {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(String(v).trim().replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");
const firstName = (n: string) => n.trim().split(/\s+/)[0] || n;
const newId = () => Math.random().toString(36).slice(2, 10);
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type Exec = { execute: typeof db.execute };

function toFellow(r: Record<string, unknown>): Fellow {
  const name = String(r.full_name ?? "");
  return {
    id: Number(r.id), name, first: firstName(name), slug: (r.slug as string) ?? null, link: studentLink(r.slug as string | null),
    applicationId: r.application_id == null ? null : Number(r.application_id),
    college: (r.college as string) ?? null, field: (r.field as string) ?? null, cohort: (r.cohort as string) ?? null,
    status: String(r.status ?? "active"), email: (r.email as string) ?? null, whatsapp: (r.whatsapp as string) ?? null,
    linkedin: (r.linkedin_url as string) ?? null, joined: String(r.joined_day ?? ""),
    connectionsAtJoin: r.connections_at_join == null ? null : Number(r.connections_at_join),
    learnings: String(r.learnings ?? ""), teamNotes: String(r.team_notes ?? ""), nudgedAt: iso(r.nudged_at), plan: planOf(r.plan),
    teamNotesVersion: textVersion(String(r.team_notes ?? "")), learningsVersion: textVersion(String(r.learnings ?? "")),
    friend: r.friend === true || r.friend === "t" || r.friend === "true",
    internAt: iso(r.intern_at), referredAt: iso(r.referred_at),
    programme: String(r.programme_label ?? "").trim() || null,
  };
}
function toPost(r: Record<string, unknown>): Post {
  return {
    id: Number(r.id), creatorId: Number(r.creator_id), title: String(r.title), body: String(r.body), kind: r.kind === "studojo" ? "studojo" : "personal",
    due: String(r.due), planned: r.planned_due ? String(r.planned_due) : null, status: String(r.status), copiedAt: iso(r.copied_at), ownLine: (r.own_line as string) ?? null, postedAt: iso(r.posted_at),
    url: (r.post_url as string) ?? null, impressions: r.impressions == null ? null : Number(r.impressions),
    reactions: r.reactions == null ? null : Number(r.reactions), comments: r.comments == null ? null : Number(r.comments),
    screenshot: (r.screenshot_url as string) ?? null, metricsAt: iso(r.metrics_at), review: jsonOf<Review | null>(r.review, null),
    insight: (r.insight as string) ?? null, insightAt: iso(r.insight_at), createdAt: iso(r.created_at) ?? "", createdBy: (r.created_by as string) ?? null,
    photoIdea: (r.photo_idea as string) || null, photos: proofRefs((r.photo_url as string) ?? null).filter(isPhotoRef), photoHelpAt: iso(r.photo_help_at),
    analytics: analyticsOf(r.analytics), analyticsFiles: proofRefs((r.analytics_url as string) ?? null).filter(isAnalyticsRef),
    fellowVersion: r.rewrite_body ? { text: String(r.rewrite_body), at: iso(r.rewrite_at) ?? "" } : null, versionReply: (r.rewrite_reply as string) || null,
    version: postVersion({ title: String(r.title), body: String(r.body), kind: String(r.kind), due: String(r.due) }),
  };
}
function toDraft(r: Record<string, unknown>): Draft {
  return {
    id: Number(r.id), creatorId: Number(r.creator_id), title: String(r.title), body: String(r.body), kind: r.kind === "studojo" ? "studojo" : "personal",
    due: String(r.due), angle: String(r.angle ?? ""), photoIdea: String(r.photo_idea ?? ""), status: r.status === "changes" ? "changes" : "review", batch: (r.batch as string) ?? null,
    feedback: jsonOf<Feedback[]>(r.feedback, []), versions: jsonOf<Version[]>(r.versions, []), createdAt: iso(r.created_at) ?? "", updatedAt: iso(r.updated_at) ?? "",
    planned: isDay(String(r.planned_due ?? "").slice(0, 10)) ? String(r.planned_due).slice(0, 10) : null,
  };
}

const FELLOW_COLS = sql`id, application_id, slug, full_name, email, whatsapp, linkedin_url, college, field, cohort, status,
  connections_at_join, to_char(joined_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS joined_day, learnings, team_notes, nudged_at, plan, friend, intern_at, referred_at, programme_label`;
const POST_COLS = sql`id, creator_id, title, body, kind, to_char(due_date, 'YYYY-MM-DD') AS due, to_char(planned_due, 'YYYY-MM-DD') AS planned_due, status, copied_at, own_line, posted_at,
  post_url, impressions, reactions, comments, screenshot_url, metrics_at, review, insight, insight_at, created_at, created_by,
  photo_idea, photo_url, photo_help_at, analytics_url, analytics, rewrite_body, rewrite_at, rewrite_reply`;
// planned_due is read through to_jsonb, so the drafts load the same before and after the queue's ensure step adds the column.
const DRAFT_COLS = sql`id, creator_id, title, body, kind, to_char(due_date, 'YYYY-MM-DD') AS due, angle, photo_idea, status, batch, feedback, versions, created_at, updated_at,
  to_jsonb(ugc_creator_drafts) ->> 'planned_due' AS planned_due`;

export async function programmeRules(ex: Exec = db) {
  const r = (await ex.execute(sql`SELECT rules FROM ugc_programme WHERE id = 1`)).rows[0] as { rules?: typeof PROGRAMME_RULES } | undefined;
  return { ...PROGRAMME_RULES, ...jsonOf<Partial<typeof PROGRAMME_RULES>>(r?.rules, {}) };
}
async function fellows(ex: Exec = db) {
  return (await ex.execute(sql`SELECT ${FELLOW_COLS} FROM ugc_creators ORDER BY full_name`)).rows.map((r) => toFellow(r as Record<string, unknown>));
}
async function fellow(id: number, ex: Exec = db) {
  const r = (await ex.execute(sql`SELECT ${FELLOW_COLS} FROM ugc_creators WHERE id = ${id}`)).rows[0];
  return r ? toFellow(r as Record<string, unknown>) : null;
}
async function postsOf(id: number | null, ex: Exec = db) {
  const q = id == null ? sql`SELECT ${POST_COLS} FROM ugc_creator_posts ORDER BY due_date, id` : sql`SELECT ${POST_COLS} FROM ugc_creator_posts WHERE creator_id = ${id} ORDER BY due_date, id`;
  return (await ex.execute(q)).rows.map((r) => toPost(r as Record<string, unknown>));
}
async function draftsOf(id: number | null, ex: Exec = db) {
  const q = id == null ? sql`SELECT ${DRAFT_COLS} FROM ugc_creator_drafts ORDER BY due_date, id` : sql`SELECT ${DRAFT_COLS} FROM ugc_creator_drafts WHERE creator_id = ${id} ORDER BY due_date, id`;
  return (await ex.execute(q)).rows.map((r) => toDraft(r as Record<string, unknown>));
}
async function earlierPostsOf(id: number, ex: Exec = db) {
  return (await ex.execute(sql`
    SELECT id, title, body, to_char(posted_on, 'YYYY-MM-DD') AS posted_on, url, impressions FROM ugc_creator_earlier_posts WHERE creator_id = ${id} ORDER BY posted_on NULLS LAST, id
  `)).rows as { id: number; title: string | null; body: string; posted_on: string | null; url: string | null; impressions: number | null }[];
}
async function storiesOf(id: number | null, ex: Exec = db) {
  const q = id == null
    ? sql`SELECT id, creator_id, prompt, text, spoken, created_at, coach, reply_to FROM ugc_creator_stories ORDER BY created_at DESC`
    : sql`SELECT id, creator_id, prompt, text, spoken, created_at, coach, reply_to FROM ugc_creator_stories WHERE creator_id = ${id} ORDER BY created_at DESC`;
  return (await ex.execute(q)).rows.map((r) => {
    const x = r as Record<string, unknown>;
    return {
      id: Number(x.id), creatorId: Number(x.creator_id), prompt: (x.prompt as string) ?? null, text: String(x.text), spoken: !!x.spoken, createdAt: iso(x.created_at) ?? "",
      readBack: readBackOf(x.coach), replyTo: x.reply_to == null ? null : Number(x.reply_to),
    };
  });
}
/** The page's read-back of a talk (written by studojo.com), as Claude needs it: what can become a post and what to leave out. */
function readBackOf(v: unknown): { covers: number[]; usable: string[]; leaveOut: string[] } | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  if (!Array.isArray(c.useful)) return null; // still being read, or not read
  const lines = (a: unknown) => (Array.isArray(a) ? a.filter((t): t is string => typeof t === "string") : []);
  return { covers: Array.isArray(c.parts) ? c.parts.map(Number).filter(Number.isInteger) : [], usable: lines(c.useful), leaveOut: lines(c.skip) };
}
/**
 * When each fellow last did something on their page that isn't a post: shared a story, uploaded a LinkedIn
 * file or updated their connections. "Last active" counts these too, not only copying and posting.
 */
async function lastPageActivity(ex: Exec = db) {
  const rows = (await ex.execute(sql`
    SELECT creator_id, max(t) AS t FROM (
      SELECT creator_id, created_at AS t FROM ugc_creator_stories
      UNION ALL SELECT creator_id, uploaded_at FROM ugc_creator_analytics
      UNION ALL SELECT creator_id, recorded_at FROM ugc_creator_connections
    ) x GROUP BY creator_id
  `)).rows as { creator_id: number; t: unknown }[];
  return new Map(rows.map((r) => [Number(r.creator_id), iso(r.t)] as const).filter((e): e is [number, string] => !!e[1]));
}
/** Every LinkedIn file each fellow uploaded, with the posts it lists: their numbers fill in the fellow's posts. */
async function linkedInFileWeeks(ex: Exec = db) {
  const rows = (await ex.execute(sql`
    SELECT creator_id, uploaded_at, to_char(period_start, 'YYYY-MM-DD') AS period_start, to_char(period_end, 'YYYY-MM-DD') AS period_end, data->'posts' AS posts
    FROM ugc_creator_analytics ORDER BY uploaded_at
  `)).rows as Record<string, unknown>[];
  const by = new Map<number, FileWeek[]>();
  for (const r of rows) {
    const list = jsonOf<unknown[]>(r.posts, []);
    const posts = (Array.isArray(list) ? list : []).map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {})).map((x) => ({
      url: typeof x.url === "string" ? x.url : null,
      publishedOn: typeof x.publishedOn === "string" ? x.publishedOn : null,
      impressions: typeof x.impressions === "number" ? x.impressions : null,
    }));
    const id = Number(r.creator_id);
    if (!by.has(id)) by.set(id, []);
    by.get(id)!.push({ uploadedAt: iso(r.uploaded_at) ?? "", periodStart: (r.period_start as string) ?? null, periodEnd: (r.period_end as string) ?? null, posts });
  }
  return by;
}
/** A fellow's posts with the impressions their LinkedIn files have for them, where those are higher than what was typed in. */
function withFileNumbers(ps: Post[], weeks: FileWeek[] | undefined): Post[] {
  if (!weeks?.length) return ps;
  const found = numbersFromFiles(ps, weeks);
  return ps.map((p) => {
    const n = found.get(p.id);
    if (!n || (p.impressions != null && p.impressions >= n.impressions)) return p;
    return { ...p, impressions: n.impressions, metricsAt: p.metricsAt ?? n.uploadedAt, numbersFromFile: { uploadedAt: n.uploadedAt, periodEnd: n.periodEnd } };
  });
}
/** Each fellow's newest LinkedIn analytics file: when it came in, its period and the account's totals for it. */
export interface LinkedInFile { at: string; periodStart: string | null; periodEnd: string | null; impressions: number | null; membersReached: number | null; newFollowers: number | null }
async function latestLinkedInFiles(ex: Exec = db) {
  const rows = (await ex.execute(sql`
    SELECT DISTINCT ON (creator_id) creator_id, uploaded_at, to_char(period_start, 'YYYY-MM-DD') AS period_start,
      to_char(period_end, 'YYYY-MM-DD') AS period_end, data->'totals' AS totals
    FROM ugc_creator_analytics ORDER BY creator_id, period_end DESC NULLS LAST, uploaded_at DESC
  `)).rows as Record<string, unknown>[];
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return new Map(rows.map((r) => {
    const t = jsonOf<Record<string, unknown>>(r.totals, {});
    const file: LinkedInFile = {
      at: iso(r.uploaded_at) ?? "", periodStart: (r.period_start as string) ?? null, periodEnd: (r.period_end as string) ?? null,
      impressions: n(t.impressions), membersReached: n(t.membersReached), newFollowers: n(t.newFollowers),
    };
    return [Number(r.creator_id), file] as const;
  }));
}
async function latestConnections(ex: Exec = db) {
  const rows = (await ex.execute(sql`
    SELECT DISTINCT ON (creator_id) creator_id, connections FROM ugc_creator_connections ORDER BY creator_id, recorded_at DESC
  `)).rows as { creator_id: number; connections: number }[];
  return new Map(rows.map((r) => [Number(r.creator_id), Number(r.connections)]));
}

// ---------------------------------------------------------------------------
// Rules for every post Claude writes or the team edits
// ---------------------------------------------------------------------------

// The checks themselves are problemWith and weekShort (fellowship-desk.ts).

const weekRule = (rules: { postsPerWeek: number }, friend = false) =>
  `${friend ? "This is a friend of the team, not a fellow: personal posts only, never a Studojo post. " : ""}${mixLine(weekMix(rules))} A batch must leave each week that hasn't started at exactly that, so write a fellow's whole week at once.`;

async function checkContext(fellowId: number, ex: Exec): Promise<CheckContext | null> {
  const f = await fellow(fellowId, ex);
  if (!f) return null;
  const since = istDate(Date.now() - REPEAT_WINDOW_DAYS * DAY);
  const own = [
    // A retired post takes no day and no place in its week (checkPosts), but still counts for repeats.
    ...checkPosts(await postsOf(fellowId, ex)),
    ...(await draftsOf(fellowId, ex)).map((d) => ({ id: `d${d.id}`, due: d.due, kind: d.kind, title: d.title, body: d.body })),
    ...(await earlierPostsOf(fellowId, ex)).map((e) => ({ id: `e${e.id}`, title: e.title ?? "", body: e.body })),
  ];
  const others = (await ex.execute(sql`
    SELECT c.full_name AS owner, p.title, p.body FROM ugc_creator_posts p JOIN ugc_creators c ON c.id = p.creator_id
      WHERE p.creator_id <> ${fellowId} AND p.created_at >= ${since}::date
    UNION ALL
    SELECT c.full_name, d.title, d.body FROM ugc_creator_drafts d JOIN ugc_creators c ON c.id = d.creator_id
      WHERE d.creator_id <> ${fellowId} AND d.created_at >= ${since}::date
  `)).rows as { owner: string; title: string; body: string }[];
  const otherNames = ((await ex.execute(sql`SELECT full_name FROM ugc_creators WHERE id <> ${fellowId}`)).rows as { full_name: string }[]).map((r) => r.full_name);
  const rules = await programmeRules(ex);
  return { today: istDate(), fellow: { id: f.id, name: f.name, friend: f.friend }, own, others, otherNames, mix: weekMix(rulesFor(f, rules)), postingDays: rules.postingDays };
}

function readInput(x: PostInput) {
  return { title: str(x.title, 140), body: str(x.body, POST_MAX + 500), kind: String(x.kind ?? ""), due: String(x.due ?? ""), angle: str(x.angle, 800), photoIdea: str(x.photoIdea, PHOTO_IDEA_MAX) };
}
class Refused extends Error { constructor(msg: string, public status = 400) { super(msg); } }
export const isRefused = (e: unknown): e is Refused => e instanceof Refused;

// The team's saves carry the version they opened (a draft's updatedAt, a post's version, the fellow's version's time,
// a note's version), and are refused when it changed since, so a stale copy never goes over newer work (audit, 12 Dec
// 2026: Approve, Save edits and Send back applied whatever the browser had).
const DRAFT_CHANGED = "This draft changed since you opened it (Claude revised it, the queue moved it, or someone else saved it). Reload the page to see the new version, then make your change again.";
const NEWER_VERSION = (first: string) => `${first} sent a newer version since you opened this. Reload the page to see it, then decide.`;
const NOTES_CHANGED = "This changed since you opened it (Claude added to it, or someone else saved it). Reload the page to see the new text, then make your change again.";
/** Text the team or Claude saves into a field that holds at most `max` characters: refused when longer, never cut. */
function fitted(v: unknown, max: number, what: string): string {
  if (typeof v !== "string") throw new Refused(`${what}: send the text as a string.`);
  const t = v.replace(/\r\n?/g, "\n").trim();
  if (t.length > max) throw new Refused(`${what} would be ${t.length.toLocaleString("en-US")} characters; the most is ${max.toLocaleString("en-US")}. Shorten it first.`, 413);
  return t;
}

/** Runs fn in a transaction holding this fellow's row, so two batches can't book the same day. */
async function forFellow<T>(fellowId: number, fn: (tx: Exec) => Promise<T>): Promise<T> {
  await ensureCreatorTables();
  return db.transaction(async (tx) => {
    const lock = (await tx.execute(sql`SELECT id FROM ugc_creators WHERE id = ${fellowId} FOR UPDATE`)).rows;
    if (!lock.length) throw new Refused("No fellow with that id.", 404);
    return fn(tx as unknown as Exec);
  });
}
async function draftOwner(draftId: number) {
  const r = (await db.execute(sql`SELECT creator_id FROM ugc_creator_drafts WHERE id = ${draftId}`)).rows[0] as { creator_id: number } | undefined;
  return r ? Number(r.creator_id) : null;
}
async function postOwner(postId: number) {
  const r = (await db.execute(sql`SELECT creator_id FROM ugc_creator_posts WHERE id = ${postId}`)).rows[0] as { creator_id: number } | undefined;
  return r ? Number(r.creator_id) : null;
}
async function loadDraft(draftId: number, ex: Exec) {
  const r = (await ex.execute(sql`SELECT ${DRAFT_COLS} FROM ugc_creator_drafts WHERE id = ${draftId}`)).rows[0];
  return r ? toDraft(r as Record<string, unknown>) : null;
}

// ---------------------------------------------------------------------------
// Claude's side: drafts in, revisions in. Never approval.
// ---------------------------------------------------------------------------

/** Saves 1 to 14 drafts for one fellow, all or nothing. */
export async function addDrafts(fellowId: number, posts: PostInput[], batch: unknown) {
  if (!Array.isArray(posts) || !posts.length || posts.length > 14) throw new Refused("Send between 1 and 14 posts as posts: [...].");
  return forFellow(fellowId, async (tx) => {
    const f = await fellow(fellowId, tx);
    if (!f || f.status === "removed") throw new Refused("No fellow with that id.", 404);
    if (f.status === "paused") throw new Refused(`${f.name} is paused. Check with the team before writing for them.`, 409);
    const ctx = (await checkContext(fellowId, tx))!;
    const made: ReturnType<typeof readInput>[] = [];
    for (const raw of posts) {
      const x = readInput(raw ?? {});
      const err = problemWith(x, ctx, { extra: made, strict: true });
      if (err) throw new Refused(err);
      made.push(x);
    }
    const short = weekShort(made, ctx);
    if (short) throw new Refused(short);
    const t = nowIso();
    const ids: number[] = [];
    for (const x of made) {
      const versions: Version[] = [{ t, by: "claude", title: x.title, body: x.body, note: "First draft" }];
      const r = (await tx.execute(sql`
        INSERT INTO ugc_creator_drafts (creator_id, title, body, kind, due_date, angle, photo_idea, status, batch, feedback, versions)
        VALUES (${fellowId}, ${x.title}, ${x.body}, ${x.kind}, ${x.due}::date, ${x.angle}, ${x.photoIdea}, 'review', ${str(batch, 60) || null}, '[]'::jsonb, ${JSON.stringify(versions)}::jsonb)
        RETURNING id
      `)).rows[0] as { id: number };
      ids.push(Number(r.id));
    }
    return ids;
  });
}

/** Claude's revision of a draft the team sent back (or one still waiting). */
export async function reviseDraft(draftId: number, input: PostInput & { note?: unknown }) {
  const owner = await draftOwner(draftId);
  if (owner == null) throw new Refused("That draft isn't waiting for review any more: it was approved or removed.", 404);
  return forFellow(owner, async (tx) => {
    // As for new drafts: no writing for a fellow who was removed or is paused (audit, 12 Dec 2026).
    const f = await fellow(owner, tx);
    if (!f || f.status === "removed") throw new Refused("No fellow with that id.", 404);
    if (f.status === "paused") throw new Refused(`${f.name} is paused. Check with the team before writing for them.`, 409);
    const d = await loadDraft(draftId, tx);
    if (!d) throw new Refused("That draft isn't waiting for review any more: it was approved or removed.", 404);
    const x = readInput({ title: input.title ?? d.title, body: input.body ?? d.body, kind: input.kind ?? d.kind, due: input.due ?? d.due, angle: input.angle ?? d.angle, photoIdea: input.photoIdea ?? d.photoIdea });
    const ctx = (await checkContext(owner, tx))!;
    const err = problemWith(x, ctx, { skipId: `d${d.id}`, allowPast: x.due === d.due, strict: true });
    if (err) throw new Refused(err);
    const note = str(input.note, 800) || "Revised";
    const versions = [...d.versions];
    if (x.title !== d.title || x.body !== d.body) versions.push({ t: nowIso(), by: "claude", title: x.title, body: x.body, note });
    const feedback = d.feedback.map((f) => (f.resolvedAt ? f : { ...f, resolvedAt: nowIso(), reply: note }));
    await tx.execute(sql`
      UPDATE ugc_creator_drafts SET title = ${x.title}, body = ${x.body}, kind = ${x.kind}, due_date = ${x.due}::date, angle = ${x.angle}, photo_idea = ${x.photoIdea},
        status = 'review', feedback = ${JSON.stringify(feedback)}::jsonb, versions = ${JSON.stringify(versions)}::jsonb, updated_at = NOW()
      WHERE id = ${draftId}
    `);
    return (await loadDraft(draftId, tx))!;
  });
}

// ---------------------------------------------------------------------------
// The team's side: save, send back, approve, remove; block and release
// ---------------------------------------------------------------------------

async function teamEdit(tx: Exec, d: Draft, input: TeamInput, by: string, opts: { forApproval?: boolean; ctx?: CheckContext } = {}) {
  if (!sameVersion(input.version, d.updatedAt)) throw new Refused(DRAFT_CHANGED, 409);
  const x = readInput({ title: input.title ?? d.title, body: input.body ?? d.body, kind: input.kind ?? d.kind, due: input.due ?? d.due, angle: d.angle, photoIdea: input.photoIdea ?? d.photoIdea });
  if (opts.forApproval && x.due < istDate()) throw new Refused(`Its due date (${x.due}) has passed. Pick a new date, then approve.`);
  const ctx = opts.ctx ?? (await checkContext(d.creatorId, tx))!;
  const err = problemWith(x, ctx, { skipId: `d${d.id}`, allowPast: x.due === d.due && !opts.forApproval });
  if (err) throw new Refused(err);
  const versions = [...d.versions];
  if (x.title !== d.title || x.body !== d.body) versions.push({ t: nowIso(), by: "team", title: x.title, body: x.body, note: `Edited by ${by}` });
  return { ...d, title: x.title, body: x.body, kind: x.kind as Kind, due: x.due, photoIdea: x.photoIdea, versions };
}

export async function saveDraft(draftId: number, input: TeamInput, by: string) {
  const owner = await draftOwner(draftId);
  if (owner == null) throw new Refused("That draft is gone: it was approved or removed. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const d = await loadDraft(draftId, tx);
    if (!d) throw new Refused("That draft is gone: it was approved or removed. Refresh the page.", 404);
    const n = await teamEdit(tx, d, input, by);
    await tx.execute(sql`
      UPDATE ugc_creator_drafts SET title = ${n.title}, body = ${n.body}, kind = ${n.kind}, due_date = ${n.due}::date, photo_idea = ${n.photoIdea},
        versions = ${JSON.stringify(n.versions)}::jsonb, updated_at = NOW() WHERE id = ${draftId}
    `);
  });
}

export async function sendBack(draftId: number, input: TeamInput & { feedback?: unknown }, by: string) {
  const text = str(input.feedback, 2000);
  if (text.length < 3) throw new Refused("Say what Claude should change.");
  const owner = await draftOwner(draftId);
  if (owner == null) throw new Refused("That draft is gone: it was approved or removed. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const d = await loadDraft(draftId, tx);
    if (!d) throw new Refused("That draft is gone: it was approved or removed. Refresh the page.", 404);
    const n = await teamEdit(tx, d, input, by);
    const feedback = [...d.feedback, { id: newId(), t: nowIso(), text, by }];
    await tx.execute(sql`
      UPDATE ugc_creator_drafts SET title = ${n.title}, body = ${n.body}, kind = ${n.kind}, due_date = ${n.due}::date, photo_idea = ${n.photoIdea}, status = 'changes',
        versions = ${JSON.stringify(n.versions)}::jsonb, feedback = ${JSON.stringify(feedback)}::jsonb, updated_at = NOW() WHERE id = ${draftId}
    `);
  });
}

async function approveIn(tx: Exec, d: Draft, by: string) {
  const claude = [...d.versions].reverse().find((v) => v.by === "claude") ?? { title: d.title, body: d.body };
  const review: Review = {
    draftedAt: d.createdAt, approvedAt: nowIso(), approvedBy: by, batch: d.batch, angle: d.angle,
    claudeTitle: claude.title, claudeBody: claude.body, editedByTeam: claude.title !== d.title || claude.body !== d.body,
    feedback: d.feedback, versions: d.versions,
  };
  // A draft the queue moved keeps the day it was first meant for (planned_due), and the post carries it, so its week
  // counts by that day as a moved post's does.
  const planned = d.planned && d.planned !== d.due ? d.planned : null;
  await tx.execute(sql`
    INSERT INTO ugc_creator_posts (creator_id, title, body, kind, due_date, status, created_by, review, photo_idea, planned_due)
    VALUES (${d.creatorId}, ${d.title}, ${d.body}, ${d.kind}, ${d.due}::date, 'ready', ${by}, ${JSON.stringify(review)}::jsonb, ${d.photoIdea || null}, ${planned}::date)
  `);
  await tx.execute(sql`DELETE FROM ugc_creator_drafts WHERE id = ${d.id}`);
}

export async function approveDraft(draftId: number, input: TeamInput, by: string) {
  const owner = await draftOwner(draftId);
  if (owner == null) throw new Refused("That draft is gone: it was approved or removed. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const d = await loadDraft(draftId, tx);
    if (!d) throw new Refused("That draft is gone: it was approved or removed. Refresh the page.", 404);
    const n = await teamEdit(tx, d, input, by, { forApproval: true });
    await approveIn(tx, n, by);
  });
}

/**
 * Approves every draft of this fellow that's waiting for review, with the same checks one Approve makes (audit,
 * 12 Dec 2026: it skipped them all). A draft that fails one stays in review and comes back in `skipped` with why.
 * `seen` is the drafts the reviewer had open ({ id, version: updatedAt }): a draft not among them, or changed since,
 * is skipped too, so nothing goes to a fellow that nobody looked at.
 */
export async function approveAll(fellowId: number, by: string, seen?: unknown) {
  const opened = Array.isArray(seen)
    ? new Map(seen.filter((x): x is { id: unknown; version: unknown } => !!x && typeof x === "object").map((x) => [Number(x.id), x.version] as const))
    : null;
  return forFellow(fellowId, async (tx) => {
    const today = istDate();
    const waiting = (await draftsOf(fellowId, tx)).filter((d) => isApprovable(d, today));
    const f = await fellow(fellowId, tx);
    const ctx = (await checkContext(fellowId, tx))!;
    const skipped: { id: number; title: string; why: string }[] = [];
    let approved = 0;
    for (const d of waiting) {
      const version = opened ? opened.get(d.id) : d.updatedAt;
      if (opened && !opened.has(d.id)) { skipped.push({ id: d.id, title: d.title, why: "it came in after you opened the page" }); continue; }
      try {
        // Approving one draft turns it into a post on the same day, so the checks for the next one stay the same.
        const n = await teamEdit(tx, d, { version }, by, { forApproval: true, ctx });
        await approveIn(tx, n, by);
        approved++;
      } catch (e) {
        if (!isRefused(e)) throw e;
        skipped.push({ id: d.id, title: d.title, why: e.message === DRAFT_CHANGED ? "it changed since you opened it" : e.message });
      }
    }
    return { approved, skipped, name: f?.first ?? "" };
  });
}

export type ApproveEveryoneResult = {
  approved: number;
  people: { id: number; name: string; approved: number; skipped: { id: number; title: string; why: string }[]; error: string | null }[];
};

/**
 * "Approve all (everyone)": approveAll for each person on the desk (fellows and friends, not removed ones) with drafts
 * waiting for review, one at a time, each in its own transaction, so every check one Approve makes still runs and one
 * person's failure leaves the others' approvals in place. `seen` is every draft the reviewer had open
 * ({ id, version: updatedAt }) and is required here: a draft not among them, or changed since, stays in review.
 */
export async function approveAllEveryone(by: string, seen: unknown): Promise<ApproveEveryoneResult> {
  if (!Array.isArray(seen)) throw new Refused("Reload the page, then try again: it didn't say which drafts you saw.");
  await ensureCreatorTables();
  const [fs, drafts] = await Promise.all([fellows(), draftsOf(null)]);
  const people = approvableByPerson(fs.map((f) => ({ id: f.id, name: f.name, status: f.status, drafts: drafts.filter((d) => d.creatorId === f.id) })), istDate());
  const out: ApproveEveryoneResult = { approved: 0, people: [] };
  for (const { f } of people) {
    try {
      const r = await approveAll(f.id, by, seen);
      out.approved += r.approved;
      out.people.push({ id: f.id, name: f.name, approved: r.approved, skipped: r.skipped, error: null });
    } catch (e) {
      if (!isRefused(e)) console.error(`[fellowship] approve all (everyone): fellow ${f.id} failed`, e);
      out.people.push({ id: f.id, name: f.name, approved: 0, skipped: [], error: isRefused(e) ? e.message : "Something went wrong. Nothing of theirs was approved; try their own Approve all." });
    }
  }
  return out;
}

export async function removeDraft(draftId: number) {
  await db.execute(sql`DELETE FROM ugc_creator_drafts WHERE id = ${draftId}`);
}

async function loadPost(postId: number, ex: Exec) {
  return (await ex.execute(sql`SELECT ${POST_COLS} FROM ugc_creator_posts WHERE id = ${postId}`)).rows.map((r) => toPost(r as Record<string, unknown>))[0] ?? null;
}

/**
 * Takes back an approved post that isn't up yet. It stays on the fellow's page
 * as a warning ("on hold, don't post it yet") until the team fixes it and
 * releases it. Drafts never reach a fellow in the first place.
 */
export async function blockPost(postId: number, reason: unknown, by: string) {
  const why = str(reason, 500);
  if (why.length < 3) throw new Refused("Say what needs fixing, so whoever picks it up knows.");
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const p = await loadPost(postId, tx);
    if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
    if (p.status === "posted") throw new Refused("It's already up on LinkedIn, so it can't be blocked.");
    if (p.status === "blocked") throw new Refused("It's already blocked.");
    if (p.status !== "ready") throw new Refused(RETIRED);
    const review = { ...(p.review ?? {}), blocked: { at: nowIso(), by, reason: why } };
    await tx.execute(sql`UPDATE ugc_creator_posts SET status = 'blocked', review = ${JSON.stringify(review)}::jsonb, updated_at = NOW() WHERE id = ${postId} AND status = 'ready'`);
  });
}

/** Sends a blocked post back to the fellow, once the team has fixed it. */
export async function releasePost(postId: number, by: string) {
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const p = await loadPost(postId, tx);
    if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
    if (p.status !== "blocked") throw new Refused("It isn't blocked.");
    if (p.due < istDate()) throw new Refused(`Its due date (${p.due}) has passed. Pick a new date and save, then release it.`);
    // While it was on hold, the queue could put another post on its day (a blocked post keeps its day but takes
    // none), so releasing it as it is would give the fellow two posts on one day (audit, 12 Dec 2026).
    const rules = await programmeRules(tx);
    if (!onPostingDay(p.due, rules.postingDays)) throw new Refused(`${notPostingDay(p.due, rules.postingDays)} Pick a new date and save, then release it.`);
    const taken = (await tx.execute(sql`
      SELECT 1 FROM ugc_creator_posts WHERE creator_id = ${owner} AND id <> ${postId} AND status IN ('ready', 'posted') AND due_date = ${p.due}::date
      UNION ALL SELECT 1 FROM ugc_creator_drafts WHERE creator_id = ${owner} AND due_date = ${p.due}::date
      LIMIT 1
    `)).rows.length > 0;
    if (taken) throw new Refused(`Another post or draft is on ${dayNameOf(p.due)} ${p.due} now. Pick a new date and save, then release it.`, 409);
    const r = p.review ?? ({} as Partial<Review>);
    const review = { ...r, blocked: null, blocks: [...(r.blocks ?? []), ...(r.blocked ? [{ ...r.blocked, releasedAt: nowIso(), releasedBy: by }] : [])] };
    await tx.execute(sql`UPDATE ugc_creator_posts SET status = 'ready', review = ${JSON.stringify(review)}::jsonb, updated_at = NOW() WHERE id = ${postId} AND status = 'blocked'`);
  });
}

const VERSION_GONE = "There's no version from the fellow waiting on this post any more. Refresh the page.";
const RETIRED = "This post was retired from the backlog: it isn't on their page any more.";

/** The fellow's own version of a post, as the team leaves it (edited or not), becomes the post; their page unlocks it. */
export async function approveVersion(postId: number, text: unknown, by: string, seenAt?: unknown) {
  const body = typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
  if (body.length < 20) throw new Refused("The post can't be empty.");
  if (body.length > POST_MAX) throw new Refused(`It's ${body.length} characters. LinkedIn allows ${POST_MAX}.`);
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const p = await loadPost(postId, tx);
    if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
    if (!p.fellowVersion) throw new Refused(VERSION_GONE);
    if (!sameVersion(seenAt, p.fellowVersion.at)) throw new Refused(NEWER_VERSION((await fellow(owner, tx))?.first ?? "The fellow"), 409);
    if (p.status !== "ready") throw new Refused(p.status === "blocked" ? "This post is blocked. Release it first." : "It's already up on LinkedIn.");
    const r = p.review ?? ({} as Partial<Review>);
    const v: FellowVersion = { sentAt: p.fellowVersion.at, text: p.fellowVersion.text, before: p.body, decidedAt: nowIso(), decidedBy: by, final: body };
    const review = { ...r, fellowVersions: [...(r.fellowVersions ?? []), v] };
    // The text changed, so "copied" no longer describes it.
    await tx.execute(sql`UPDATE ugc_creator_posts SET body = ${body}, rewrite_body = NULL, rewrite_at = NULL, rewrite_reply = NULL, copied_at = NULL,
      review = ${JSON.stringify(review)}::jsonb, updated_at = NOW() WHERE id = ${postId} AND status = 'ready'`);
  });
}

/** The team keeps the original post instead of the fellow's version, and says why; their page shows the note and unlocks the post. */
export async function keepOriginal(postId: number, reply: unknown, by: string, seenAt?: unknown) {
  const note = str(reply, 600);
  if (note.length < 3) throw new Refused("Tell them why in a line: their page shows it.");
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const p = await loadPost(postId, tx);
    if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
    if (!p.fellowVersion) throw new Refused(VERSION_GONE);
    if (!sameVersion(seenAt, p.fellowVersion.at)) throw new Refused(NEWER_VERSION((await fellow(owner, tx))?.first ?? "The fellow"), 409);
    const r = p.review ?? ({} as Partial<Review>);
    const v: FellowVersion = { sentAt: p.fellowVersion.at, text: p.fellowVersion.text, before: p.body, decidedAt: nowIso(), decidedBy: by, keptOriginal: true, reply: note };
    const review = { ...r, fellowVersions: [...(r.fellowVersions ?? []), v] };
    await tx.execute(sql`UPDATE ugc_creator_posts SET rewrite_body = NULL, rewrite_at = NULL, rewrite_reply = ${note},
      review = ${JSON.stringify(review)}::jsonb, updated_at = NOW() WHERE id = ${postId} AND rewrite_at IS NOT NULL`);
  });
}

/**
 * The team marks a post as up (with its link) or records its numbers, when a fellow tells them directly, or takes a
 * "posted" back. Checked inside the update, under the fellow's lock (audit, 12 Dec 2026): never a blocked post, and
 * not while the fellow's own version waits for the team (their page keeps it locked till then).
 */
export async function recordPost(postId: number, b: { posted?: unknown; url?: unknown; impressions?: unknown; reactions?: unknown; comments?: unknown }) {
  const n = (v: unknown) => (v === "" || v == null ? null : Math.max(0, Math.round(Number(v)) || 0));
  const url = str(b.url, 500);
  if (url && !/^https?:\/\/(www\.)?linkedin\.com\/(posts\/|feed\/update\/)/i.test(url)) throw new Refused("That isn't a LinkedIn post link (linkedin.com/posts/… or linkedin.com/feed/update/…).");
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const whyNot = async (marking = true) => {
      const p = await loadPost(postId, tx);
      if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
      if (p.status === "blocked") throw new Refused("This post is blocked. Release it first.");
      if (!isLivePost(p)) throw new Refused(RETIRED);
      if (marking && p.fellowVersion) throw new Refused(`${(await fellow(owner, tx))?.first ?? "The fellow"} sent their own version of this post. Approve it or keep the original first.`, 409);
    };
    if (b.posted === false) {
      // Taken back (marked on the wrong post, say): its link goes too, so it can be saved on the right post (a link
      // saved on one post can't be saved on another on the fellow's page).
      const r = await tx.execute(sql`
        UPDATE ugc_creator_posts SET status = 'ready', posted_at = NULL, post_url = NULL, updated_at = NOW()
        WHERE id = ${postId} AND status = 'posted' RETURNING id
      `);
      if (!r.rows.length) await whyNot(false);
      return;
    }
    const hasNumbers = b.impressions != null && b.impressions !== "";
    const r = await tx.execute(sql`
      UPDATE ugc_creator_posts SET status = 'posted', posted_at = COALESCE(posted_at, NOW()), post_url = COALESCE(${url || null}::text, post_url),
        impressions = CASE WHEN ${hasNumbers}::boolean THEN ${n(b.impressions)}::int ELSE impressions END,
        reactions = CASE WHEN ${hasNumbers}::boolean THEN ${n(b.reactions)}::int ELSE reactions END,
        comments = CASE WHEN ${hasNumbers}::boolean THEN ${n(b.comments)}::int ELSE comments END,
        metrics_at = CASE WHEN ${hasNumbers}::boolean THEN NOW() ELSE metrics_at END, updated_at = NOW()
      WHERE id = ${postId} AND (status = 'posted' OR (status = 'ready' AND rewrite_body IS NULL)) RETURNING id
    `);
    if (!r.rows.length) await whyNot();
  });
}

// Photos. No post goes up without one (the founder, 3 Nov 2026): the fellow adds
// their own on their page, and when they have none their page offers stock images
// (the team can still add one here). The fellow's page locks Copy and Post on
// LinkedIn until a post has a photo.

const NOT_FOR_POSTED = "It's already up on LinkedIn, so its photos stay as they are.";

/** The team changes what photo fits an approved post. */
export async function setPhotoIdea(postId: number, text: unknown) {
  const idea = str(text, PHOTO_IDEA_MAX);
  const r = await db.execute(sql`UPDATE ugc_creator_posts SET photo_idea = ${idea || null}, updated_at = NOW() WHERE id = ${postId} AND status <> 'posted' RETURNING id`);
  if (!r.rows.length) throw new Refused("That post is gone or already up. Refresh the page.", 404);
}

/** The team adds a photo (a JPEG the page has already re-encoded) to a post that isn't up yet. */
export async function addTeamPhoto(postId: number, jpeg: Uint8Array) {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff) throw new Refused("That file isn't a picture the page can use.", 415);
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  const check = (p: Post | null) => {
    if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
    if (p.status === "posted") throw new Refused(NOT_FOR_POSTED);
    if (p.photos.length >= PHOTOS_PER_POST) throw new Refused(`This post has ${PHOTOS_PER_POST} photos, the most it can have. Remove one first.`);
  };
  check(await loadPost(postId, db)); // refuse early, before anything is stored
  const ref = newPhotoRef(owner, postId);
  await putPhoto(ref, jpeg);
  try {
    await forFellow(owner, async (tx) => {
      const p = await loadPost(postId, tx);
      check(p);
      const review = { ...(p!.review ?? {}), teamPhotos: [...(p!.review?.teamPhotos ?? []), ref] };
      await tx.execute(sql`
        UPDATE ugc_creator_posts SET photo_url = ${JSON.stringify([...p!.photos, ref])}, photo_help_at = NULL,
          review = ${JSON.stringify(review)}::jsonb, updated_at = NOW()
        WHERE id = ${postId}
      `);
    });
  } catch (e) {
    await deletePhoto(ref).catch(() => {});
    throw e;
  }
}

/** The team removes a photo (the fellow's or the team's) from a post that isn't up yet. */
export async function removePhoto(postId: number, ref: unknown) {
  if (!isPhotoRef(ref)) throw new Refused("That photo isn't on this post.", 404);
  const owner = await postOwner(postId);
  if (owner == null) throw new Refused("That post is gone. Refresh the page.", 404);
  await forFellow(owner, async (tx) => {
    const p = await loadPost(postId, tx);
    if (!p) throw new Refused("That post is gone. Refresh the page.", 404);
    if (p.status === "posted") throw new Refused(NOT_FOR_POSTED);
    if (!p.photos.includes(ref)) throw new Refused("That photo isn't on this post.", 404);
    const rest = p.photos.filter((x) => x !== ref);
    await tx.execute(sql`UPDATE ugc_creator_posts SET photo_url = ${rest.length ? JSON.stringify(rest) : null}, updated_at = NOW() WHERE id = ${postId}`);
  });
  await deletePhoto(ref);
}

const TEAM_NOTES_MAX = 20000;
const LEARNINGS_MAX = 6000;
const PLAYBOOK_MAX = 12000;

/**
 * The team saves a fellow's notes or "what works for them" from the desk. Each comes with the version the box
 * opened with, and is refused when the text changed since (Claude appends to both), instead of replacing what was
 * added meanwhile (audit, 12 Dec 2026). Text over the limit is refused, never cut.
 */
export async function setNotes(fellowId: number, b: { teamNotes?: unknown; learnings?: unknown; teamNotesVersion?: unknown; learningsVersion?: unknown }) {
  await forFellow(fellowId, async (tx) => {
    const f = await fellow(fellowId, tx);
    if (!f) throw new Refused("No fellow with that id.", 404);
    if (b.teamNotes != null) {
      if (!sameVersion(b.teamNotesVersion, textVersion(f.teamNotes))) throw new Refused(NOTES_CHANGED, 409);
      await tx.execute(sql`UPDATE ugc_creators SET team_notes = ${fitted(b.teamNotes, TEAM_NOTES_MAX, "The notes")} WHERE id = ${fellowId}`);
    }
    if (b.learnings != null) {
      if (!sameVersion(b.learningsVersion, textVersion(f.learnings))) throw new Refused(NOTES_CHANGED, 409);
      await tx.execute(sql`UPDATE ugc_creators SET learnings = ${fitted(b.learnings, LEARNINGS_MAX, "What works for them")} WHERE id = ${fellowId}`);
    }
  });
}
export async function markNudged(fellowId: number) {
  await ensureCreatorTables();
  const r = (await db.execute(sql`SELECT full_name, friend FROM ugc_creators WHERE id = ${fellowId}`)).rows[0] as { full_name: string; friend: unknown } | undefined;
  if (r && (r.friend === true || r.friend === "t")) throw new Refused(`${firstName(String(r.full_name))} is a friend, not a fellow: they get no nudges.`, 409);
  await db.execute(sql`UPDATE ugc_creators SET nudged_at = NOW() WHERE id = ${fellowId}`);
}

// The founder, 9 Nov 2026: a nudge, or a request for stories or numbers, goes to the fellow by email
// in one click instead of a WhatsApp message the team copies. The team reads and can edit it first. It goes
// from the admin's Gmail (gmail-direct.server.ts) as "Team Studojo", and replies come to info@studojo.com,
// where the team already writes to fellows from. Every send is kept in ugc_creator_emails.
// Since 14 Dec 2026 a numbers request asks for last week's LinkedIn file, not one post's numbers (the founder: a
// post measured a day or two after it went up misses the views that come later), so it has no post. A post id is
// still accepted, and checked, from an older page.
export type EmailKind = "nudge" | "stories" | "numbers";
const EMAIL_KINDS: EmailKind[] = ["nudge", "stories", "numbers"];
const EMAIL_REPLY_TO = "info@studojo.com";
const EMAIL_SUBJECT_MAX = 160;
const EMAIL_TEXT_MAX = 4000;

// The message as HTML: emailHtml (fellowship-desk.ts).

/** Emails one fellow from the desk. A second send of the same email within two minutes is refused (a double click). */
export async function emailFellow(fellowId: number, b: { kind?: unknown; subject?: unknown; text?: unknown; postId?: unknown }, by: string) {
  const kind = EMAIL_KINDS.find((k) => k === b.kind);
  if (!kind) throw new Refused("Unknown kind of email.");
  const subject = str(b.subject, EMAIL_SUBJECT_MAX).replace(/\s+/g, " ");
  const text = str(b.text, EMAIL_TEXT_MAX);
  if (!subject) throw new Refused("Add a subject.");
  if (text.length < 20) throw new Refused("Write the message first.");
  const postId = kind === "numbers" && b.postId != null && b.postId !== "" ? Number(b.postId) : null;
  if (postId !== null && !(Number.isInteger(postId) && postId > 0)) throw new Refused("Which post is this about?");

  const { logId, to, first } = await forFellow(fellowId, async (tx) => {
    const f = await fellow(fellowId, tx);
    if (!f || f.status === "removed") throw new Refused("No fellow with that id.", 404);
    // A friend of the team isn't in the programme: no nudges, and no chasing for stories or numbers.
    if (f.friend) throw new Refused(`${f.first} is a friend, not a fellow: no reminders or requests go to them from the desk.`, 409);
    const to = (f.email ?? "").trim();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) throw new Refused(`${f.first} has no email address saved.`);
    if (postId !== null && (await postOwner(postId)) !== fellowId) throw new Refused("That post isn't theirs.");
    const recent = (await tx.execute(sql`
      SELECT 1 FROM ugc_creator_emails
      WHERE creator_id = ${fellowId} AND kind = ${kind} AND post_id IS NOT DISTINCT FROM ${postId}
        AND status IN ('sending', 'sent') AND created_at > NOW() - INTERVAL '2 minutes'
    `)).rows;
    if (recent.length) throw new Refused(`This email just went to ${f.first}.`, 409);
    const row = (await tx.execute(sql`
      INSERT INTO ugc_creator_emails (creator_id, post_id, kind, to_email, subject, body, sent_by)
      VALUES (${fellowId}, ${postId}, ${kind}, ${to}, ${subject}, ${text}, ${by}) RETURNING id
    `)).rows[0] as { id: number };
    return { logId: Number(row.id), to, first: f.first };
  });

  const sent = await sendDirectGmail({ to, subject, text, html: emailHtml(text), replyTo: EMAIL_REPLY_TO, fromName: "Team Studojo", teamSend: true });
  await db.execute(sql`UPDATE ugc_creator_emails SET status = ${sent ? "sent" : "failed"} WHERE id = ${logId}`);
  if (!sent) throw new Refused(`The email to ${first} didn't go. Try again in a minute, or send it on WhatsApp.`, 502);
  if (kind === "nudge") await markNudged(fellowId);
  return { emailed: to };
}

/** When each fellow was last emailed from the desk, by kind (numbers: for last week's file, or for one post before 14 Dec 2026). */
async function lastEmails() {
  const rows = (await db.execute(sql`
    SELECT creator_id, post_id, kind, MAX(created_at) AS at FROM ugc_creator_emails WHERE status = 'sent' GROUP BY creator_id, post_id, kind
  `)).rows as { creator_id: number; post_id: number | null; kind: string; at: unknown }[];
  const m = new Map<string, string>();
  for (const r of rows) { const at = iso(r.at); if (at) m.set(r.kind === "numbers" && r.post_id != null ? `post:${r.post_id}` : `${r.kind}:${r.creator_id}`, at); }
  return m;
}
/**
 * The lessons every fellow's posts follow. The team's save comes with the version it opened and is refused when the
 * text changed since (Claude adds lessons). Claude's own save (agent: true) replaces the whole text, as its API says,
 * but never with nothing: a malformed call can't blank it (audit, 12 Dec 2026); its version is checked when it sends one.
 */
export async function setPlaybook(text: unknown, by: string, o: { version?: unknown; agent?: boolean } = {}) {
  if (o.agent && (typeof text !== "string" || !text.trim())) throw new Refused("Send the whole playbook as text: { \"text\": \"...\" }. It can't be empty.");
  const next = fitted(text, PLAYBOOK_MAX, "The lessons");
  await ensureCreatorTables();
  await db.transaction(async (tx) => {
    const cur = (await tx.execute(sql`SELECT text FROM ugc_playbook WHERE id = 1 FOR UPDATE`)).rows[0] as { text?: unknown } | undefined;
    if ((!o.agent || o.version != null) && !sameVersion(o.version, textVersion(String(cur?.text ?? "")))) throw new Refused(NOTES_CHANGED, 409);
    await tx.execute(sql`UPDATE ugc_playbook SET text = ${next}, updated_at = NOW(), updated_by = ${by} WHERE id = 1`);
  });
}
async function playbook(ex: Exec = db) {
  const r = (await ex.execute(sql`SELECT text, updated_at, updated_by FROM ugc_playbook WHERE id = 1`)).rows[0] as Record<string, unknown> | undefined;
  const text = String(r?.text ?? "");
  return { text, version: textVersion(text), updatedAt: iso(r?.updated_at), by: (r?.updated_by as string) ?? null };
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

const imp = (p: Post) => p.impressions ?? 0;
const isPosted = (p: Post) => p.status === "posted";
const measured = (p: Post) => isPosted(p) && p.impressions != null;
function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * How a post did against a fair yardstick: the fellow's own usual (median of
 * their other posts with numbers, once there are 3), or before that the
 * programme's usual (median of every other post with numbers, once there are 5).
 */
export function verdictOf(p: Post, own: Post[], all: Post[]) {
  if (!measured(p)) return null;
  const mine = own.filter((q) => q.id !== p.id && measured(q)).map(imp);
  const rest = all.filter((q) => q.id !== p.id && measured(q)).map(imp);
  const [base, basis] = mine.length >= 3 ? [median(mine), "their usual"] : rest.length >= 5 ? [median(rest), "the programme's usual"] : [0, null];
  if (!base) return { level: null, ratio: null, base: null, basis: null };
  const ratio = imp(p) / base;
  const level = ratio >= 1.25 ? "good" : ratio >= 0.75 ? "okay" : ratio >= 0.4 ? "bad" : "ugly";
  return { level, ratio: Math.round(ratio * 100) / 100, base, basis };
}

/** Everything the editorial calendar page shows. */
export async function calendarView() {
  await ensureCreatorTables();
  const today = istDate();
  const [rules, fs, typed, drafts, stories, conns, pb, emailed, pageActivity, files, fileWeeks] = await Promise.all([
    programmeRules(), fellows(), postsOf(null), draftsOf(null), storiesOf(null), latestConnections(), playbook(), lastEmails(), lastPageActivity(), latestLinkedInFiles(), linkedInFileWeeks(),
  ]);
  // Numbers typed in, topped up from the fellows' LinkedIn files (until 21 Nov 2026 those were never matched to posts).
  const typedBy = new Map<number, Post[]>();
  for (const p of typed) { if (!typedBy.has(p.creatorId)) typedBy.set(p.creatorId, []); typedBy.get(p.creatorId)!.push(p); }
  const withFiles = [...typedBy.entries()].flatMap(([id, ps]) => withFileNumbers(ps, fileWeeks.get(id))).sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id);
  // Retired posts (the queue drops old missed personal posts beyond a two-week backlog), and any status not on the
  // fellow's page, are in no view or count here; the fellow's drawer lists them so the team sees what was dropped.
  const posts = withFiles.filter(isLivePost);
  const retiredBy = new Map<number, Post[]>();
  for (const p of withFiles) if (!isLivePost(p)) { if (!retiredBy.has(p.creatorId)) retiredBy.set(p.creatorId, []); retiredBy.get(p.creatorId)!.push(p); }
  const earlier = new Map(((await db.execute(sql`SELECT creator_id, COUNT(*)::int AS n FROM ugc_creator_earlier_posts GROUP BY creator_id`)).rows as { creator_id: number; n: number }[]).map((r) => [Number(r.creator_id), Number(r.n)]));
  const postsBy = new Map<number, Post[]>(), draftsBy = new Map<number, Draft[]>(), storiesBy = new Map<number, number>();
  for (const p of posts) { if (!postsBy.has(p.creatorId)) postsBy.set(p.creatorId, []); postsBy.get(p.creatorId)!.push(p); }
  for (const d of drafts) { if (!draftsBy.has(d.creatorId)) draftsBy.set(d.creatorId, []); draftsBy.get(d.creatorId)!.push(d); }
  for (const s of stories) storiesBy.set(s.creatorId, (storiesBy.get(s.creatorId) ?? 0) + 1);
  const all = posts;
  // The programme's numbers count the fellows still in it: friends of the team aren't in the programme, and a removed
  // fellow has left it, so neither's posts or stories count (audit, 12 Dec 2026: the dashboard counted removed
  // fellows' impressions in one total and not in another). Review work (drafts waiting, sent back, fellows' own
  // versions) still counts everyone's.
  const friends = new Set(fs.filter((f) => f.friend).map((f) => f.id));
  const live = fs.filter((f) => f.status !== "removed" && !f.friend);
  const inProgramme = new Set(live.map((f) => f.id));
  const prog = posts.filter((p) => inProgramme.has(p.creatorId));
  const studojoImpressions = prog.filter((p) => isPosted(p) && p.kind === "studojo").reduce((s, p) => s + imp(p), 0);
  // The fellows' own posts, shown next to the Studojo number but never counted toward the goal (the founder, 14 Dec 2026).
  const personalImpressions = prog.filter((p) => isPosted(p) && p.kind === "personal").reduce((s, p) => s + imp(p), 0);

  // Impressions credited to the week each post went up, for the last six weeks (India time).
  const thisWeek = weekOf(today);
  const weekly = Array.from({ length: 6 }, (_, i) => addDays(thisWeek, -7 * (5 - i))).map((w) => ({
    week: w, impressions: prog.filter((p) => isPosted(p) && p.kind === "studojo" && p.postedAt && weekOf(istDate(p.postedAt)) === w).reduce((s, p) => s + imp(p), 0), partial: w === thisWeek,
  }));
  // Week 1 is the week the first approved posts were due (the founder, 5 Nov 2026: the fellowship's clock
  // starts when posts start going out), or the first join while there are none yet.
  // (Everyone who was in it: the clock doesn't move when a fellow leaves.)
  const firstDue = posts.filter((p) => !friends.has(p.creatorId)).map((p) => p.planned ?? p.due).filter(Boolean).sort()[0];
  const firstJoin = live.map((f) => f.joined).filter(Boolean).sort()[0] ?? today;

  return {
    today, thisWeek, rules, playbook: pb, programmeStart: weekOf(firstDue ?? firstJoin),
    totals: {
      impressions: prog.filter(isPosted).reduce((s, p) => s + imp(p), 0), studojoImpressions, personalImpressions,
      measuredPosts: prog.filter(measured).length,
      avgPerPost: (() => { const m = prog.filter(measured); return m.length ? Math.round(m.reduce((s, p) => s + imp(p), 0) / m.length) : 0; })(),
      // The goal is impressions on Studojo posts (the founder, 15 Nov 2026: 1M by 30 Nov; the rest don't count).
      avgPerStudojoPost: (() => { const m = prog.filter((p) => measured(p) && p.kind === "studojo"); return m.length ? Math.round(m.reduce((s, p) => s + imp(p), 0) / m.length) : 0; })(),
      storiesCollected: stories.filter((s) => inProgramme.has(s.creatorId)).length,
      draftsWaiting: drafts.filter((d) => d.status === "review").length,
      draftsSentBack: drafts.filter((d) => d.status === "changes").length,
      versionsWaiting: posts.filter((p) => p.status === "ready" && p.fellowVersion).length,
    },
    weekly,
    stories: stories.filter((s) => Date.parse(s.createdAt) > Date.now() - 14 * DAY).slice(0, 40),
    fellows: fs.map((f) => {
      const ps = postsBy.get(f.id) ?? [];
      return {
        ...f,
        connections: conns.get(f.id) ?? null,
        stories: storiesBy.get(f.id) ?? 0,
        earlierPosts: earlier.get(f.id) ?? 0,
        standing: (() => {
          // A paused fellow's open posts aren't due or missed (audit, 12 Dec 2026).
          const st = standing(ps, today, rulesFor(f, rules).postsPerWeek, f.status === "paused"), other = pageActivity.get(f.id) ?? null;
          // A friend isn't held to the programme's weeks, so they're never "at risk".
          return { ...st, atRisk: f.friend ? false : st.atRisk, lastActivity: [st.lastActivity, other].filter((t): t is string => !!t).sort().pop() ?? null };
        })(),
        linkedinFile: files.get(f.id) ?? null,
        // Last week's LinkedIn file, when it's owed: the same rule as the weekday numbers email (weekFileOwed).
        // Active fellows in the programme only; a paused fellow or a friend isn't asked.
        numbersDue: (() => {
          if (f.friend || f.status !== "active") return null;
          const postedDays = ps.filter((p) => isPosted(p) && p.postedAt).map((p) => istDate(p.postedAt!));
          const saturday = weekFileOwed(today, postedDays, (fileWeeks.get(f.id) ?? []).filter((w) => w.uploadedAt).map((w) => istDate(w.uploadedAt)));
          return saturday ? { saturday, posted: postedDays.filter((d) => d >= addDays(saturday, -6) && d <= saturday).length } : null;
        })(),
        emailed: { nudge: emailed.get(`nudge:${f.id}`) ?? null, stories: emailed.get(`stories:${f.id}`) ?? null, numbers: emailed.get(`numbers:${f.id}`) ?? null },
        posts: ps.map((p) => ({ ...p, verdict: verdictOf(p, ps, all), numbersEmailedAt: emailed.get(`post:${p.id}`) ?? null })),
        retired: retiredBy.get(f.id) ?? [],
        drafts: draftsBy.get(f.id) ?? [],
      };
    }),
  };
}

/**
 * The programme dashboard (/fellowship-program): the founder's plan against what
 * happened, applicants to posting fellows, the post pipeline, week by week, and
 * one row per fellow. Built on calendarView so both pages count the same way.
 */
export async function programmeDashboard() {
  const cal = await calendarView();
  const { today, thisWeek, rules } = cal;
  let apps: Record<string, number> = {};
  try {
    apps = Object.fromEntries(((await db.execute(sql`SELECT status, COUNT(*)::int AS n FROM ugc_applications GROUP BY status`)).rows as { status: string; n: number }[]).map((r) => [r.status, Number(r.n)]));
  } catch { /* no applications table yet */ }
  // Friends of the team aren't in the programme: none of its numbers count them. Review work still does.
  const everyone = cal.fellows.filter((f) => f.status !== "removed");
  const live = everyone.filter((f) => !f.friend);
  const posts = live.flatMap((f) => f.posts);
  // What's due, missed or past due: a paused fellow's open posts are none of these (their page shows no posts while
  // paused), though what they posted still counts (audit, 12 Dec 2026).
  const paused = new Set(live.filter((f) => f.status === "paused").map((f) => f.id));
  const held = posts.filter((p) => p.status !== "blocked" && (isPosted(p) || !paused.has(p.creatorId)));
  const postedOn = (p: Post) => (p.postedAt ? istDate(p.postedAt) : null);
  const postingBy = (end: string) => new Set(posts.filter((p) => isPosted(p) && postedOn(p) && postedOn(p)! > addDays(end, -7) && postedOn(p)! <= end).map((p) => p.creatorId)).size;
  // Impressions count toward the goal only from Studojo posts (the founder, 15 Nov 2026).
  const impressionsBy = (end: string) => posts.filter((p) => isPosted(p) && p.kind === "studojo" && postedOn(p) && postedOn(p)! <= end).reduce((s, p) => s + imp(p), 0);

  // Each checkpoint of the plan, with what had happened by that date (nothing yet for dates ahead).
  const checkpoints = rules.plan.map((c) => ({
    ...c,
    actual: c.by <= today ? { creators: live.filter((f) => f.joined && f.joined <= c.by).length, posting: postingBy(c.by), impressions: impressionsBy(c.by) } : null,
  }));
  const weeks: string[] = [];
  for (let w = cal.programmeStart; w <= thisWeek; w = addDays(w, 7)) weeks.push(w);
  const weekly = weeks.slice(-8).map((w) => {
    const due = held.filter((p) => weekOf(p.planned ?? p.due) === w);
    const up = posts.filter((p) => isPosted(p) && postedOn(p) && weekOf(postedOn(p)!) === w);
    return {
      week: w, partial: w === thisWeek, due: due.length, postedOfDue: due.filter(isPosted).length,
      posted: up.length, studojo: up.filter((p) => p.kind === "studojo").length,
      impressions: up.filter((p) => p.kind === "studojo").reduce((s, p) => s + imp(p), 0),
      personalImpressions: up.filter((p) => p.kind === "personal").reduce((s, p) => s + imp(p), 0), posting: new Set(up.map((p) => p.creatorId)).size,
      joined: live.filter((f) => f.joined && weekOf(f.joined) === w).length,
    };
  });
  const kinds = (["personal", "studojo"] as const).map((k) => {
    const up = posts.filter((p) => isPosted(p) && p.kind === k), m = up.filter(measured);
    return { kind: k, posted: up.length, impressions: up.reduce((s, p) => s + imp(p), 0), avg: m.length ? Math.round(m.reduce((s, p) => s + imp(p), 0) / m.length) : 0 };
  });
  const drafts = everyone.flatMap((f) => f.drafts);
  // Posts this week against the target (every active fellow's weekly posts), and day by day. The queue moves a missed
  // post up the calendar, so a miss is read from the post's moves (missDays), as the calendar's week grid shows it,
  // never from a due date in the past (audit, 12 Dec 2026: past due and missed always came out 0).
  const weekPosts = held.filter((p) => weekOf(p.planned ?? p.due) === thisWeek);
  const missedOnDay = (p: Post, d: string) => missDays(p, today).includes(d);
  const daily = Array.from({ length: 7 }, (_, i) => addDays(thisWeek, i)).map((d) => ({
    day: d,
    // A post missed on this day counts as due here (and again on the day it moved to), as the grid shows it.
    due: held.filter((p) => p.due === d || missedOnDay(p, d)).length,
    postedOfDue: held.filter((p) => p.due === d && isPosted(p)).length,
    posted: posts.filter((p) => isPosted(p) && postedOn(p) === d).length,
  }));
  const overdue = held.filter((p) => p.status === "ready" && pastDue(p, today));

  return {
    today, thisWeek, programmeStart: cal.programmeStart, rules: { goal: rules.goal, plan: rules.plan, postsPerWeek: rules.postsPerWeek, studojoPerWeek: studojoPerWeek(rules) },
    now: { creators: live.length, posting: postingBy(today), impressions: cal.totals.studojoImpressions, avgPerPost: cal.totals.avgPerStudojoPost, personalImpressions: cal.totals.personalImpressions },
    checkpoints,
    postsWeek: {
      target: live.filter((f) => f.status === "active").reduce((n, f) => n + rulesFor(f, rules).postsPerWeek, 0),
      scheduled: weekPosts.length,
      posted: weekPosts.filter(isPosted).length,
      dueByToday: weekPosts.filter((p) => p.due <= today || missedOn(p, today) != null).length,
      missed: weekPosts.filter((p) => pastDue(p, today)).length,
      postedToday: posts.filter((p) => isPosted(p) && postedOn(p) === today).length,
      total: posts.filter(isPosted).length,
    },
    daily,
    funnel: {
      applied: Object.values(apps).reduce((s, n) => s + n, 0),
      // Selected and shortlisted mean the same thing here: everyone selected is made a fellow.
      fellows: live.length,
      postedOnce: new Set(posts.filter(isPosted).map((p) => p.creatorId)).size,
      postingThisWeek: new Set(posts.filter((p) => isPosted(p) && postedOn(p) && weekOf(postedOn(p)!) === thisWeek).map((p) => p.creatorId)).size,
    },
    pipeline: {
      drafting: drafts.filter((d) => d.status === "review").length,
      sentBack: drafts.filter((d) => d.status === "changes").length,
      // Coming up: approved, not past due. Past due: missed and still not up (paused fellows' posts are neither).
      scheduled: posts.filter((p) => p.status === "ready" && p.due >= today && missedOn(p, today) == null).length,
      overdue: overdue.length,
      overdueThisWeek: overdue.filter((p) => weekOf(missedOn(p, today)!) === thisWeek).length,
      blocked: posts.filter((p) => p.status === "blocked").length,
      posted: posts.filter(isPosted).length,
      awaitingNumbers: posts.filter((p) => isPosted(p) && p.impressions == null).length,
      withAnalytics: posts.filter((p) => isPosted(p) && (!!p.analytics || proofRefs(p.screenshot).length > 0)).length,
      // Approved posts the fellow can't put up yet because they have no photo, and those where they asked the team for one.
      needPhoto: posts.filter((p) => p.status === "ready" && !p.photos.length).length,
      askedForPhoto: posts.filter((p) => p.status === "ready" && !p.photos.length && p.photoHelpAt).length,
      fellowVersions: everyone.flatMap((f) => f.posts).filter((p) => p.status === "ready" && p.fellowVersion).length,
      measured: posts.filter(measured).length,
      // Marked posted without a link to the post: its numbers can't come in from the fellow's LinkedIn file.
      noLink: posts.filter((p) => isPosted(p) && !p.url).length,
    },
    // Fellows' LinkedIn files (the whole account's numbers, every week): who sent one in the last 7 days, and its impressions.
    files: (() => {
      const since = addDays(today, -7);
      const fresh = live.filter((f) => f.status === "active" && f.linkedinFile && istDate(f.linkedinFile.at) > since);
      return { fresh: fresh.length, active: live.filter((f) => f.status === "active").length, impressions: fresh.reduce((n, f) => n + (f.linkedinFile?.impressions ?? 0), 0) };
    })(),
    weekly, kinds,
    fellows: cal.fellows.filter((f) => !f.friend).map((f) => {
      const up = f.posts.filter(isPosted), m = up.filter(measured);
      const best = m.length ? m.reduce((a, b) => (imp(b) > imp(a) ? b : a)) : null;
      return {
        id: f.id, name: f.name, college: f.college, field: f.field, cohort: f.cohort, programme: f.programme, status: f.status, joined: f.joined,
        connectionsAtJoin: f.connectionsAtJoin, connections: f.connections, standing: f.standing,
        posted: up.length, measured: m.length, avg: m.length ? Math.round(m.reduce((s, p) => s + imp(p), 0) / m.length) : 0,
        best: best ? { title: best.title, impressions: imp(best), url: best.url } : null,
        lastPosted: up.map(postedOn).filter((d): d is string => !!d).sort().pop() ?? null,
        scheduled: f.posts.filter((p) => p.status === "ready" && p.due >= today && missedOn(p, today) == null).length,
        drafts: f.drafts.length, stories: f.stories, earlierPosts: f.earlierPosts,
        written: f.posts.filter((p) => p.status !== "blocked").length,
        studojoImpressions: up.filter((p) => p.kind === "studojo").reduce((n, p) => n + imp(p), 0),
        personalImpressions: up.filter((p) => p.kind === "personal").reduce((n, p) => n + imp(p), 0),
        noLink: up.filter((p) => !p.url).length,
        linkedinFile: f.linkedinFile, link: f.link,
        // This week's posts, by day, as the fellow's page shows them. One the queue moved up after a miss is past due
        // on its new day; a paused fellow's open posts are paused, not missed.
        week: f.posts.filter((p) => weekOf(p.due) === thisWeek).sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id)
          .map((p) => ({ id: p.id, due: p.due, kind: p.kind, title: p.title,
            state: p.status === "blocked" ? "blocked" : isPosted(p) ? "posted" : f.status === "paused" ? "paused" : pastDue(p, today) ? "missed" : p.due === today ? "today" : "ahead" })),
      };
    }),
  };
}

/** One fellow's stories, earlier posts and weekly LinkedIn analytics, for their drawer. */
export async function fellowExtras(id: number) {
  await ensureCreatorTables();
  const f = await fellow(id);
  const app = f ? await applicationOf(f.applicationId) : null;
  return { stories: await storiesOf(id), earlierPosts: await earlierPostsOf(id), applicationNotes: String(app?.team_notes ?? ""), weeks: await weeklyAnalyticsOf(id, 8) };
}

// ---------------------------------------------------------------------------
// Weekly LinkedIn analytics: one row per upload (studojo.com parses it), newest per period kept.

type Num = Record<string, number>;
export interface AnalyticsWeek {
  id: number; file: string; uploadedAt: string; periodStart: string | null; periodEnd: string | null;
  totals: Num;
  daily: Record<string, string | number>[];
  posts: { url: string | null; publishedOn: string | null; impressions: number | null; engagements: number | null; postId: number | null }[];
  demographics: Record<string, { value: string; pct: number }[]>;
}
const numbersOf = (v: unknown): Num => Object.fromEntries(Object.entries((v && typeof v === "object" ? v : {}) as Record<string, unknown>).filter(([, n]) => typeof n === "number" && Number.isFinite(n))) as Num;
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
function weekOfRow(r: Record<string, unknown>): AnalyticsWeek | null {
  const d = jsonOf<Record<string, unknown> | null>(r.data, null);
  if (!d || typeof d !== "object" || !isAnalyticsRef(r.file_url)) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") as Record<string, unknown>[] : []);
  const demographics: AnalyticsWeek["demographics"] = {};
  for (const [k, rows] of Object.entries((d.demographics as Record<string, unknown>) ?? {})) {
    demographics[k] = list(rows).filter((x) => typeof x.value === "string" && typeof x.pct === "number").map((x) => ({ value: x.value as string, pct: x.pct as number }));
  }
  return {
    id: Number(r.id), file: String(r.file_url), uploadedAt: iso(r.uploaded_at) ?? "",
    periodStart: (r.period_start as string) ?? null, periodEnd: (r.period_end as string) ?? null,
    totals: numbersOf(d.totals),
    daily: list(d.daily).filter((x) => typeof x.date === "string").map((x) => ({ ...numbersOf(x), date: x.date as string })),
    posts: list(d.posts).map((x) => ({
      url: typeof x.url === "string" ? x.url : null, publishedOn: typeof x.publishedOn === "string" ? x.publishedOn : null,
      impressions: numOrNull(x.impressions), engagements: numOrNull(x.engagements), postId: numOrNull(x.postId),
    })),
    demographics,
  };
}
/** A fellow's newest uploads, one per period (the newest upload wins when a week is uploaded twice), newest week first. */
async function weeklyAnalyticsOf(id: number, limit: number, ex: Exec = db): Promise<AnalyticsWeek[]> {
  const rows = (await ex.execute(sql`
    SELECT DISTINCT ON (COALESCE(period_end::text, id::text)) id, file_url, to_char(period_start, 'YYYY-MM-DD') AS period_start,
      to_char(period_end, 'YYYY-MM-DD') AS period_end, data, uploaded_at
    FROM ugc_creator_analytics WHERE creator_id = ${id}
    ORDER BY COALESCE(period_end::text, id::text), uploaded_at DESC
  `)).rows as Record<string, unknown>[];
  return rows.map(weekOfRow).filter((w): w is AnalyticsWeek => !!w)
    .sort((a, b) => String(b.periodEnd ?? b.uploadedAt).localeCompare(String(a.periodEnd ?? a.uploadedAt))).slice(0, limit);
}

// ---------------------------------------------------------------------------
// What Claude Code reads (/api/agent)
// ---------------------------------------------------------------------------

/** The roster: names, ids, the days already taken. No personal details. */
export async function agentRoster() {
  await ensureCreatorTables();
  const today = istDate();
  const [fs, posts, drafts, rules] = await Promise.all([fellows(), postsOf(null), draftsOf(null), programmeRules()]);
  return {
    today,
    programme: {
      postingDays: rules.postingDays, postsPerWeek: rules.postsPerWeek, studojoPerWeek: studojoPerWeek(rules), eachWeek: weekRule(rules),
      ownPlans: "A fellow with a plan below has their own weekly numbers instead of these. Their plan's eachWeek is the rule for them.",
      friends: FRIEND_NOTE,
    },
    fellows: fs.filter((f) => f.status !== "removed").map((f) => {
      const ps = posts.filter((p) => p.creatorId === f.id), ds = drafts.filter((d) => d.creatorId === f.id);
      return {
        id: f.id, name: f.name, college: f.college, field: f.field, cohort: f.cohort, paused: f.status === "paused", joined: f.joined,
        plan: f.plan ? { ...f.plan, studojoPerWeek: studojoPerWeek(rulesFor(f, rules)) ?? 0, eachWeek: weekRule(rulesFor(f, rules), f.friend) } : null,
        ...(f.friend ? { friend: true, eachWeek: weekRule(rulesFor(f, rules), true) } : {}),
        waitingForReview: ds.filter((d) => d.status === "review").length, sentBack: ds.filter((d) => d.status === "changes").length,
        approvedNotUpYet: ps.filter((p) => p.status === "ready").length, posted: ps.filter(isPosted).length,
        takenDays: [...ps.filter(isLivePost).map((p) => p.due), ...ds.map((d) => d.due)].filter((d) => d >= today).sort(),
      };
    }),
  };
}

// Application answers Claude may use. Contact details are never sent.
// team_notes here are the team's notes from calls at the application stage (before they became a fellow).
const APPLICATION_FIELDS = ["course", "year_of_study", "graduation_year", "field", "target_roles", "dream_companies", "looking_for",
  "topics", "avoid_topics", "story_work", "story_setback", "story_lesson", "tone", "why_join", "fellowship_goals",
  "best_post_url", "post_frequency", "last_posted", "crossed_1k", "connections", "can_commit", "studojo_ok", "team_notes"];

async function applicationOf(applicationId: number | null) {
  if (!applicationId) return null;
  const cols = ((await db.execute(sql`
    SELECT column_name FROM information_schema.columns WHERE table_name = 'ugc_applications'
  `)).rows as { column_name: string }[]).map((r) => r.column_name).filter((c) => APPLICATION_FIELDS.includes(c));
  if (!cols.length) return null;
  const r = (await db.execute(sql`SELECT ${sql.raw(cols.map((c) => `"${c}"`).join(", "))} FROM ugc_applications WHERE id = ${applicationId}`)).rows[0];
  return (r as Record<string, unknown>) ?? null;
}

function agentPost(p: Post, own: Post[], all: Post[]) {
  // Only posts that came through the review flow carry Claude's original (a blocked hand-written post has review.blocked only).
  const r = p.review && p.review.claudeBody != null ? p.review : null;
  return {
    id: p.id, title: p.title, body: p.body, kind: p.kind, due: p.due, status: p.status, copied: !!p.copiedAt,
    postedOn: p.postedAt ? istDate(p.postedAt) : null, url: p.url, fellowsOwnLine: p.ownLine,
    numbers: p.impressions != null ? { impressions: p.impressions, reactions: p.reactions, comments: p.comments, reportedOn: p.metricsAt ? istDate(p.metricsAt) : null } : null,
    verdict: verdictOf(p, own, all), insight: p.insight,
    // The fellow's LinkedIn export: every metric LinkedIn gave, and who saw it (top 5 of each kind).
    analytics: p.analytics ? {
      uploadedOn: p.analytics.uploadedAt ? istDate(p.analytics.uploadedAt) : null, metrics: p.analytics.metrics,
      whoSawIt: Object.fromEntries(Object.entries(p.analytics.demographics).map(([k, rows]) => [k, rows.slice(0, 5).map((r) => `${r.value} ${Math.round(r.pct * 1000) / 10}%`)])),
    } : null,
    photoIdea: p.photoIdea,
    photos: { added: p.photos.length, byTeam: p.photos.filter((x) => p.review?.teamPhotos?.includes(x)).length, fellowHadNone: !!p.photoHelpAt || p.photos.some((x) => p.review?.teamPhotos?.includes(x)) },
    // What the team changed before approving: the best signal for how to write the next one.
    whatClaudeWrote: !r ? "written by the team" : r.editedByTeam ? { title: r.claudeTitle, body: r.claudeBody } : "approved exactly as Claude wrote it",
    feedbackGiven: r ? r.feedback.map((f) => f.text) : [],
    // The fellow rewrote it in their own words: how they write, which beats any guess. waitingForTeam is a version not yet decided.
    fellowRewrote: (p.review?.fellowVersions ?? []).map((v) => ({ before: asLines(v.before), theirVersion: asLines(v.text), ...(v.keptOriginal ? { teamKeptTheOriginal: v.reply } : { approvedAs: v.final === v.text ? "exactly as they wrote it" : asLines(v.final ?? "") }) })),
    ...(p.fellowVersion ? { fellowVersionWaitingForTeam: asLines(p.fellowVersion.text) } : {}),
  };
}
export const agentDraft = (d: Draft) => ({
  id: d.id, title: d.title, body: d.body, kind: d.kind, due: d.due, angle: d.angle, photoIdea: d.photoIdea,
  status: d.status === "changes" ? "sent back with feedback" : "waiting for review", feedback: d.feedback, versions: d.versions.length,
});

// One fellow's context is capped, so it stays readable however much they tell us:
// a fellow can talk to their page for hours (30 stories a day, up to 8,000
// characters each), and over twelve weeks their posts pile up too. Claude gets
// the newest stories in full up to STORY_BUDGET characters and can open the
// rest page by page; the newest posts in full and the rest as one line each.
// The repeat check on drafts still compares against everything (checkContext).
const STORY_BUDGET = 30_000;
const OLDER_LISTED = 60;
const RECENT_POSTS = 12;
const RECENT_EARLIER = 10;
// The longest text sent as one string. Longer text goes as a list of lines,
// because file readers cut very long lines and a spoken story has no breaks.
const LINE = 1_500;

type Story = Awaited<ReturnType<typeof storiesOf>>[number];

/** Long text as a list of lines of at most LINE characters, split at line breaks, then sentence ends, then spaces. */
export function asLines(text: string): string | string[] {
  if (text.length <= LINE) return text;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    let rest = line;
    while (rest.length > LINE) {
      const head = rest.slice(0, LINE);
      const cut = Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "));
      const at = cut > LINE / 3 ? cut + 1 : head.lastIndexOf(" ") > LINE / 3 ? head.lastIndexOf(" ") : LINE;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trimStart();
    }
    out.push(rest);
  }
  return out;
}
/** Every string in a value, long ones as lists of lines. */
function readable(v: unknown): unknown {
  if (typeof v === "string") return asLines(v);
  if (Array.isArray(v)) return v.map(readable);
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, readable(x)]));
  return v;
}

/** Stories (newest first) in pages of at most STORY_BUDGET characters; a page always holds at least one story. */
export function storyPages<T extends { text: string }>(stories: T[]): T[][] {
  const pages: T[][] = [];
  let size = 0;
  for (const s of stories) {
    if (!pages.length || (pages[pages.length - 1].length && size + s.text.length > STORY_BUDGET)) { pages.push([]); size = 0; }
    pages[pages.length - 1].push(s);
    size += s.text.length;
  }
  return pages;
}
const agentStory = (s: Story) => ({
  id: s.id, asked: s.prompt, said: s.text, spoken: s.spoken, on: istDate(s.createdAt),
  ...(s.replyTo ? { answers: s.replyTo } : {}),
  ...(s.readBack ? { readBack: s.readBack } : {}),
});

/** One page of a fellow's stories in full, newest first (page 1 is the one in their context). */
export async function agentStories(id: number, page: number) {
  await ensureCreatorTables();
  const f = await fellow(id);
  if (!f || f.status === "removed") return null;
  const pages = storyPages(await storiesOf(id));
  return readable({ fellow: { id: f.id, name: f.name }, page, pages: pages.length, stories: (pages[page - 1] ?? []).map(agentStory) });
}

/** One fellow's context: the only student data Claude sees while writing for them. */
export async function agentFellow(id: number) {
  await ensureCreatorTables();
  const f = await fellow(id);
  if (!f || f.status === "removed") return null;
  const today = istDate();
  const [own, all, ds, stories, earlier, rules, pb, application, weeks] = await Promise.all([
    postsOf(id), postsOf(null), draftsOf(id), storiesOf(id), earlierPostsOf(id), programmeRules(), playbook(), applicationOf(f.applicationId), weeklyAnalyticsOf(id, 4),
  ]);
  const usual = (k?: Kind) => median(all.filter((p) => measured(p) && (!k || p.kind === k)).map(imp));
  const pages = storyPages(stories);
  const older = pages.slice(1).flatMap((ss, i) => ss.map((s) => ({ s, page: i + 2 })));
  const recentPosts = own.slice(-RECENT_POSTS), olderPosts = own.slice(0, -RECENT_POSTS);
  const recentEarlier = earlier.slice(-RECENT_EARLIER), olderEarlier = earlier.slice(0, -RECENT_EARLIER);
  return readable({
    today,
    howToRead: [
      "This file is capped so it stays readable however much the fellow tells us.",
      `Text longer than ${LINE.toLocaleString("en-US")} characters comes as a list of lines: read them in order as one text.`,
      `stories holds their newest stories in full. olderStories lists the rest with the page each is on: ./dash GET /fellows/${f.id}/stories/<page> reads a page in full. Open older pages when you need more material.`,
      `posts holds their newest ${RECENT_POSTS} posts in full and olderPosts the rest, one line each. earlierPosts and olderEarlierPosts work the same way.`,
      "weeklyAnalytics is their last 4 weekly LinkedIn exports, newest first: what their whole account did that week, day by day, and each post in it (ourPostId links it to posts).",
      "When you save drafts, the admin panel checks them for repeats against all of their posts, so you don't have to.",
      "Every draft needs photoIdea: one sentence on which of the fellow's own photos to post with it, written to them (\"A photo of you at your desk\"), since they read it on their page. Suggest a photo they very likely already have on their phone. No post goes up without a photo; if they have none, their page offers a free photo.",
      "A post's fellowRewrote is the fellow rewriting it in their own words, and what the team approved: write their next posts closer to how they write. fellowVersionWaitingForTeam is one the team hasn't decided yet.",
      "A story's readBack is their page's quick read of one talk (covers lists the saved parts it read): usable is what can become a post, leaveOut is what to skip. answers names the story a follow-up answer belongs to. What they said wins over the readBack.",
      ...(f.friend ? [`${f.name} is a friend of the team, not a fellow. ${FRIEND_NOTE} The admin panel refuses a Studojo post for them.`] : []),
    ],
    fellow: { id: f.id, name: f.name, firstName: f.first, college: f.college, field: f.field, cohort: f.cohort, paused: f.status === "paused", linkedin: f.linkedin, joined: f.joined, connectionsAtJoin: f.connectionsAtJoin },
    application,
    teamNotes: f.teamNotes,
    learnings: f.learnings,
    stories: (pages[0] ?? []).map(agentStory),
    olderStories: {
      count: older.length,
      pages: Math.max(0, pages.length - 1),
      list: older.slice(0, OLDER_LISTED).map(({ s, page }) => ({ id: s.id, page, on: istDate(s.createdAt), asked: s.prompt, opening: s.text.slice(0, 160) + (s.text.length > 160 ? "…" : "") })),
      notListed: Math.max(0, older.length - OLDER_LISTED),
    },
    // Their weekly LinkedIn exports, newest first: account totals, day by day, every post in the file
    // (ourPostId when it's one of theirs here) and who saw their content (top 5 of each kind).
    weeklyAnalytics: weeks.map((w) => ({
      period: `${w.periodStart ?? "?"} to ${w.periodEnd ?? "?"}`, uploadedOn: w.uploadedAt ? istDate(w.uploadedAt) : null,
      totals: w.totals, daily: w.daily,
      posts: w.posts.map((p) => ({ ourPostId: p.postId, publishedOn: p.publishedOn, impressions: p.impressions, engagements: p.engagements, url: p.url })),
      whoSaw: Object.fromEntries(Object.entries(w.demographics).map(([k, rows]) => [k, rows.slice(0, 5).map((r) => `${r.value} ${Math.round(r.pct * 1000) / 10}%`)])),
    })),
    earlierPosts: recentEarlier,
    olderEarlierPosts: {
      count: olderEarlier.length,
      list: olderEarlier.slice(-OLDER_LISTED).map((e) => ({ id: e.id, title: e.title, postedOn: e.posted_on, impressions: e.impressions, opening: e.body.slice(0, 120) + (e.body.length > 120 ? "…" : "") })),
    },
    posts: recentPosts.map((p) => agentPost(p, own, all)),
    olderPosts: olderPosts.map((p) => ({
      id: p.id, title: p.title, kind: p.kind, due: p.due, status: p.status, impressions: p.impressions,
      verdict: verdictOf(p, own, all)?.level ?? null, insight: p.insight ? p.insight.slice(0, 300) : null,
    })),
    drafts: ds.map(agentDraft),
    takenDays: [...own.filter(isLivePost).map((p) => p.due), ...ds.map((d) => d.due)].filter((d) => d >= today).sort(),
    programme: {
      postingDays: rules.postingDays, postsPerWeek: rulesFor(f, rules).postsPerWeek, studojoPerWeek: studojoPerWeek(rulesFor(f, rules)), eachWeek: weekRule(rulesFor(f, rules), f.friend),
      ...(f.friend ? { friend: `${f.name} is a friend of the team, not a fellow: personal posts only, no Studojo posts. Not counted in the programme's numbers.` } : {}),
      ownPlan: f.plan ? "These numbers are this fellow's own plan, set by the team; they replace the programme's." : null,
      postsWithNumbers: all.filter(measured).length, usualImpressions: usual(), usualStudojoPost: usual("studojo"), usualPersonalPost: usual("personal"),
    },
    playbook: pb.text,
  });
}

/** Drafts the team sent back. Only for fellows Claude may write for: not paused or removed ones (revisions are refused for them). */
export async function agentFeedback() {
  await ensureCreatorTables();
  const [fs, ds] = await Promise.all([fellows(), draftsOf(null)]);
  const byId = new Map(fs.map((f) => [f.id, f]));
  const back = ds.filter((d) => d.status === "changes");
  const writable = back.filter((d) => byId.get(d.creatorId)?.status === "active");
  const out = writable.map((d) => ({
    fellow: { id: d.creatorId, name: byId.get(d.creatorId)?.name ?? "" }, ...agentDraft(d), openFeedback: d.feedback.filter((f) => !f.resolvedAt).map((f) => f.text),
  }));
  const held = back.length - writable.length;
  return { count: out.length, drafts: out, ...(held ? { notListed: `${held} more ${held === 1 ? "draft is" : "drafts are"} for paused or removed fellows: leave them until the team brings the fellow back.` } : {}) };
}

const inProgramme = (f: Fellow | undefined) => !!f && f.status !== "removed" && !f.friend;

export async function agentResults(pending: boolean) {
  await ensureCreatorTables();
  const [fs, all] = await Promise.all([fellows(), postsOf(null)]);
  const byFellow = new Map<number, Post[]>();
  for (const p of all) { if (!byFellow.has(p.creatorId)) byFellow.set(p.creatorId, []); byFellow.get(p.creatorId)!.push(p); }
  const meta = new Map(fs.map((f) => [f.id, f]));
  const out = all.filter((p) => measured(p) && (!pending || !p.insight)).map((p) => ({
    fellow: { id: p.creatorId, name: meta.get(p.creatorId)?.name ?? "", field: meta.get(p.creatorId)?.field ?? null },
    ...agentPost(p, byFellow.get(p.creatorId) ?? [], all),
  })).sort((a, b) => String(b.postedOn).localeCompare(String(a.postedOn)));
  return {
    posts: out, withoutInsight: out.filter((p) => !p.insight).length,
    postedStillWaitingForNumbers: all.filter((p) => isPosted(p) && p.impressions == null).length,
    // Counted as the desk counts the goal: fellows still in the programme (not removed, not friends of the team).
    studojoPostImpressions: all.filter((p) => isPosted(p) && p.kind === "studojo" && inProgramme(meta.get(p.creatorId))).reduce((s, p) => s + imp(p), 0),
    goal: (await programmeRules()).goal?.impressions ?? 1_000_000,
  };
}

export async function setInsight(postId: number, note: unknown) {
  const text = str(note, 1500);
  if (text.length < 10) throw new Refused("Send the note as text.");
  const r = (await db.execute(sql`
    UPDATE ugc_creator_posts SET insight = ${text}, insight_at = NOW() WHERE id = ${postId} AND status = 'posted' AND impressions IS NOT NULL RETURNING id
  `)).rows;
  if (!r.length) throw new Refused("No posted post with numbers has that id.", 404);
}

/**
 * Adds Claude's notes from a call or the web app to the team's notes; never replaces them. Under the fellow's lock,
 * so a save from the desk can't cross it, and refused when the notes would be over the limit (audit, 12 Dec 2026:
 * the end was cut off, which dropped the very notes being added).
 */
export async function appendTeamNotes(fellowId: number, text: unknown) {
  const t = fitted(text, 6000, "The notes");
  if (t.length < 10) throw new Refused("Send the notes as text.");
  return forFellow(fellowId, async (tx) => {
    const f = await fellow(fellowId, tx);
    if (!f) throw new Refused("No fellow with that id.", 404);
    const next = appendNote(f.teamNotes, `Added by Claude on ${istDate()}:\n${t}`, TEAM_NOTES_MAX);
    if (next == null) {
      throw new Refused(`${f.name}'s notes are nearly full: with these they'd be over ${TEAM_NOTES_MAX.toLocaleString("en-US")} characters. Send a shorter note, or ask the team to trim the notes on the calendar.`, 413);
    }
    await tx.execute(sql`UPDATE ugc_creators SET team_notes = ${next} WHERE id = ${fellowId}`);
    return next;
  });
}

export async function addEarlierPosts(fellowId: number, posts: unknown) {
  if (!Array.isArray(posts) || !posts.length || posts.length > 100) throw new Refused("Send between 1 and 100 posts as posts: [...].");
  const f = await fellow(fellowId);
  if (!f) throw new Refused("No fellow with that id.", 404);
  const have = (await earlierPostsOf(fellowId)).map((e) => runs(e.body));
  let added = 0, skipped = 0;
  for (const raw of posts as Record<string, unknown>[]) {
    const body = str(raw?.body, 6000);
    const r = runs(body);
    if (body.length < 40 || have.some((h) => overlap(r, h) >= 0.8)) { skipped++; continue; }
    const imps = raw?.impressions == null || raw.impressions === "" ? null : Number(raw.impressions);
    const url = str(raw?.url, 500);
    await db.execute(sql`
      INSERT INTO ugc_creator_earlier_posts (creator_id, title, body, posted_on, url, impressions)
      VALUES (${fellowId}, ${str(raw?.title, 140) || null}, ${body}, ${isDay(raw?.postedOn) ? raw.postedOn : null}::date,
              ${/^https?:\/\/(www\.)?linkedin\.com\//i.test(url) ? url : null}, ${Number.isFinite(imps) ? Math.max(0, Math.round(imps as number)) : null})
    `);
    have.push(r);
    added++;
  }
  return { added, skipped, earlierPosts: have.length };
}

/**
 * Claude replaces what works for one fellow. Never with nothing, and only for a fellow who's there (audit, 12 Dec
 * 2026: a malformed call blanked it, and an unknown id answered ok).
 */
export async function setLearnings(fellowId: number, text: unknown) {
  if (typeof text !== "string" || !text.trim()) throw new Refused("Send what works for them as text: { \"text\": \"...\" }. It can't be empty.");
  const t = fitted(text, LEARNINGS_MAX, "What works for them");
  await forFellow(fellowId, async (tx) => {
    const f = await fellow(fellowId, tx);
    if (!f || f.status === "removed") throw new Refused("No fellow with that id.", 404);
    await tx.execute(sql`UPDATE ugc_creators SET learnings = ${t} WHERE id = ${fellowId}`);
  });
}

export const HIRING = HIRING_PIPELINE;

// Missed posts move up the calendar every half hour, from when the server starts (fellowship-rollover.server.ts).
startRollover();
