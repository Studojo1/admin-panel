// DB-SOURCE (15 Dec 2026, the owner: "we should not be crowding our database like this ... kill it at source itself").
// The Stu dataset (data.server.ts) is about 25 whole-log queries over career_journey_events (726k rows, 389 MB). It was
// rebuilt about every minute (65,701 builds of its biggest query, 1 Nov to 15 Dec: 1.5 s each, 3.7 TB of temp files, 924k
// sequential scans in all), and each sort spilled because the database's work_mem is 16 MB.
//
// - A copy is served for 10 minutes (one bucket of the clock, so the two pods turn over together). A read after that
//   gets the old copy at once and starts one rebuild; one more than STU_MAX_STALE_MS old waits for the rebuild. A
//   rebuild therefore starts only when someone opens a page that needs the data and the copy is old: no timer.
// - The build's transaction sorts in 64 MB (SET LOCAL, that transaction only): the day's 25 queries run one after the
//   other, so one build holds at most a few 64 MB sorts at a time, on 2 pods.
// The numbers are the same: only when they are read changes. Refresh (fresh) still rebuilds at once.
// No imports: node --test reads it as is.
export const STU_FRESH_MS = 10 * 60_000;
export const STU_MAX_STALE_MS = 20 * 60_000;
export const STU_WORK_MEM = "64MB";
