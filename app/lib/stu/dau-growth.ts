// DAU-GROWTH (17 Dec 2026, the owner: "add a new metric which is average DAU growth and show that as a chart on my
// main admin, like below funnel and top sources ... how our DAU has increased per day, per 3 days, per week in
// cohorts"). The Overview's "Average DAU growth" card: the average DAU of each bucket (a day, 3 days or a week), its
// change from the bucket before, and the mean of those changes over the range.
//
// DAU here is the one definition the Active students card and /usage use (model.ts activity(): the student did
// something themselves that IST day, people in scope). This file only buckets the daily counts it is handed.
//
// Rules:
// - Whole days only. Activity is counted per IST day, so today is never in a bucket: a range that ends today is read
//   as the same number of days ending yesterday (7 days: the 7 full days to yesterday).
// - A range under MIN_DAYS says nothing about growth, so the card shows the WIDE_DAYS full days to the range's end.
// - Buckets are anchored on the last day and go back; only whole buckets inside the window are shown (30 days by
//   week: 4 buckets, 28 days). The first one is set against the bucket just before the window when that was counted.
// - Nothing before the count-from line is counted: a bucket that would reach before it does not exist.
// No imports, so `node --test scripts/dau-growth.test.mjs` reads it as is.

export type GrowthBucket = "day" | "three" | "week";
export const GROWTH_BUCKETS: { key: GrowthBucket; days: number; label: string; per: string }[] = [
  { key: "day", days: 1, label: "Day", per: "a day" },
  { key: "three", days: 3, label: "3 days", per: "per 3 days" },
  { key: "week", days: 7, label: "Week", per: "a week" },
];

/** A range shorter than this shows the WIDE_DAYS full days to its end instead. */
export const MIN_DAYS = 7;
export const WIDE_DAYS = 30;

export interface GrowthPoint {
  /** first and last IST day of the bucket, inclusive */
  from: string;
  to: string;
  /** average DAU over the bucket's days, one decimal */
  avg: number;
  /** % change from the bucket before, one decimal; null: no bucket before (counting starts here) or nobody was active in it */
  growth: number | null;
}

export interface GrowthSeries {
  bucket: GrowthBucket;
  /** days in a bucket */
  size: number;
  /** the window's whole buckets, oldest first */
  points: GrowthPoint[];
  /** the bucket just before the window (what the first point is set against), when it was counted */
  before: GrowthPoint | null;
  /** the mean of the points' growth, one decimal; null when no point has one */
  avgGrowth: number | null;
  /** how many bucket-to-bucket changes the mean is over */
  changes: number;
  /** the change from the first bucket shown (the one before the window when there is one) to the last, one decimal */
  net: number | null;
}

export interface DauGrowthBody {
  /** the window the buckets are cut from: whole IST days, inclusive */
  start: string;
  end: string;
  days: number;
  /** the range that was picked */
  asked: { start: string; end: string };
  /** the picked range was under MIN_DAYS, so the window is the WIDE_DAYS full days to its end */
  widened: boolean;
  /** the picked range ends today (not over), so the window ends yesterday */
  todayLeftOut: boolean;
  /** today's DAU so far, when today was left out */
  today: { day: string; dau: number } | null;
  countFromDay: string | null;
  series: Record<GrowthBucket, GrowthSeries>;
}

export interface DauGrowthInput {
  /** the picked range, IST days */
  start: string;
  end: string;
  /** the IST day now */
  today: string;
  /** the IST day counting starts; nothing before it was counted. Null: everything counts */
  countFromDay: string | null;
  /** DAU of an IST day (0 when nobody was active) */
  dau: (day: string) => number;
}

export const addDays = (day: string, n: number): string => {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
const round1 = (x: number): number => Math.round(x * 10) / 10;

/** % change from `prev` to `cur`, one decimal; null when there is nothing to set it against. */
export function growthPct(cur: number, prev: number | null): number | null {
  if (prev == null || !(prev > 0)) return null;
  return round1(((cur - prev) / prev) * 100);
}

/** The whole days the card reads for a picked range. */
export function growthWindow(start: string, end: string, today: string, countFromDay: string | null) {
  const yesterday = addDays(today, -1);
  const todayLeftOut = end >= today;
  const last = todayLeftOut ? yesterday : end;
  const asked = Math.max(1, daysBetween(start, end) + 1);
  const widened = asked < MIN_DAYS;
  const n = widened ? WIDE_DAYS : asked;
  let first = addDays(last, -(n - 1));
  if (countFromDay && first < countFromDay) first = countFromDay;
  return { start: first, end: last, days: first <= last ? daysBetween(first, last) + 1 : 0, widened, todayLeftOut };
}

/** One bucket size over the window [start, end] (whole days). */
export function growthSeries(bucket: GrowthBucket, start: string, end: string, countFromDay: string | null, dau: (day: string) => number): GrowthSeries {
  const size = GROWTH_BUCKETS.find((b) => b.key === bucket)!.days;
  const counted = (day: string) => countFromDay == null || day >= countFromDay;
  const avgOf = (from: string): number => {
    let sum = 0;
    for (let k = 0; k < size; k++) sum += dau(addDays(from, k));
    return sum / size;
  };
  // Whole buckets inside the window, anchored on its last day; raw averages are kept for the changes, rounded to show.
  const raw: { from: string; to: string; avg: number }[] = [];
  for (let to = end; ; to = addDays(to, -size)) {
    const from = addDays(to, -(size - 1));
    if (from < start || !counted(from)) break;
    raw.unshift({ from, to, avg: avgOf(from) });
  }
  const empty: GrowthSeries = { bucket, size, points: [], before: null, avgGrowth: null, changes: 0, net: null };
  if (!raw.length) return empty;
  const bTo = addDays(raw[0].from, -1);
  const bFrom = addDays(bTo, -(size - 1));
  const beforeRaw = counted(bFrom) ? { from: bFrom, to: bTo, avg: avgOf(bFrom) } : null;
  const points: GrowthPoint[] = raw.map((p, k) => {
    const prev = k === 0 ? beforeRaw : raw[k - 1];
    return { from: p.from, to: p.to, avg: round1(p.avg), growth: growthPct(p.avg, prev ? prev.avg : null) };
  });
  const gs = points.map((p) => p.growth).filter((g): g is number => g != null);
  const firstShown = beforeRaw ?? raw[0];
  return {
    bucket, size, points,
    before: beforeRaw ? { from: beforeRaw.from, to: beforeRaw.to, avg: round1(beforeRaw.avg), growth: null } : null,
    avgGrowth: gs.length ? round1(gs.reduce((a, b) => a + b, 0) / gs.length) : null,
    changes: gs.length,
    net: raw.length > 1 || beforeRaw ? growthPct(raw[raw.length - 1].avg, firstShown.avg) : null,
  };
}

/** Everything the card shows for a picked range. */
export function dauGrowthBody(x: DauGrowthInput): DauGrowthBody {
  const w = growthWindow(x.start, x.end, x.today, x.countFromDay);
  const series = Object.fromEntries(
    GROWTH_BUCKETS.map((b) => [b.key, w.days > 0 ? growthSeries(b.key, w.start, w.end, x.countFromDay, x.dau) : { bucket: b.key, size: b.days, points: [], before: null, avgGrowth: null, changes: 0, net: null }]),
  ) as Record<GrowthBucket, GrowthSeries>;
  return {
    start: w.start, end: w.end, days: w.days, asked: { start: x.start, end: x.end }, widened: w.widened, todayLeftOut: w.todayLeftOut,
    today: w.todayLeftOut ? { day: x.today, dau: x.dau(x.today) } : null,
    countFromDay: x.countFromDay, series,
  };
}

/** "+12.4%", "-3%", "0%", "+21,733%": a change as the card writes it. */
export const growthText = (g: number | null): string =>
  g == null ? "n/a" : `${g > 0 ? "+" : ""}${Math.abs(g) >= 1000 ? Math.round(g).toLocaleString("en-IN") : g}%`;
