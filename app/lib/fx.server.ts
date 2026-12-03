// FX-INR (3 Dec 2026): the one cache of rupee rates the server counts with (app/lib/fx.ts has the rules).
import { type FxRates, fxCache } from "./fx";

const cache = fxCache({
  env: () => process.env.FX_USD_INR,
  onError: (err) => console.error("[fx] rate read failed, using the last rate or FX_USD_INR:", err instanceof Error ? err.message : err),
});

/** Rupees a unit of each currency: the day's ECB rates, kept 12 hours; the last good rates or FX_USD_INR when unread. */
export const inrRates = (): Promise<FxRates> => cache.get();
