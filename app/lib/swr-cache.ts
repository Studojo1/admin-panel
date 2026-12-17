// ADMIN-AUDIT-STU (14 Nov 2026): serve what was built and rebuild it in the background (stale-while-revalidate), so a
// page never waits for a rebuild after the first load. The audit timed /api/stu/overview?section=kpis at 4.3 to 6.8 s,
// /api/visitors at 3.9 to 6.6 s and /api/stu at 5.7 to 8.8 s: the Overview re-reads every 60 s and the old one-minute
// cache was gone by then, so most reloads rebuilt it while the page waited.
//
// Per key: younger than `freshMs` (or, with `bucketMs`, built in the current clock bucket) is served as is; older but
// younger than `maxStaleMs` is served at once and one rebuild starts in the background; older than that, or never
// built, waits for a build. A failed background rebuild keeps the old copy. `force` (the pages' Refresh) waits for a
// new build, sharing one started in the last `joinMs`. At most `max` keys; the least recently used goes first.
//
// WARM (17 Dec 2026): with `forceInBackground` a forced read never waits while a copy exists: it gets the copy at once
// and one rebuild starts in the background (none if one is already running, so never two builds at once); it waits
// only when nothing was built yet, and then it joins a build already running. `warm` is the timer's read: nothing when
// the copy is fresh, otherwise it joins or starts the one rebuild and resolves when that is done. `peek` and `state`
// say what is held without touching it.
// No imports, so `node --test scripts/swr-cache.test.mjs` reads it as is.

export interface SwrOptions {
  /** served without a rebuild while younger than this, ms */
  freshMs: number;
  /** served stale (with a background rebuild) while younger than this, ms; older waits for a rebuild */
  maxStaleMs: number;
  /** the most keys kept; the least recently used is dropped first */
  max: number;
  /** fresh while built in the same clock bucket of this many ms (so two servers turn over together), instead of by age */
  bucketMs?: number;
  /** a forced read shares a build started within this many ms (default 5000) */
  joinMs?: number;
  /** a forced read gets the copy in hand at once and the rebuild runs in the background; it waits only with no copy */
  forceInBackground?: boolean;
  /** the clock, for tests */
  now?: () => number;
  /** told about a failed background rebuild (the old copy stays) */
  onError?: (key: string, err: unknown) => void;
}

interface Entry<T> {
  /** when the kept value was built (its build started), epoch ms */
  at: number;
  value?: T;
  has: boolean;
  /** a build in flight and when it started */
  building?: Promise<T>;
  buildStarted?: number;
}

export interface SwrState {
  /** a copy is held */
  has: boolean;
  /** when the held copy's build started, epoch ms; null with no copy */
  at: number | null;
  /** a build is running now */
  building: boolean;
}

export interface SwrCache<T> {
  get(key: string, build: () => Promise<T>, force?: boolean): Promise<T>;
  /**
   * Keeps the copy warm: resolves false at once when it is fresh; otherwise joins the rebuild already running or
   * starts one, and resolves true when it is done (rejects when it failed; the old copy stays).
   */
  warm(key: string, build: () => Promise<T>): Promise<boolean>;
  /** the copy held now, without starting anything or counting as a use */
  peek(key: string): T | undefined;
  state(key: string): SwrState;
  /** keys held now, oldest use first */
  keys(): string[];
  clear(): void;
}

export function swrCache<T>(o: SwrOptions): SwrCache<T> {
  const now = o.now ?? Date.now;
  const joinMs = o.joinMs ?? 5000;
  const map = new Map<string, Entry<T>>();

  const touch = (key: string, e: Entry<T>) => {
    map.delete(key);
    map.set(key, e);
    while (map.size > o.max) {
      const oldest = map.keys().next().value as string;
      map.delete(oldest);
    }
  };
  const isFresh = (e: Entry<T>, t: number) =>
    o.bucketMs ? Math.floor(e.at / o.bucketMs) === Math.floor(t / o.bucketMs) && t - e.at < o.bucketMs : t - e.at < o.freshMs;

  const start = (key: string, e: Entry<T>, build: () => Promise<T>): Promise<T> => {
    const startedAt = now();
    let p: Promise<T>;
    try {
      p = Promise.resolve(build());
    } catch (err) {
      p = Promise.reject(err);
    }
    e.building = p;
    e.buildStarted = startedAt;
    p.then(
      (v) => {
        if (e.building === p) e.building = undefined;
        // A slower, older build never replaces a newer value.
        if (!e.has || startedAt >= e.at) {
          e.value = v;
          e.has = true;
          e.at = startedAt;
        }
      },
      () => {
        if (e.building === p) e.building = undefined;
      },
    );
    return p;
  };

  return {
    get(key, build, force = false) {
      const t = now();
      let e = map.get(key);
      if (!e) e = { at: 0, has: false };
      touch(key, e);
      if (force) {
        if (o.forceInBackground) {
          if (!e.has) return e.building ?? start(key, e, build);
          if (!e.building) start(key, e, build).catch((err) => o.onError?.(key, err));
          return Promise.resolve(e.value as T);
        }
        if (e.building && e.buildStarted != null && t - e.buildStarted < joinMs) return e.building;
        return start(key, e, build);
      }
      if (!e.has) return e.building ?? start(key, e, build);
      if (isFresh(e, t)) return Promise.resolve(e.value as T);
      if (t - e.at < o.maxStaleMs) {
        if (!e.building) {
          start(key, e, build).catch((err) => o.onError?.(key, err));
        }
        return Promise.resolve(e.value as T);
      }
      return e.building ?? start(key, e, build);
    },
    warm(key, build) {
      const t = now();
      let e = map.get(key);
      if (!e) e = { at: 0, has: false };
      touch(key, e);
      if (e.has && isFresh(e, t)) return Promise.resolve(false);
      return (e.building ?? start(key, e, build)).then(() => true);
    },
    peek: (key) => {
      const e = map.get(key);
      return e?.has ? e.value : undefined;
    },
    state: (key) => {
      const e = map.get(key);
      return { has: !!e?.has, at: e?.has ? e.at : null, building: !!e?.building };
    },
    keys: () => [...map.keys()],
    clear: () => map.clear(),
  };
}
