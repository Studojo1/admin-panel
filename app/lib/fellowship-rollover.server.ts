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
// Each move says why (fellowship-queue.ts), and the reminder emails count a miss only from "missed" (audit, 12 Dec
// 2026). A fellow the founder left out of reminders (skip_ids for good, skip_until to a day) still has their posts
// moved off past days, as "paused"; a post locked on the fellow's page while their own version waits for the team
// (rewrite_body) moves as "waiting". Today's post only moves in the night's run, before the 10 am fellow emails name it.
//
// The backlog is capped at two weeks of posting days (the founder, 12 Dec 2026; planFellow in fellowship-queue.ts):
// past that, a fellow's oldest missed personal posts are retired (status 'retired', review.retired = {at, why:
// "backlog"}, review.moved kept). The fellow's page only shows ready, posted and blocked posts, so they drop off it.
//
// Runs every 30 minutes, on one pod at a time (a Postgres advisory lock held for the run's transaction).
//
// Drafts move from the start: a draft past its day can't be approved (the calendar refuses a past date and
// "Approve all" skips it), so it sat in "To review" for good (the founder, 30 Nov). Since 9 Dec 2026 posts move
// too, as one queue with the drafts (fellowship-queue.ts): missed ones move up, Studojo posts first each week.
// A moved draft keeps the day it was first meant for in its own planned_due (12 Dec 2026), for approval to carry over.
import db from "./db.server";
import { sql } from "drizzle-orm";
import { ensureCreatorTables } from "./ugc-creators.server";
import { everMissed, pausedThrough, planFellow, type QueueItem, type QueueMove } from "./fellowship-queue";
import { AT } from "./fellowship-reminders";

const LOCK_KEY = 7402911;
const EVERY_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
/** On since 8 Dec 2026 (frontend #453 counts a moved post toward its first week); it starts at QUEUE_FROM. */
const MOVE_POSTS = true;

/** Today in India as "YYYY-MM-DD". */
export const istDay = (now: Date = new Date()) => new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
/** Minutes after midnight in India. */
const istMinutes = (now: Date) => { const d = new Date(now.getTime() + 5.5 * 3600_000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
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

/** The queue starts at midnight on 9 Dec 2026, so nothing moves under a fellow mid-day (the 10 am emails had gone). */
export const QUEUE_FROM = "2026-12-09T00:00:00+05:30";
const queueOn = (now: Date) => (MOVE_POSTS || process.env.FELLOWSHIP_ROLL_POSTS === "on") && now.getTime() >= Date.parse(QUEUE_FROM);

/**
 * Lines up every active fellow's queue (above). Before QUEUE_FROM only overdue drafts move, as before. Returns
 * what moved; does nothing (and returns zeros) when another pod is already doing it.
 */
export async function rollMissed(now: Date = new Date()): Promise<{ posts: number; drafts: number; retired: number }> {
  await ensureCreatorTables();
  const today = istDay(now);
  const queue = queueOn(now);
  // The night's run: from midnight until the fellow emails (10 am) a missed post may take today. After them, today's
  // post is the one the email named, so nothing moves onto or off today (audit, 12 Dec 2026).
  const midnight = istMinutes(now) < AT.fellowEmail;
  return db.transaction(async (tx) => {
    const got = rowsOf(await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${LOCK_KEY}) AS ok`))[0];
    if (!got?.ok) return { posts: 0, drafts: 0, retired: 0 };
    const rules = rowsOf(await tx.execute(sql`SELECT rules->'postingDays' AS days, rules->'keepBacklog' AS keep FROM ugc_programme WHERE id = 1`))[0];
    const postingDays = Array.isArray(rules?.days) ? (rules!.days as unknown[]).map(String) : DEFAULT_DAYS;
    // Fellows whose backlog the founder keeps whole (rules.keepBacklog, a list of fellow ids; 12 Dec 2026): their old
    // missed posts are never retired and stay at the front of their queue.
    const keepBacklog = new Set((Array.isArray(rules?.keep) ? (rules!.keep as unknown[]) : []).map(Number).filter(Number.isInteger));
    // Fellows the founder left out of reminders (fellowship_reminder_settings, kept by fellowship-reminders.server.ts).
    // Read through to_jsonb, so a database without that table or those columns yet reads as nobody left out.
    const settings = rowsOf(await tx.execute(sql`SELECT to_regclass('fellowship_reminder_settings') IS NOT NULL AS ok`))[0];
    const skip = settings?.ok
      ? rowsOf(await tx.execute(sql`SELECT to_jsonb(s) -> 'skip_ids' AS ids, to_jsonb(s) -> 'skip_until' AS until FROM fellowship_reminder_settings s WHERE id = 1`))[0]
      : undefined;

    const fellows = rowsOf(await tx.execute(sql`
      SELECT DISTINCT c.id FROM ugc_creators c
      WHERE c.status = 'active' AND (
        (${queue}::boolean AND (EXISTS (SELECT 1 FROM ugc_creator_posts p WHERE p.creator_id = c.id AND p.status = 'ready')
          OR EXISTS (SELECT 1 FROM ugc_creator_drafts d WHERE d.creator_id = c.id)))
        OR EXISTS (SELECT 1 FROM ugc_creator_drafts d WHERE d.creator_id = c.id AND d.due_date < ${today}::date)
      )
      ORDER BY c.id
    `)).map((r) => Number(r.id));

    let posts = 0;
    let drafts = 0;
    let retired = 0;
    for (const id of fellows) {
      // The same lock the calendar takes before changing a fellow's posts.
      const live = rowsOf(await tx.execute(sql`SELECT status FROM ugc_creators WHERE id = ${id} FOR UPDATE`))[0];
      if (live?.status !== "active") continue;
      let moves: QueueMove[];
      let retire: number[] = [];
      if (queue) {
        const taken = new Set(rowsOf(await tx.execute(sql`
          SELECT due_date FROM ugc_creator_posts WHERE creator_id = ${id} AND status = 'posted' AND due_date >= ${today}::date
        `)).map((r) => day(r.due_date)));
        const items: QueueItem[] = [
          ...rowsOf(await tx.execute(sql`
            SELECT id, kind, due_date, rewrite_body IS NOT NULL AS waiting, to_char(planned_due, 'YYYY-MM-DD') AS planned, review->'moved' AS moved
            FROM ugc_creator_posts WHERE creator_id = ${id} AND status = 'ready'
          `)).map((r) => ({
            id: Number(r.id), what: "post" as const, kind: String(r.kind ?? "personal"), due: day(r.due_date), waiting: r.waiting === true,
            planned: r.planned ? String(r.planned) : undefined, missedBefore: everMissed(r.moved),
          })),
          ...rowsOf(await tx.execute(sql`SELECT id, kind, due_date, to_char(planned_due, 'YYYY-MM-DD') AS planned FROM ugc_creator_drafts WHERE creator_id = ${id}`))
            .map((r) => ({ id: Number(r.id), what: "draft" as const, kind: String(r.kind ?? "personal"), due: day(r.due_date), planned: r.planned ? String(r.planned) : undefined })),
        ];
        ({ moves, retire } = planFellow(items, today, postingDays, taken, { midnight, pausedThrough: pausedThrough(id, skip?.ids, skip?.until), keepBacklog: keepBacklog.has(id) }));
      } else {
        // Before the queue: overdue drafts to the next free posting days, as before.
        const taken = new Set<string>([
          ...rowsOf(await tx.execute(sql`
            SELECT due_date FROM ugc_creator_posts WHERE creator_id = ${id} AND status <> 'blocked' AND due_date >= ${today}::date
          `)).map((r) => day(r.due_date)),
          ...rowsOf(await tx.execute(sql`SELECT due_date FROM ugc_creator_drafts WHERE creator_id = ${id} AND due_date >= ${today}::date`)).map((r) => day(r.due_date)),
        ]);
        const missed = rowsOf(await tx.execute(sql`SELECT id, due_date FROM ugc_creator_drafts WHERE creator_id = ${id} AND due_date < ${today}::date`))
          .sort((a, b) => day(a.due_date).localeCompare(day(b.due_date)) || Number(a.id) - Number(b.id));
        const to = nextFreeDays(today, postingDays, taken, missed.length);
        moves = missed.slice(0, to.length).map((m, i) => ({ id: Number(m.id), what: "draft" as const, from: day(m.due_date), to: to[i], why: "missed" as const }));
      }
      // Retired first: they leave the queue, and the moves close it up behind them.
      for (const postId of retire) {
        const r = await tx.execute(sql`
          UPDATE ugc_creator_posts SET status = 'retired', updated_at = NOW(),
              review = jsonb_set(COALESCE(review, '{}'::jsonb), '{retired}', ${JSON.stringify({ at: now.toISOString(), why: "backlog" })}::jsonb)
          WHERE id = ${postId} AND status = 'ready'
        `);
        retired += r.rowCount ?? 0;
      }
      for (const m of moves) {
        if (m.what === "post") {
          const move = { from: m.from, to: m.to, at: now.toISOString(), why: m.why };
          await tx.execute(sql`
            UPDATE ugc_creator_posts
            SET planned_due = COALESCE(planned_due, due_date), due_date = ${m.to}::date, updated_at = NOW(),
                review = jsonb_set(COALESCE(review, '{}'::jsonb), '{moved}', COALESCE(review->'moved', '[]'::jsonb) || ${JSON.stringify([move])}::jsonb)
            WHERE id = ${m.id} AND status = 'ready'
          `);
          posts++;
        } else {
          // The day it was first meant for stays in planned_due, as for posts.
          await tx.execute(sql`UPDATE ugc_creator_drafts SET planned_due = COALESCE(planned_due, due_date), due_date = ${m.to}::date, updated_at = NOW() WHERE id = ${m.id}`);
          drafts++;
        }
      }
    }
    return { posts, drafts, retired };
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
        if (r.posts || r.drafts || r.retired) console.info(`[fellowship-rollover] moved ${r.posts} post(s) and ${r.drafts} draft(s) up the calendar, retired ${r.retired} old missed post(s)`);
      })
      .catch((e) => console.error("[fellowship-rollover] failed:", e instanceof Error ? e.message : e));
  setTimeout(run, 60_000).unref();
  setInterval(run, EVERY_MS).unref();
}
