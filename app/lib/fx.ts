// FX-INR (3 Dec 2026, owner: "if we make a us payment convert it to inr on the dashboard"). Every money total on the
// dashboard is in rupees. A payment in another currency (Stu's international packs are in USD) counts at the day's
// ECB reference rate, read from Frankfurter (free, no key) and kept 12 hours. A read that fails or takes over 3 s keeps
// the last good rates; with none yet, dollars count at FX_USD_INR (default 93: the ECB rate of 2 Dec 2026, 92.99,
// rounded). A currency with no rate at all counts as is (only INR and USD were in use on 3 Dec 2026).
// A single payment shows as paid with the rupees beside it, "$28.99 (≈ ₹2,696)"; totals show ₹ only.
// Pure, so the browser and the tests can use it; fx.server.ts holds the one cache the server reads through.

export interface FxRates {
  /** rupees for one unit of each currency; INR is 1 */
  inr: Record<string, number>;
  /** the ECB day the rates are from (YYYY-MM-DD); null for the fallback */
  date: string | null;
  source: "ecb" | "env" | "default";
}

/** Frankfurter, base USD (api.frankfurter.app/latest?from=USD answers with a 301 to here). */
export const FX_URL = "https://api.frankfurter.dev/v1/latest?from=USD";
/** Rupees a dollar when the rate cannot be read and FX_USD_INR is not set: ECB 2 Dec 2026, 92.99, rounded. */
export const FX_DEFAULT_USD_INR = 93;
export const FX_TTL_MS = 12 * 60 * 60_000;
export const FX_RETRY_MS = 10 * 60_000;
export const FX_TIMEOUT_MS = 3_000;

const code = (c: unknown): string => String(c ?? "").trim().toUpperCase() || "INR";

/** The rates when nothing could be read: dollars at FX_USD_INR when it is a positive number, else the default. */
export function fallbackRates(envValue?: string | null): FxRates {
  const v = Number(envValue);
  const ok = envValue != null && String(envValue).trim() !== "" && Number.isFinite(v) && v > 0;
  return { inr: { INR: 1, USD: ok ? v : FX_DEFAULT_USD_INR }, date: null, source: ok ? "env" : "default" };
}

/** Frankfurter's answer for base USD ({ base, date, rates: { INR, EUR, ... } }) as rupees a unit; null when unusable. */
export function ratesFromEcb(body: any): FxRates | null {
  const rates = body?.rates;
  const usdInr = Number(rates?.INR);
  if (code(body?.base) !== "USD" || !rates || typeof rates !== "object" || !(usdInr > 0) || !Number.isFinite(usdInr)) return null;
  const inr: Record<string, number> = { INR: 1, USD: usdInr };
  for (const [c, v] of Object.entries(rates)) {
    const x = Number(v);
    if (/^[A-Z]{3}$/.test(c) && c !== "INR" && c !== "USD" && x > 0 && Number.isFinite(x)) inr[c] = usdInr / x;
  }
  const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(body.date) ? body.date.slice(0, 10) : null;
  return { inr, date, source: "ecb" };
}

/** Rupees for one unit of `currency` (missing means INR); null when no rate is known. */
export function rateOf(currency: string | null | undefined, r: FxRates): number | null {
  const c = code(currency);
  if (c === "INR") return 1;
  const v = r.inr[c];
  return v > 0 ? v : null;
}

/** An amount in minor units (paise, cents) of `currency` as rupee paise, rounded. A currency with no rate counts as is. */
export function toInrPaise(minor: number, currency: string | null | undefined, r: FxRates): number {
  const v = Number(minor) || 0;
  return Math.round(v * (rateOf(currency, r) ?? 1));
}

/**
 * A SQL expression: `minor` (minor units of the row's `currency` column) as rupee paise, rounded per row. The rates
 * are numbers this module built, never input; the currency codes are three capital letters.
 */
export function inrPaiseSql(minor: string, currency: string, r: FxRates): string {
  const whens = Object.entries(r.inr)
    .filter(([c, v]) => c !== "INR" && /^[A-Z]{3}$/.test(c) && v > 0 && Number.isFinite(v))
    .map(([c, v]) => `WHEN '${c}' THEN ${+v.toFixed(6)}`);
  if (!whens.length) return `(${minor})`;
  return `round((${minor}) * CASE upper(coalesce(${currency}, 'INR')) ${whens.join(" ")} ELSE 1 END)`;
}

const SYMBOL: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };

/** A rupee total: "₹2,995". */
export const fmtInrPaise = (paise: number): string => `₹${Math.round((Number(paise) || 0) / 100).toLocaleString("en-IN")}`;

/** One payment as it was paid: "₹299", "$28.99 (≈ ₹2,696)", "AED 10.00 (≈ ₹253)"; with no rate, "AED 10.00". */
export function fmtPayment(minor: number, currency: string | null | undefined, r: FxRates): string {
  const c = code(currency);
  const v = Number(minor) || 0;
  if (c === "INR") return fmtInrPaise(v);
  const paid = `${SYMBOL[c] ?? `${c} `}${(v / 100).toFixed(2)}`;
  const rate = rateOf(c, r);
  return rate == null ? paid : `${paid} (≈ ${fmtInrPaise(v * rate)})`;
}

/** The dollar rate in words, for a note: "$1 = ₹92.99 (ECB, 2 Dec 2026)" or "$1 = ₹93 (fallback)". */
export function fxNote(r: FxRates): string {
  const usd = +(r.inr.USD ?? 0).toFixed(2);
  if (r.source !== "ecb" || !r.date) return `$1 = ₹${usd} (fallback)`;
  const d = new Date(`${r.date}T00:00:00Z`);
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `$1 = ₹${usd} (ECB, ${day})`;
}

export interface FxCacheOptions {
  fetch?: (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
  now?: () => number;
  /** FX_USD_INR, read at each fallback */
  env?: () => string | undefined;
  url?: string;
  ttlMs?: number;
  retryMs?: number;
  timeoutMs?: number;
  onError?: (err: unknown) => void;
}

/**
 * The rates, read at most once each 12 hours: one read at a time (callers share it), 3 s at most. A failed read keeps
 * the last good rates (else the fallback) and is tried again after 10 minutes, so an outage costs one wait per retry.
 */
export function fxCache(opts: FxCacheOptions = {}) {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? FX_TTL_MS;
  const retry = opts.retryMs ?? FX_RETRY_MS;
  const timeout = opts.timeoutMs ?? FX_TIMEOUT_MS;
  const env = opts.env ?? (() => undefined);
  let good: FxRates | null = null;
  let until = 0;
  let inflight: Promise<FxRates> | null = null;

  const current = (): FxRates => good ?? fallbackRates(env());

  async function read(): Promise<FxRates> {
    const doFetch = opts.fetch ?? (globalThis.fetch as unknown as NonNullable<FxCacheOptions["fetch"]>);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error(`FX read timed out after ${timeout} ms`)), timeout);
    try {
      const res = await Promise.race([
        doFetch(opts.url ?? FX_URL, { signal: ctl.signal, headers: { accept: "application/json" } }),
        new Promise<never>((_, reject) => ctl.signal.addEventListener("abort", () => reject(ctl.signal.reason), { once: true })),
      ]);
      if (!res.ok) throw new Error(`FX read answered ${res.status}`);
      const rates = ratesFromEcb(await res.json());
      if (!rates) throw new Error("FX read: no INR rate in the answer");
      good = rates;
      until = now() + ttl;
      return rates;
    } catch (err) {
      opts.onError?.(err);
      until = now() + retry;
      return current();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    /** the rates to count with now */
    get(): Promise<FxRates> {
      if (now() < until) return Promise.resolve(current());
      inflight ??= read().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    /** the last rates without reading (the fallback before the first read) */
    peek: current,
  };
}
