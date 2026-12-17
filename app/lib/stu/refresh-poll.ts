// WARM (17 Dec 2026): Refresh no longer waits for the database. The server answers with the copy it holds and builds a
// newer one in the background, so the page asks a tiny status read every few seconds and reads again once when the
// newer copy is there. There are two servers, each with its own copy: an answer may come from the one that is not
// rebuilding, so the watch ends only after a few answers in a row with nothing newer and nothing being built, or
// after `maxMs`.
// No imports: node --test scripts/stu-refresh.test.mjs reads it as is.

export interface CopyStatus {
  /** when the server's copy was built, ISO; null with no copy yet */
  generatedAt: string | null;
  /** a newer copy is being built */
  building: boolean;
}

/** true when `next` was built after `have` (a copy with no time is never newer; any copy is newer than none) */
export function isNewer(have: string | null | undefined, next: string | null | undefined): boolean {
  const n = next ? Date.parse(next) : NaN;
  if (!Number.isFinite(n)) return false;
  const h = have ? Date.parse(have) : NaN;
  return !Number.isFinite(h) || n > h;
}

export const REFRESH_POLL_MS = 4_000;
export const REFRESH_MAX_MS = 3 * 60_000;
/** this many answers in a row with nothing newer and nothing being built end the watch */
export const REFRESH_IDLE_ANSWERS = 3;

export interface WatchOptions {
  /** the build time of the copy the page shows */
  have: string | null;
  read: () => Promise<CopyStatus>;
  /** a newer copy is ready: read the page again (called once, then the watch ends) */
  onNewer: () => void;
  /** the watch is over, whatever the reason */
  onEnd?: () => void;
  everyMs?: number;
  maxMs?: number;
  /** timers and the clock, for tests */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  now?: () => number;
}

/** Starts the watch; the function it returns cancels it (onEnd is not called then). */
export function watchForNewer(o: WatchOptions): () => void {
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const everyMs = o.everyMs ?? REFRESH_POLL_MS;
  const maxMs = o.maxMs ?? REFRESH_MAX_MS;
  const t0 = now();
  let cancelled = false;
  let timer: unknown = null;
  let idle = 0;

  const end = () => {
    if (cancelled) return;
    cancelled = true;
    o.onEnd?.();
  };
  const step = async () => {
    timer = null;
    if (cancelled) return;
    let s: CopyStatus | null = null;
    try {
      s = await o.read();
    } catch {
      s = null; // a failed read is one more answer with nothing new
    }
    if (cancelled) return;
    if (s && isNewer(o.have, s.generatedAt)) {
      o.onNewer();
      return end();
    }
    idle = s?.building ? 0 : idle + 1;
    if (idle >= REFRESH_IDLE_ANSWERS || now() - t0 >= maxMs) return end();
    timer = setTimer(step, everyMs);
  };
  timer = setTimer(step, everyMs);

  return () => {
    cancelled = true;
    if (timer != null) clearTimer(timer);
    timer = null;
  };
}
