import { randomBytes, randomInt } from "node:crypto";
import db from "~/lib/db.server";
import { sql } from "drizzle-orm";

// Fellows of the Studojo Growth Fellowship (the LinkedIn UGC programme):
// applicants the team has taken on. The team's admin writes and approves their
// posts; each fellow works through them on their own page
// (https://studojo.com/fellowship-growth/<slug>), which only reads and writes
// rows. This is the one place that creates or alters these tables (studojo.com
// runs no DDL). Every statement is idempotent and never drops or renames anything.

// One run at a time per process: the start-up call and the first requests
// share it, so their CREATE statements never race each other.
let ready: Promise<void> | null = null;

export function ensureCreatorTables(): Promise<void> {
  if (!ready) {
    ready = createTables().catch((e) => {
      ready = null; // try again on the next call
      throw e;
    });
  }
  return ready;
}

async function createTables() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creators (
      id SERIAL PRIMARY KEY,
      application_id INTEGER UNIQUE,
      token TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT,
      whatsapp TEXT,
      linkedin_url TEXT,
      college TEXT,
      field TEXT,
      cohort TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      connections_at_join INTEGER,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_posts (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'personal',
      due_date DATE NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      copied_at TIMESTAMPTZ,
      own_line TEXT,
      posted_at TIMESTAMPTZ,
      post_url TEXT,
      impressions INTEGER,
      reactions INTEGER,
      comments INTEGER,
      screenshot_url TEXT,
      metrics_at TIMESTAMPTZ,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ugc_creator_posts_creator ON ugc_creator_posts (creator_id, due_date)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_stories (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      prompt TEXT,
      text TEXT NOT NULL,
      spoken BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_connections (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      connections INTEGER NOT NULL,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // The review flow: Claude's drafts wait here until a person approves them.
  // A separate table, so no student-side query can ever show a draft. Approving
  // moves the draft into ugc_creator_posts as 'ready' and deletes it here.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_drafts (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'personal',
      due_date DATE NOT NULL,
      angle TEXT,
      status TEXT NOT NULL DEFAULT 'review',
      batch TEXT,
      feedback JSONB NOT NULL DEFAULT '[]'::jsonb,
      versions JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ugc_creator_drafts_creator ON ugc_creator_drafts (creator_id, due_date)`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS review JSONB`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS insight TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS insight_at TIMESTAMPTZ`);
  // What works for this fellow (written by Claude, editable by the team), and
  // the private part of their page's address.
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS learnings TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS slug TEXT`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_ugc_creators_slug ON ugc_creators (slug) WHERE slug IS NOT NULL`);
  await db.execute(sql`
    UPDATE ugc_creators
    SET slug = COALESCE(NULLIF(left(lower(regexp_replace(split_part(btrim(full_name), ' ', 1), '[^a-zA-Z]', '', 'g')), 20), ''), 'fellow')
               || '-' || substr(md5(random()::text || id::text || clock_timestamp()::text), 1, 8)
    WHERE slug IS NULL
  `);
  // The team's call notes on each fellow ("About them"), which Claude reads
  // before writing, and when the team last nudged them. Admin only: the
  // fellows' own pages must never select these.
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS team_notes TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS nudged_at TIMESTAMPTZ`);
  // A fellow's own weekly plan ({postsPerWeek, studojoPerWeek}) in place of the programme's, when the team sets
  // one (the founder, 15 Nov 2026: fewer posts for a fellow who doesn't want promotional ones). NULL = the programme's.
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS plan JSONB`);
  // A friend of the team, not a fellow (24 Nov 2026): someone the team writes LinkedIn posts for from what they
  // tell us. Personal posts only (never a Studojo post), no reminders or nudges, not held to the programme's rules
  // and not counted in its numbers. Their drafts are reviewed and approved like anyone's. Set on their desk.
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS friend BOOLEAN NOT NULL DEFAULT false`);
  // The day a post was first meant for, kept when a missed post moves up the calendar (fellowship-rollover.server.ts,
  // 29 Nov 2026). Week counts go by it, so a moved post never makes a week look complete. NULL: never moved.
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS planned_due DATE`);
  // The same for a draft the queue moves before it's approved (12 Dec 2026), so approval can carry it to the post.
  await db.execute(sql`ALTER TABLE ugc_creator_drafts ADD COLUMN IF NOT EXISTS planned_due DATE`);
  // What a fellow went on to, marked by the team on their applicant profile:
  // the growth internship at Studojo, or a referral to someone hiring in our
  // network. These fill the last two stages of the applicants' pipeline.
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS intern_at TIMESTAMPTZ`);
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS referred_at TIMESTAMPTZ`);
  // The programme a fellow is on when it isn't the fellowship itself, shown under "Growth Fellowship" on their page
  // and next to their name in the admin ("Internship 2.0", the founder, 8 Dec 2026). Null for everyone else.
  await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS programme_label TEXT`);
  // 3 Nov 2026, the founder: no post goes up without a photo. Claude suggests
  // one with every draft (photo_idea, carried onto the post when it's approved).
  // photo_url holds a JSON array of "fellow-proof/<creatorId>/<postId>/photo/
  // <uploadMs>-<12 hex>.jpg", added by the fellow on their page or by the team
  // here. photo_help_at is when the fellow said they have no photo for it.
  await db.execute(sql`ALTER TABLE ugc_creator_drafts ADD COLUMN IF NOT EXISTS photo_idea TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS photo_idea TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS photo_url TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS photo_help_at TIMESTAMPTZ`);
  // A fellow can rewrite an approved post in their own words (the founder, 7 Nov 2026): their version waits in
  // rewrite_body (sent at rewrite_at) and the post stays locked on their page until the team approves it, when it
  // becomes the post, or keeps the original, with a note their page shows (rewrite_reply).
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS rewrite_body TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS rewrite_at TIMESTAMPTZ`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS rewrite_reply TEXT`);
  // The fellow's page reads each talk back to them (what we heard, what can become a post, what we'll
  // leave out, follow-up questions) and keeps that read-back on the talk's last story. An answer to one
  // of those follow-up questions names the story it answers.
  await db.execute(sql`ALTER TABLE ugc_creator_stories ADD COLUMN IF NOT EXISTS coach JSONB`);
  await db.execute(sql`ALTER TABLE ugc_creator_stories ADD COLUMN IF NOT EXISTS reply_to INTEGER`);
  // Since 3 Nov 2026 fellows upload each post's LinkedIn analytics export (an .xlsx) instead of
  // screenshots (the founder: "scrap the screenshot idea"). studojo.com stores the files (refs, as
  // photos are) and the parsed latest one: metrics, demographics, the post's date and link.
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS analytics_url TEXT`);
  await db.execute(sql`ALTER TABLE ugc_creator_posts ADD COLUMN IF NOT EXISTS analytics JSONB`);
  // LinkedIn's export (the founder's guide, 4 Nov 2026) is a week of account-wide Content analytics,
  // not one post, so fellows upload it once a week and every upload is kept. studojo.com parses it into
  // data (totals, daily, the posts in it matched to ours, demographics) and also fills in each matching
  // post's impressions and analytics. Admin and Claude read the newest row per period_end.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_analytics (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      file_url TEXT NOT NULL,
      period_start DATE,
      period_end DATE,
      data JSONB NOT NULL,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ugc_creator_analytics_creator ON ugc_creator_analytics (creator_id, uploaded_at DESC)`);
  // Emails the team sends a fellow from the desk in one click (the founder, 9 Nov 2026): a nudge, a request
  // for stories, or for a post's numbers (post_id). Kept as sent, so the desk shows who was emailed today.
  // Admin only.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_emails (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      post_id INTEGER,
      kind TEXT NOT NULL,
      to_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      sent_by TEXT,
      status TEXT NOT NULL DEFAULT 'sending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ugc_creator_emails_creator ON ugc_creator_emails (creator_id, created_at DESC)`);
  // Posts a fellow wrote before the fellowship, so Claude never repeats them.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_creator_earlier_posts (
      id SERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES ugc_creators(id) ON DELETE CASCADE,
      title TEXT,
      body TEXT NOT NULL,
      posted_on DATE,
      url TEXT,
      impressions INTEGER,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ugc_creator_earlier_posts_creator ON ugc_creator_earlier_posts (creator_id)`);
  // Lessons for every fellow, no names (one row).
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_playbook (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      text TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by TEXT
    )
  `);
  await db.execute(sql`INSERT INTO ugc_playbook (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  // The programme's rules, the one copy both apps read (one row).
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ugc_programme (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      rules JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by TEXT
    )
  `);
  await db.execute(sql`INSERT INTO ugc_programme (id, rules) VALUES (1, ${JSON.stringify(PROGRAMME_RULES)}::jsonb) ON CONFLICT (id) DO NOTHING`);
  // 2 Nov 2026: the founder moved the programme from 3 posts a week (Tue, Thu,
  // Sat) to 5 (Mon to Fri, 2 of them about Studojo). Applied once, only to the
  // row still holding the original rules, so a later edit is never overwritten.
  const weekly = {
    postsPerWeek: PROGRAMME_RULES.postsPerWeek,
    studojoPerWeek: PROGRAMME_RULES.studojoPerWeek,
    postingDays: PROGRAMME_RULES.postingDays,
    weeks: PROGRAMME_RULES.weeks,
  };
  await db.execute(sql`
    UPDATE ugc_programme
    SET rules = rules || ${JSON.stringify(weekly)}::jsonb, updated_at = NOW(), updated_by = 'founder, 2 Nov 2026'
    WHERE id = 1 AND rules->'postsPerWeek' = '3'::jsonb AND rules->'postingDays' = '["Tue", "Thu", "Sat"]'::jsonb
      AND NOT rules ? 'studojoPerWeek'
  `);
  // 4 Nov 2026: the founder dropped the 2-week certificate and made the 12-week milestone a hiring opportunity
  // for top performers (which replaces the separate hiring step). Applied once, only while the row still has
  // the 2-week milestone, so a later edit is never overwritten.
  await db.execute(sql`
    UPDATE ugc_programme
    SET rules = jsonb_set(rules, '{milestones}', ${JSON.stringify(PROGRAMME_RULES.milestones)}::jsonb) || '{"hiringPipeline": null}'::jsonb,
        updated_at = NOW(), updated_by = 'founder, 4 Nov 2026'
    WHERE id = 1 AND rules->'milestones' @> '[{"id": "trial"}]'::jsonb
  `);  // 5 Nov 2026: the founder moved weeks to Wednesday to Tuesday, starting the day the first posts went out.
  // Applied once, only while the row still describes Monday weeks.
  await db.execute(sql`
    UPDATE ugc_programme
    SET rules = jsonb_set(rules, '{weeks}', ${JSON.stringify(PROGRAMME_RULES.weeks)}::jsonb), updated_at = NOW(), updated_by = 'founder, 5 Nov 2026'
    WHERE id = 1 AND rules->>'weeks' LIKE 'Weeks run Monday to Sunday%'
  `);
  // 15 Nov 2026: the founder, the goal is 1M impressions on Studojo posts by 30 Nov (was 25 Nov). Applied once.
  await db.execute(sql`
    UPDATE ugc_programme
    SET rules = jsonb_set(jsonb_set(rules, '{goal,by}', '"2026-11-30"'), '{plan}', (
          SELECT jsonb_agg(CASE WHEN c->>'by' = '2026-11-25' THEN c || '{"by": "2026-11-30"}'::jsonb ELSE c END ORDER BY i)
          FROM jsonb_array_elements(rules->'plan') WITH ORDINALITY AS t(c, i))),
        updated_at = NOW(), updated_by = 'founder, 15 Nov 2026'
    WHERE id = 1 AND rules->'goal'->>'by' = '2026-11-25' AND jsonb_typeof(rules->'plan') = 'array'
  `);
  // 9 Nov 2026: the founder, the month-1 milestone is the fellowship certificate, not an intern certificate.
  // Applied once, only while the row's month milestone still says "intern certificate".
  const month = PROGRAMME_RULES.milestones.find((m) => m.id === "month")!;
  await db.execute(sql`
    UPDATE ugc_programme
    SET rules = jsonb_set(rules, '{milestones}', (
          SELECT jsonb_agg(CASE WHEN m->>'id' = 'month' THEN m || ${JSON.stringify({ name: month.name, detail: month.detail })}::jsonb ELSE m END ORDER BY i)
          FROM jsonb_array_elements(rules->'milestones') WITH ORDINALITY AS t(m, i))),
        updated_at = NOW(), updated_by = 'founder, 9 Nov 2026'
    WHERE id = 1 AND jsonb_typeof(rules->'milestones') = 'array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(rules->'milestones') m WHERE m->>'id' = 'month' AND m->>'name' ILIKE '%intern certificate%')
  `);
}

/** 32 url-safe characters, kept for API use. */
export function newCreatorToken(): string {
  return randomBytes(24).toString("base64url");
}

// No 0/o, 1/l/i: people read these out and type them.
const SLUG_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/**
 * The fellow's page address: their first name and 8 random characters
 * ("riya-k3m9x2qa"). The random part keeps one fellow from guessing another's page.
 */
export function newCreatorSlug(fullName: string): string {
  const first = (fullName.trim().split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 20) || "fellow";
  let tail = "";
  for (let i = 0; i < 8; i++) tail += SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)];
  return `${first}-${tail}`;
}

// Fellow pages live on app.studojo.com (studojo.com/fellowship-growth/<slug> only redirects there).
export function studentLink(slug: string | null | undefined): string | null {
  return slug ? `https://app.studojo.com/fellowship-growth/${slug}` : null;
}

// ---------------------------------------------------------------------------
// Programme rules. Weeks run Wednesday to Tuesday, India time. A post belongs to
// the week of its due date. A week is complete when it has posts and every one
// of them is posted. The run is the complete weeks in a row counting back from
// last week, plus this week once it is complete (an unfinished current week
// does not break the run yet).
// ---------------------------------------------------------------------------

const IST_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const DAY = 86400000;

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

// The founder (4 Nov 2026): no 2-week certificate, and the 12-week milestone is a hiring opportunity for top performers.
export const MILESTONES = [
  { id: "month", weeks: 4, name: "1-month fellowship certificate", detail: "A certificate for your first month in the Studojo Growth Fellowship." },
  { id: "outreach", weeks: 8, name: "The new outreach tool", detail: "Exclusive access to Studojo's new outreach tool." },
  { id: "long", weeks: 12, name: "Hiring opportunity for top performers", detail: "Top performers are considered for roles at Studojo or referred to people hiring in our network." },
] as const;

export const HIRING_PIPELINE = {
  id: "pipeline",
  name: "Hiring pipeline",
  detail: "High performers are considered for internships at Studojo or referred to people hiring in our network.",
};

/** The rules both apps read, seeded into ugc_programme once; edit the row, not this. */
export const PROGRAMME_RULES = {
  goal: { impressions: 1_000_000, creators: 125, by: "2026-11-30" }, // impressions on Studojo posts (the founder, 15 Nov 2026)
  // The founder's plan (Oct 2026): where the programme should be by each date.
  // Measure progress against these, not a straight line to the goal.
  plan: [
    { by: "2026-11-01", creators: 35, posting: 21, impressions: 110_000 },
    { by: "2026-11-08", creators: 65, posting: 39, impressions: 310_000 },
    { by: "2026-11-15", creators: 95, posting: 57, impressions: 600_000 },
    { by: "2026-11-30", creators: 125, posting: 75, impressions: 1_000_000 },
  ],
  // The founder's decision (2 Nov 2026): 5 posts a week, 3 personal and 2 about Studojo.
  postingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
  postsPerWeek: 5,
  studojoPerWeek: 2,
  partnershipLabel: "In partnership with Studojo",
  weeks:
    "Weeks run Wednesday to Tuesday, India time (week 1 began Wednesday 4 November 2026, when the first posts went out). A week is complete when it has posts and every one is posted. Posts the team has blocked don't count.",
  milestones: MILESTONES.map((m) => ({ id: m.id, weeks: m.weeks, name: m.name, detail: m.detail })),
  // The 12-week milestone is now the hiring opportunity, so there is no separate hiring step.
  hiringPipeline: null,
};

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
  // A 'blocked' post was taken back by the team after approval. It is not
  // posted, and it is never the fellow's miss: it doesn't count as due, and a
  // week whose posts are all blocked neither counts nor breaks the run.
  const posts = allPosts.filter((p) => p.status !== "blocked");
  // A post belongs to the week it was first meant for, even after it moved up the calendar.
  const weekOfPost = (p: PostRow) => weekOf(dayOf(p.planned_due ?? p.due_date));
  const blockedWeeks = new Set(allPosts.filter((p) => p.status === "blocked").map(weekOfPost));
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
  const onlyBlocked = (w: string) => !byWeek.has(w) && blockedWeeks.has(w);
  let run = complete(thisWeek) ? 1 : 0;
  for (let w = addDays(thisWeek, -7); (byWeek.has(w) && complete(w)) || onlyBlocked(w); w = addDays(w, -7)) {
    if (!onlyBlocked(w)) run++;
  }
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

// Create the tables as soon as the server loads this module (at start-up in
// production): the fellows' pages on studojo.com only read and write rows, so
// they can't wait for an admin to visit first. A failure here is retried on
// the next call.
ensureCreatorTables().catch((e) => {
  const err = e as { code?: string; name?: string };
  console.error("[ugc-creators] table setup at start failed; it retries on first use", err?.code ?? err?.name ?? "unknown");
});
