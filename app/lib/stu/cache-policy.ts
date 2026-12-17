// DB-SOURCE (15 Dec 2026, the owner: "we should not be crowding our database like this ... kill it at source itself").
// The Stu dataset (data.server.ts) is about 25 whole-log queries over career_journey_events (726k rows, 389 MB). It was
// rebuilt about every minute (65,701 builds of its biggest query, 1 Nov to 15 Dec: 1.5 s each, 3.7 TB of temp files, 924k
// sequential scans in all), and each sort spilled because the database's work_mem is 16 MB.
//
// - A copy is served for 10 minutes (one bucket of the clock, so the two pods turn over together). A read after that
//   gets the old copy at once and starts one rebuild; one more than STU_MAX_STALE_MS old waits for the rebuild.
//   (Until 17 Dec 2026 a rebuild started only when someone opened a page and the copy was old; see WARM below.)
// - The build's transaction sorts in 64 MB (SET LOCAL, that transaction only): the day's 25 queries run one after the
//   other, so one build holds at most a few 64 MB sorts at a time, on 2 pods.
// The numbers are the same: only when they are read changes. Refresh (fresh) still rebuilds at once.
//
// WARM (17 Dec 2026, the owner: the admin dashboard is slow; the pods were killed while a page waited for a build).
// - The server now keeps the copy warm itself: a first build STU_WARM_FIRST_MS after it starts, then a look every
//   STU_WARM_EVERY_MS that rebuilds only when the copy has left its 10 minute bucket. So a pod builds at most once
//   every 10 minutes (144 a day, against about 1,440 a day before DB-SOURCE), one build at a time, and no page waits
//   for a build once the first one is done. A failed build is tried again after STU_WARM_RETRY_MS.
// - Refresh no longer waits: it gets the copy in hand and starts the one rebuild in the background; the page shows
//   when its copy was built and reads again when a newer one is ready.
// STU_WARM=0 turns the timer off (a local run with no database).
// No imports: node --test reads it as is.
export const STU_FRESH_MS = 10 * 60_000;
export const STU_MAX_STALE_MS = 20 * 60_000;
export const STU_WORK_MEM = "64MB";
export const STU_WARM_FIRST_MS = 5_000;
export const STU_WARM_EVERY_MS = 5 * 60_000;
export const STU_WARM_RETRY_MS = 2 * 60_000;
