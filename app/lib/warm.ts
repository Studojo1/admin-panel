// WARM (17 Dec 2026, the owner: the admin dashboard is slow). Two small tools so a page never waits for the Stu dataset
// and the server keeps answering while it is built.
//
// - warmLoop: runs a job a few seconds after the server starts and then on a timer, one run at a time: the next run is
//   set only when the last one is over, and `kick` joins a run already going. A failed run is tried again sooner. The
//   timers are unref'd, so they never keep the process alive.
// - pacer: a long loop asks `due()` on every row and, when it has held the event loop for its budget, awaits `rest()`
//   (one turn of the event loop, so health probes and other pages are answered) before going on.
// No imports, so `node --test scripts/warm.test.mjs` reads it as is.

export interface WarmOptions {
  /** the job; resolves when it is done */
  run: () => Promise<unknown>;
  /** the first run, this many ms after start */
  firstMs: number;
  /** the next run, this many ms after the last one ended */
  everyMs: number;
  /** after a failed run, the next one this soon instead (default: everyMs) */
  retryMs?: number;
  /** told how long a run took and what it resolved with */
  onDone?: (ms: number, result: unknown) => void;
  onError?: (err: unknown) => void;
  /** timers and the clock, for tests */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  now?: () => number;
}

export interface WarmLoop {
  /** run now unless a run is going (then join it); resolves true when it worked. Does not move the timer. */
  kick(): Promise<boolean>;
  running(): boolean;
  stop(): void;
}

export function warmLoop(o: WarmOptions): WarmLoop {
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let stopped = false;
  let timer: unknown = null;
  let inFlight: Promise<boolean> | null = null;

  const once = (): Promise<boolean> => {
    if (inFlight) return inFlight;
    const t0 = now();
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(o.run());
    } catch (err) {
      p = Promise.reject(err);
    }
    const mine: Promise<boolean> = p
      .then(
        (v) => {
          o.onDone?.(now() - t0, v);
          return true;
        },
        (err) => {
          o.onError?.(err);
          return false;
        },
      )
      // A callback that throws must not stop the loop.
      .catch(() => false)
      .then((ok) => {
        if (inFlight === mine) inFlight = null;
        return ok;
      });
    inFlight = mine;
    return mine;
  };

  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimer(() => {
      timer = null;
      once().then((ok) => schedule(ok ? o.everyMs : o.retryMs ?? o.everyMs));
    }, ms);
    (timer as { unref?: () => void } | null)?.unref?.();
  };
  schedule(o.firstMs);

  return {
    kick: once,
    running: () => inFlight != null,
    stop() {
      stopped = true;
      if (timer != null) clearTimer(timer);
      timer = null;
    },
  };
}

export interface Pacer {
  /** true when the loop has held the event loop for its budget (the clock is read once every `every` calls) */
  due(): boolean;
  /** one turn of the event loop */
  rest(): Promise<void>;
  /** how many times it rested */
  rests(): number;
}

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => (typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0)));

export function pacer(budgetMs = 10, every = 256, now: () => number = () => performance.now(), wait: () => Promise<void> = nextTurn): Pacer {
  let last = now();
  let n = 0;
  let rests = 0;
  return {
    due() {
      if (++n < every) return false;
      n = 0;
      return now() - last >= budgetMs;
    },
    async rest() {
      rests++;
      await wait();
      last = now();
    },
    rests: () => rests,
  };
}

let turns: Promise<void> = Promise.resolve();
/**
 * Resolves on a turn of the event loop of its own, after every turn asked for before it: heavy steps that each await
 * this run one a turn, so requests that arrive meanwhile are answered between them instead of after all of them.
 */
export function ownTurn(): Promise<void> {
  turns = turns.then(nextTurn);
  return turns;
}
