// node --test scripts/fx.test.mjs
// FX-INR (3 Dec 2026, owner: "if we make a us payment convert it to inr on the dashboard"): every money total in
// rupees, other currencies at the day's ECB rate (Frankfurter, kept 12 hours, 3 s timeout, FX_USD_INR when unread);
// a single payment as paid with the rupees beside it. Invented fixtures only, never real student data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FX_DEFAULT_USD_INR, FX_URL, fallbackRates, fmtInrPaise, fmtPayment, fxCache, fxNote, inrPaiseSql, rateOf, ratesFromEcb, toInrPaise,
} from "../app/lib/fx.ts";
import { STEPS, dailyTable, fmtInr } from "../app/lib/stu/model.ts";
import { buildFlag } from "../app/lib/stu/flags.ts";
import { orderWords } from "../app/lib/stu/auditor.ts";

/** Frankfurter's answer, base USD (the shape of api.frankfurter.dev/v1/latest?from=USD). */
const ECB = { amount: 1.0, base: "USD", date: "2026-12-02", rates: { EUR: 0.92115, GBP: 0.7681, INR: 92.99, SGD: 1.2947 } };
const R = ratesFromEcb(ECB);

test("rates: Frankfurter's base-USD answer as rupees a unit; anything unusable is null", () => {
  assert.equal(R.source, "ecb");
  assert.equal(R.date, "2026-12-02");
  assert.equal(R.inr.INR, 1);
  assert.equal(R.inr.USD, 92.99);
  assert.ok(Math.abs(R.inr.EUR - 92.99 / 0.92115) < 1e-9, "a cross rate through the dollar");
  assert.equal(rateOf("usd", R), 92.99, "the code in any case");
  assert.equal(rateOf(null, R), 1, "no currency is rupees");
  assert.equal(rateOf("XYZ", R), null);
  assert.equal(ratesFromEcb({ base: "EUR", rates: { INR: 100 } }), null, "only a USD base");
  assert.equal(ratesFromEcb({ base: "USD", rates: { EUR: 0.9 } }), null, "no INR rate");
  assert.equal(ratesFromEcb({ base: "USD", rates: { INR: "junk" } }), null);
  assert.equal(ratesFromEcb(null), null);
  assert.match(FX_URL, /^https:\/\/api\.frankfurter\.dev\/v1\/latest\?from=USD$/);
});

test("fallback: FX_USD_INR when it is a positive number, else 93 (ECB 2 Dec 2026, 92.99, rounded)", () => {
  assert.equal(FX_DEFAULT_USD_INR, 93);
  assert.deepEqual(fallbackRates(undefined), { inr: { INR: 1, USD: 93 }, date: null, source: "default" });
  assert.deepEqual(fallbackRates(""), { inr: { INR: 1, USD: 93 }, date: null, source: "default" });
  assert.deepEqual(fallbackRates("-4"), { inr: { INR: 1, USD: 93 }, date: null, source: "default" });
  assert.deepEqual(fallbackRates("abc"), { inr: { INR: 1, USD: 93 }, date: null, source: "default" });
  assert.deepEqual(fallbackRates("90.5"), { inr: { INR: 1, USD: 90.5 }, date: null, source: "env" });
});

test("one payment: as paid with the rupees beside it; totals in rupees only", () => {
  assert.equal(toInrPaise(2899, "USD", R), 269578, "$28.99 at 92.99 is ₹2,695.78");
  assert.equal(toInrPaise(29900, "INR", R), 29900);
  assert.equal(toInrPaise(29900, null, R), 29900);
  assert.equal(toInrPaise(1000, "XYZ", R), 1000, "no rate: counted as is");
  assert.equal(fmtPayment(2899, "USD", R), "$28.99 (≈ ₹2,696)");
  assert.equal(fmtPayment(2899, "usd", fallbackRates()), "$28.99 (≈ ₹2,696)", "93 a dollar rounds the same");
  assert.equal(fmtPayment(29900, "INR", R), "₹299");
  assert.equal(fmtPayment(1000, "GBP", R), "£10.00 (≈ ₹1,211)");
  assert.equal(fmtPayment(1000, "AED", R), "AED 10.00", "no rate: as paid only");
  assert.equal(fmtInrPaise(299478), "₹2,995");
  assert.equal(fxNote(R), "$1 = ₹92.99 (ECB, 2 Dec 2026)");
  assert.equal(fxNote(fallbackRates()), "$1 = ₹93 (fallback)");
  for (const s of [fmtPayment(2899, "USD", R), fxNote(R), fxNote(fallbackRates())]) assert.doesNotMatch(s, /[–—]/);
});

test("SQL: each row's minor units as rupee paise, rounded, by its currency column; rupees and unknown codes as is", () => {
  const s = inrPaiseSql("amount_paise - coalesce(refunded_paise, 0)", "currency", R);
  assert.equal(s.startsWith("round((amount_paise - coalesce(refunded_paise, 0)) * CASE upper(coalesce(currency, 'INR')) "), true, s);
  assert.match(s, /WHEN 'USD' THEN 92\.99 /);
  assert.match(s, /WHEN 'EUR' THEN 100\.9499 /, "a cross rate, 6 decimals at most");
  assert.match(s, / ELSE 1 END\)$/);
  assert.doesNotMatch(s, /WHEN 'INR'/);
  assert.doesNotMatch(s, /;/);
  // A rate table holding something odd never reaches the SQL.
  const odd = { inr: { INR: 1, USD: 92.99, "X'); DROP": 5, EUR: Number.NaN, GBP: -1 }, date: null, source: "ecb" };
  assert.equal(inrPaiseSql("x", "c", odd), "round((x) * CASE upper(coalesce(c, 'INR')) WHEN 'USD' THEN 92.99 ELSE 1 END)");
  assert.equal(inrPaiseSql("x", "c", { inr: { INR: 1 }, date: null, source: "default" }), "(x)", "no other currency: as is");
});

test("every Stu money sum goes through the conversion; the legacy outreach sums too", () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
  const stu = read("../app/lib/stu/data.server.ts");
  assert.doesNotMatch(stu, /sum\((s\.)?amount_paise/, "data.server.ts: no raw paise sum");
  assert.equal((stu.match(/sum\(\$\{(orderInr|subInr)\(/g) || []).length, 4, "data.server.ts: pay and pay_test, orders and autopay");
  const cmp = read("../app/lib/compare/new.server.ts");
  assert.doesNotMatch(cmp, /sum\((s\.)?(amount_paise|refunded_paise)/, "compare refunds in rupees");
  const old = read("../app/lib/outreach-archive/outreach.server.ts");
  assert.doesNotMatch(old, /sum\(amount_cents\)/, "legacy outreach: no rupees and dollars added together");
  for (const f of ["../app/lib/fx.ts", "../app/lib/fx.server.ts"]) assert.doesNotMatch(read(f), /[–—]/, `${f}: no en or em dashes`);
});

test("a mixed day: ₹299 autopay plus a $28.99 pack shows as one rupee revenue total (not 328)", () => {
  const ms = (iso) => Date.parse(iso);
  const truthOn = Object.fromEntries(STEPS.map((s) => [s.key, s.key === "signed_up" || !!s.truth]));
  const user = (id) => ({
    id, email: `${id}@example.test`, name: id, internal: null, created: ms("2026-12-01T05:00:00Z"), joined: ms("2026-12-01T05:00:00Z"),
    existing: false, ch: "direct", touch: null, t: {}, j: {}, via: null, testPaid: null,
  });
  // Invented payments, as the loader's SQL turns them into rupee paise (the same rule as inrPaiseSql).
  const payments = [
    { user: 0, day: "2026-12-03", minor: 29900, currency: "INR" },
    { user: 1, day: "2026-12-03", minor: 2899, currency: "USD" },
  ];
  const act = payments.map((p) => ["pay", p.user, p.day, 1, toInrPaise(p.minor, p.currency, R)]);
  const d = {
    generatedAt: "", missing: [], journeyLive: true, sourceLive: true, journeyStart: ms("2026-11-25T00:00:00Z"), truthOn,
    users: [user("a"), user("b")], visitors: [], act, calls: [], fails: [], journeySteps: [], envs: [], testUsers: [],
    fx: { usdInr: R.inr.USD, date: R.date, source: R.source },
  };
  const F = { start: "2026-12-03", end: "2026-12-03", internal: false, channel: "all" };
  const rev = dailyTable(d, F, 1).rows.find((r) => r.def.key === "revenue");
  assert.equal(rev.total.v, 299478);
  assert.equal(fmtInr(rev.total.v), "₹2,995");
  assert.notEqual(fmtInr(29900 + 2899), fmtInr(rev.total.v), "the old sum was ₹328");
  assert.match(rev.def.source(), /ECB rate/);
});

test("the Auditor and its flags list a dollar order as paid with the rupees beside it", () => {
  const fmtPay = (m, c) => fmtPayment(m, c, R);
  const f = buildFlag("CHECKOUT_ABANDONED", { kind: "order", item: "pack:100", amount_paise: 2899, currency: "USD", later_paid: false }, { now: 0, fmtPay });
  assert.ok(f.evidence.includes("$28.99 (≈ ₹2,696)"), f.evidence.join("|"));
  const inr = buildFlag("PAID_NOT_GRANTED", { id: "9", item: "pack:100", amount_paise: 119900, currency: "INR", mins: 20 }, { now: 0, fmtPay });
  assert.ok(inr.evidence.includes("Rs 1,199"), "rupee orders as before");
  assert.equal(
    orderWords({ status: "failed", item: "pack:100", amount_paise: 2899, failed_reason: "card declined", amount_text: "$28.99 (≈ ₹2,696)" }),
    "Payment failed for 100 email pack ($28.99 (≈ ₹2,696)): card declined",
  );
});

// ------------------------------------------------------------------ the cache

function rig(answers, over = {}) {
  let t = 1_000_000;
  const calls = [];
  const errors = [];
  const fetch = (url, init) => {
    calls.push(url);
    const a = answers.shift();
    if (a === "hang") return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    if (a instanceof Error) return Promise.reject(a);
    return Promise.resolve({ ok: a.status == null, status: a.status ?? 200, json: async () => a.body });
  };
  const cache = fxCache({ fetch, now: () => t, env: () => over.env, timeoutMs: over.timeoutMs ?? 3000, onError: (e) => errors.push(e) });
  return { cache, calls, errors, add: (x) => (t += x) };
}

test("cache: one read for 12 hours, shared by callers at once", async () => {
  const r = rig([{ body: ECB }, { body: { ...ECB, date: "2026-12-03", rates: { INR: 93.5 } } }]);
  const [a, b] = await Promise.all([r.cache.get(), r.cache.get()]);
  assert.equal(r.calls.length, 1, "callers at once share the read");
  assert.equal(a.inr.USD, 92.99);
  assert.equal(b, a);
  r.add(12 * 3600_000 - 1);
  assert.equal((await r.cache.get()).inr.USD, 92.99, "still fresh");
  assert.equal(r.calls.length, 1);
  r.add(1);
  assert.equal((await r.cache.get()).inr.USD, 93.5, "read again after 12 hours");
  assert.equal(r.calls.length, 2);
});

test("cache: a read that takes over 3 s gives the fallback; a failure keeps the last good rate and retries after 10 minutes", async () => {
  const r = rig(["hang", { body: ECB }, new Error("network down"), { status: 503 }, { body: ECB }], { env: "90", timeoutMs: 20 });
  const first = await r.cache.get();
  assert.equal(first.source, "env", "timed out before any good read: FX_USD_INR");
  assert.equal(first.inr.USD, 90);
  assert.match(String(r.errors[0]?.message), /timed out/);
  assert.equal((await r.cache.get()).inr.USD, 90, "no new read inside 10 minutes");
  assert.equal(r.calls.length, 1);
  r.add(10 * 60_000);
  assert.equal((await r.cache.get()).inr.USD, 92.99, "the retry reads the rate");
  r.add(12 * 3600_000);
  const kept = await r.cache.get();
  assert.equal(kept.inr.USD, 92.99, "a failed read keeps the last good rate");
  assert.equal(kept.source, "ecb");
  r.add(10 * 60_000);
  assert.equal((await r.cache.get()).inr.USD, 92.99, "an error answer too");
  assert.equal(r.calls.length, 4);
  assert.equal(r.cache.peek().inr.USD, 92.99);
});

test("cache: nothing read and no FX_USD_INR: dollars at 93", async () => {
  const r = rig([new Error("offline")]);
  assert.deepEqual(r.cache.peek(), fallbackRates());
  const x = await r.cache.get();
  assert.equal(x.inr.USD, 93);
  assert.equal(x.source, "default");
  assert.equal(fmtPayment(2899, "USD", x), "$28.99 (≈ ₹2,696)");
});
