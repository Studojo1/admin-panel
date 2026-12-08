// FELLOWSHIP QUEUE: where each of a fellow's waiting posts and drafts goes. Pure (no database), so it can be
// tested; fellowship-rollover.server.ts runs it every 30 minutes.
const DAY_MS = 86_400_000;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayName = (day: string) => DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()];

// ---------------------------------------------------------------- the queue (the founder, 8 Dec 2026)
// "If they miss any post in the week, let it be Studojo or normal posts, just move their posts to another day ...
// the post does not lose value when it misses its posting schedule ... move the posts up the order." And: "during
// the start of the week we give them Studojo related posts and they are supposed to post those first."
//
// A fellow's waiting posts and drafts are one queue, one per posting day:
// 1. Missed ones move up: each goes to the first free posting day from today, never earlier than its own day, and
//    the ones after it move back only as far as they must, so the order holds and nothing is lost. Missed Studojo
//    posts go before missed personal ones. Nothing new has to be written for the days they fill.
// 2. Studojo first: within each Monday-to-Sunday week, its Studojo posts take that week's first free days.
// Posted posts keep their day (a day with one is taken). Posts on hold (blocked) keep theirs and take none.

export interface QueueItem { id: number; what: "post" | "draft"; kind: string; due: string }
export interface QueueMove { id: number; what: "post" | "draft"; from: string; to: string; why: "missed" | "studojo first" | "pushed" }

/** Monday of a day's week. */
const mondayOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Where each queued item goes; only what changes. Pure, so it can be tested. */
export function planQueue(items: QueueItem[], today: string, postingDays: string[], taken: Set<string>): QueueMove[] {
  const days = postingDays.filter((d) => DAY_NAMES.includes(d));
  const allowed = new Set(days.length ? days : DEFAULT_DAYS);
  const free = (d: string) => allowed.has(dayName(d)) && !taken.has(d);
  const stu = (i: QueueItem) => (i.kind === "studojo" ? 0 : 1);
  const late = (i: QueueItem) => (i.due < today ? 0 : 1);
  const order = items.slice().sort((a, b) =>
    late(a) - late(b) || (late(a) === 0 ? stu(a) - stu(b) : 0) || a.due.localeCompare(b.due) || (a.what === b.what ? 0 : a.what === "post" ? -1 : 1) || a.id - b.id);
  const placed: { item: QueueItem; day: string }[] = [];
  let cursor = today;
  for (const item of order) {
    let d = item.due > cursor ? item.due : cursor;
    for (let n = 0; !free(d) && n < 400; n++) d = addDays(d, 1);
    placed.push({ item, day: d });
    cursor = addDays(d, 1);
  }
  // Studojo first within each week: the week's days stay the same, its Studojo items take the first of them.
  const weeks = new Map<string, { item: QueueItem; day: string }[]>();
  for (const p of placed) {
    const w = mondayOf(p.day);
    if (!weeks.has(w)) weeks.set(w, []);
    weeks.get(w)!.push(p);
  }
  const moves: QueueMove[] = [];
  for (const group of weeks.values()) {
    const slots = group.map((p) => p.day).sort();
    const ranked = [...group.filter((p) => p.item.kind === "studojo"), ...group.filter((p) => p.item.kind !== "studojo")];
    ranked.forEach((p, i) => {
      const to = slots[i];
      if (to === p.item.due) return;
      const why = p.item.due < today ? "missed" : p.item.kind === "studojo" && to < p.item.due ? "studojo first" : "pushed";
      moves.push({ id: p.item.id, what: p.item.what, from: p.item.due, to, why });
    });
  }
  return moves;
}

