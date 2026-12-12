// FELLOWSHIP QUEUE: where each of a fellow's waiting posts and drafts goes. Pure (no database), so it can be
// tested; fellowship-rollover.server.ts runs it every 30 minutes.
const DAY_MS = 86_400_000;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayName = (day: string) => DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()];
const apart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

// ---------------------------------------------------------------- the queue (the founder, 8 Dec 2026)
// "If they miss any post in the week, let it be Studojo or normal posts, just move their posts to another day ...
// the post does not lose value when it misses its posting schedule ... move the posts up the order." And: "during
// the start of the week we give them Studojo related posts and they are supposed to post those first."
//
// A fellow's waiting posts and drafts are one queue, one per posting day. Posts are placed first; drafts (not
// approved yet) only take the days left free, so a draft never moves a ready post (audit, 12 Dec 2026).
// 1. Missed ones move up: each goes to the first free posting day from today, never earlier than its own day, and
//    the ones after it move back only as far as they must, so the order holds and nothing is lost. Missed Studojo
//    posts go before missed personal ones. Nothing new has to be written for the days they fill.
// 2. One dated on a day that isn't a posting day (a weekend) takes the nearest free posting day of its week, before
//    or after, and nothing else moves; if its week is full, it goes after the last item. Before 12 Dec 2026 it went
//    to Monday and pushed every later post back a day, week after week.
// 3. Studojo first: within each week (Wednesday to Tuesday, the programme's week), its Studojo posts take that
//    week's first free days. A week already in that order, with nothing missed, doesn't change.
// Today is left alone, except by the night's run (midnight until the 10 am fellow emails), which may put a missed
// post on today and move today's on. After the emails, today's post is the one they named, so nothing moves onto or
// off today and missed posts go from tomorrow (audit, 12 Dec 2026: a 3 pm run changed the day's post).
// Posted posts keep their day (a day with one is taken). Posts on hold (blocked) keep theirs and take none.
//
// Why a post moved goes into its review.moved, and the reminder emails count a miss only from "missed": a post whose
// fellow's own version waits for the team is "waiting", and one whose day passed while the founder had the fellow
// left out of reminders (skip_ids, skip_until) is "paused" (audit, 12 Dec 2026: a skipped fellow had 8 false misses).

export interface QueueItem {
  id: number; what: "post" | "draft"; kind: string; due: string;
  /** The fellow's own version of this post waits for the team (rewrite_body): it's locked on their page till then. */
  waiting?: boolean;
}
export type MoveWhy = "missed" | "paused" | "waiting" | "off day" | "studojo first" | "pushed";
export interface QueueMove { id: number; what: "post" | "draft"; from: string; to: string; why: MoveWhy }
export interface QueueOptions {
  /** The night's run (after midnight, before the 10 am fellow emails): a missed post may take today. */
  midnight?: boolean;
  /** The fellow is left out of reminders up to and including this day (FOREVER for skip_ids); null when not. */
  pausedThrough?: string | null;
}

/** Wednesday of a day's week: the programme's weeks run Wednesday to Tuesday (as weekOf in ugc-creators.server.ts). */
export const weekOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 4) % 7));
/** pausedThrough for a fellow left out for good. */
export const FOREVER = "9999-12-31";

/**
 * The last day a fellow is left out of reminders (fellowship_reminder_settings): FOREVER when their id is in
 * skip_ids, the skip_until day ({"<id>": "YYYY-MM-DD"}, inclusive) when there is one, else null.
 */
export function pausedThrough(id: number, skipIds: unknown, skipUntil: unknown): string | null {
  if (Array.isArray(skipIds) && skipIds.some((x) => Number(x) === id)) return FOREVER;
  const until = skipUntil && typeof skipUntil === "object" ? (skipUntil as Record<string, unknown>)[String(id)] : null;
  return typeof until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(until) ? until : null;
}

/** Where each queued item goes; only what changes. Pure, so it can be tested. */
export function planQueue(items: QueueItem[], today: string, postingDays: string[], taken: Set<string>, opts: QueueOptions = {}): QueueMove[] {
  const days = postingDays.filter((d) => DAY_NAMES.includes(d));
  const allowed = new Set(days.length ? days : DEFAULT_DAYS);
  const postingDay = (d: string) => allowed.has(dayName(d));
  // The first day anything may move onto. Before it (today, after the night's run) nothing moves.
  const start = opts.midnight ? today : addDays(today, 1);
  const late = (i: QueueItem) => i.due < today;
  // A draft waits for the team's review and a locked post for the team's decision: neither day passing is the
  // fellow's miss. Nor is one that passed while they were left out.
  const lateWhy = (i: QueueItem): MoveWhy =>
    i.what === "draft" || i.waiting ? "waiting" : opts.pausedThrough && i.due <= opts.pausedThrough ? "paused" : "missed";
  const stu = (i: QueueItem) => (i.kind === "studojo" ? 0 : 1);
  // Days with a post on them: the posted ones, then each post as it's placed. Drafts take only what's left.
  const used = new Set(taken);
  // "After the last item": after every day the queue or the calendar already has on it.
  let last = [today, ...items.map((i) => i.due), ...taken].sort().pop()!;

  const place = (list: QueueItem[], avoid: Set<string>) => {
    const out: { item: QueueItem; day: string }[] = [];
    const take = (item: QueueItem, day: string) => {
      out.push({ item, day });
      used.add(day);
      if (day > last) last = day;
    };
    const free = (d: string) => postingDay(d) && !used.has(d);
    // Today's, after the night's run, stay as they are.
    for (const i of list) if (!late(i) && i.due < start) take(i, i.due);
    // 1. Missed ones first (Studojo first), then the rest in order, each on its own day or the next free one after.
    const missed = list.filter(late).sort((a, b) => stu(a) - stu(b) || a.due.localeCompare(b.due) || a.id - b.id);
    const onDays = list.filter((i) => i.due >= start && postingDay(i.due)).sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id);
    let cursor = start;
    for (const item of [...missed, ...onDays]) {
      let d = item.due > cursor ? item.due : cursor;
      for (let n = 0; !free(d) && n < 400; n++) d = addDays(d, 1);
      take(item, d);
      cursor = addDays(d, 1);
    }
    // 2. Dated on a day that isn't a posting day: the nearest free day of its week (the later one on a tie) that
    //    nothing else in the queue is on, so nothing moves; with none, the first free day after the last item.
    const offDays = list.filter((i) => i.due >= start && !postingDay(i.due)).sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id);
    for (const item of offDays) {
      const week = weekOf(item.due);
      let best: string | null = null;
      for (let d = week > start ? week : start; d <= addDays(week, 6); d = addDays(d, 1)) {
        if (free(d) && !avoid.has(d) && (best == null || apart(d, item.due) <= apart(best, item.due))) best = d;
      }
      if (best == null) {
        best = addDays(last, 1);
        for (let n = 0; !free(best) && n < 400; n++) best = addDays(best, 1);
      }
      take(item, best);
    }
    // 3. Studojo first within each Wednesday-to-Tuesday week: the week's days stay the same, its Studojo ones take
    //    the first of them. Today isn't touched, except a missed one the night's run just put there (so the week's
    //    Studojo post that was due today keeps today, and the missed one goes after it).
    const weeks = new Map<string, { item: QueueItem; day: string }[]>();
    for (const p of out) {
      if (p.day < today || (p.day === today && !late(p.item))) continue;
      const w = weekOf(p.day);
      if (!weeks.has(w)) weeks.set(w, []);
      weeks.get(w)!.push(p);
    }
    for (const group of weeks.values()) {
      group.sort((a, b) => a.day.localeCompare(b.day));
      const slots = group.map((p) => p.day);
      [...group.filter((p) => stu(p.item) === 0), ...group.filter((p) => stu(p.item) === 1)].forEach((p, i) => { p.day = slots[i]; });
    }
    return out;
  };

  const posts = items.filter((i) => i.what === "post"), drafts = items.filter((i) => i.what === "draft");
  // Posts first, keeping clear of the drafts' days where they can (an off-day post doesn't take a draft's day).
  const placed = [...place(posts, new Set(drafts.map((d) => d.due))), ...place(drafts, new Set())];
  const moves: QueueMove[] = [];
  for (const { item, day } of placed) {
    if (day === item.due) continue;
    const why: MoveWhy = late(item) ? lateWhy(item) : !postingDay(item.due) ? "off day" : item.kind === "studojo" && day < item.due ? "studojo first" : "pushed";
    moves.push({ id: item.id, what: item.what, from: item.due, to: day, why });
  }
  return moves;
}
