// Missed posts move up the calendar. The founder (29 Nov 2026): "if something is missed, keep moving it up the
// calendar for them". An approved post that wasn't posted by its day, or a draft still waiting past its day, moves
// to the fellow's next free posting day (today, if today is one and nothing else is on it), oldest first so the
// order holds. It keeps moving each time it's missed.
//
// The day a post was first meant for stays in planned_due, and every week count (the run, completed weeks,
// milestones, standing) goes by that day, so moving a missed post never makes a week look complete. Each move is
// also kept in the post's review.moved. Paused and removed fellows are left alone, and so are blocked posts (the
// team gives those a new date when it releases them).
//
// Runs every 30 minutes, on one pod at a time (a Postgres advisory lock held for the run's transaction).
//
// Drafts move from the start: a draft past its day can't be approved (the calendar refuses a past date and
// "Approve all" skips it), so it sat in "To review" for good (the founder, 30 Nov). Posts move once the fellow
// page counts a moved post toward its first week (frontend #443); until then MOVE_POSTS stays off.
import db from "./db.server";
import { sql } from "drizzle-orm";
import { ensureCreatorTables } from "./ugc-creators.server";

const LOCK_KEY = 7402911;
const EVERY_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
/** Turn on when frontend #443 is live. FELLOWSHIP_ROLL_POSTS=on turns it on without a code change (tests). */
const MOVE_POSTS = false;
const movePosts = () => MOVE_POSTS || process.env.FELLOWSHIP_ROLL_POSTS === "on";

/** Today in India as "YYYY-MM-DD". */
export const istDay = (now: Date = new Date()) => new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayName = (day: string) => DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()];

/** The next `n` posting days from `from` (included) that aren't taken, in order. */
export function nextFreeDays(from: string, postingDays: string[], taken: Set<string>, n: number): string[] {
  const days = postingDays.filter((d) => DAY_NAMES.includes(d));
  const allowed = new Set(days.length ? days : DEFAULT_DAYS);
  const out: string[] = [];
  for (let i = 0; out.length < n && i < 366; i++) {
    const d = addDays(from, i);
    if (allowed.has(dayName(d)) && !taken.has(d)) {
      out.push(d);
      taken.add(d);
    }
  }
  return out;
}

type Row = Record<string, unknown>;
const rowsOf = (r: { rows: unknown[] }) => r.rows as Row[];
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").slice(0, 10));

/**
 * Moves every missed post and overdue draft of active fellows to their next free posting days. Returns what
 * moved; does nothing (and returns zeros) when another pod is already doing it.
 */
export async function rollMissed(now: Date = new Date()): Promise<{ posts: number; drafts: number }> {
  await ensureCreatorTables();
  const today = istDay(now);
  return db.transaction(async (tx) => {
    const got = rowsOf(await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${LOCK_KEY}) AS ok`))[0];
    if (!got?.ok) return { posts: 0, drafts: 0 };
    const rules = rowsOf(await tx.execute(sql`SELECT rules->'postingDays' AS days FROM ugc_programme WHERE id = 1`))[0];
    const postingDays = Array.isArray(rules?.days) ? (rules!.days as unknown[]).map(String) : DEFAULT_DAYS;

    const fellows = rowsOf(await tx.execute(sql`
      SELECT DISTINCT c.id FROM ugc_creators c
      WHERE c.status = 'active' AND (
        (${movePosts()}::boolean AND EXISTS (SELECT 1 FROM ugc_creator_posts p WHERE p.creator_id = c.id AND p.status = 'ready' AND p.due_date < ${today}::date))
        OR EXISTS (SELECT 1 FROM ugc_creator_drafts d WHERE d.creator_id = c.id AND d.due_date < ${today}::date)
      )
      ORDER BY c.id
    `)).map((r) => Number(r.id));

    let posts = 0;
    let drafts = 0;
    for (const id of fellows) {
      // The same lock the calendar takes before changing a fellow's posts.
      const live = rowsOf(await tx.execute(sql`SELECT status FROM ugc_creators WHERE id = ${id} FOR UPDATE`))[0];
      if (live?.status !== "active") continue;
      const taken = new Set<string>([
        ...rowsOf(await tx.execute(sql`
          SELECT due_date FROM ugc_creator_posts WHERE creator_id = ${id} AND status <> 'blocked' AND due_date >= ${today}::date
        `)).map((r) => day(r.due_date)),
        ...rowsOf(await tx.execute(sql`SELECT due_date FROM ugc_creator_drafts WHERE creator_id = ${id} AND due_date >= ${today}::date`)).map((r) =>
          day(r.due_date),
        ),
      ]);
      const missed = [
        ...(movePosts()
          ? rowsOf(await tx.execute(sql`
              SELECT id, due_date, 'post' AS what FROM ugc_creator_posts
              WHERE creator_id = ${id} AND status = 'ready' AND due_date < ${today}::date
            `))
          : []),
        ...rowsOf(await tx.execute(sql`
          SELECT id, due_date, 'draft' AS what FROM ugc_creator_drafts WHERE creator_id = ${id} AND due_date < ${today}::date
        `)),
      ].sort((a, b) => day(a.due_date).localeCompare(day(b.due_date)) || (a.what === b.what ? Number(a.id) - Number(b.id) : a.what === "post" ? -1 : 1));
      const to = nextFreeDays(today, postingDays, taken, missed.length);
      for (let i = 0; i < missed.length && i < to.length; i++) {
        const m = missed[i];
        const move = { from: day(m.due_date), to: to[i], at: now.toISOString() };
        if (m.what === "post") {
          await tx.execute(sql`
            UPDATE ugc_creator_posts
            SET planned_due = COALESCE(planned_due, due_date), due_date = ${to[i]}::date, updated_at = NOW(),
                review = jsonb_set(COALESCE(review, '{}'::jsonb), '{moved}', COALESCE(review->'moved', '[]'::jsonb) || ${JSON.stringify([move])}::jsonb)
            WHERE id = ${Number(m.id)} AND status = 'ready'
          `);
          posts++;
        } else {
          await tx.execute(sql`UPDATE ugc_creator_drafts SET due_date = ${to[i]}::date, updated_at = NOW() WHERE id = ${Number(m.id)}`);
          drafts++;
        }
      }
    }
    return { posts, drafts };
  });
}

let started = false;

/** Starts the half-hourly run in this process (once). Set FELLOWSHIP_ROLLOVER=off to keep it from running. */
export function startRollover(): void {
  if (started || process.env.FELLOWSHIP_ROLLOVER === "off" || process.env.NODE_ENV === "test") return;
  started = true;
  const run = () =>
    rollMissed()
      .then((r) => {
        if (r.posts || r.drafts) console.info(`[fellowship-rollover] moved ${r.posts} missed post(s) and ${r.drafts} overdue draft(s) up the calendar`);
      })
      .catch((e) => console.error("[fellowship-rollover] failed:", e instanceof Error ? e.message : e));
  setTimeout(run, 60_000).unref();
  setInterval(run, EVERY_MS).unref();
}
