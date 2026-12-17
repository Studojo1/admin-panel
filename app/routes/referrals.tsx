// Referrals (the owner, 17 Dec 2026: "have a portal called referrals, where I can see how referrals are performing
// ... How many people have clicked and created their own referral link? How many of the referral links have actually
// signed up? How many of them have got the credits?"). The invite a friend program in an IST range: who saw an invite,
// who shared their link, friends who opened one, signed up, finished the call and were rewarded, what was given, day
// by day and inviter by inviter. Its own range control; read only (/api/referrals, app/lib/referrals). Approving and
// rejecting stay on the student app's staff page, linked from here.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { AdminHeader, StatCard } from "~/components";
import { KIT_CSS, dayLabel, istTime } from "~/components/stu/overview-kit";
import { CARD } from "~/components/stu/ui";
import { useAdminGuard } from "~/lib/auth-guard";
import { addDays, fmtN, todayIst } from "~/lib/stu/model";
import { fetchReferrals } from "~/lib/referrals/client";
import { type FriendRow, type InviterRow, type ReferralsEnvelope, REFERRALS_LIVE_DAY, giftText } from "~/lib/referrals/model";

export function meta() {
  return [{ title: "Referrals · Stu · Studojo Admin" }];
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** "All time" starts here: nothing about referrals is older (the switch went on 12 Dec 2026). */
const ALL_START = "2026-12-01";
type RangeKey = "today" | "yesterday" | "7d" | "30d" | "all" | "custom";
const RANGES: { key: RangeKey; label: string }[] = [
  { key: "today", label: "Today" }, { key: "yesterday", label: "Yesterday" }, { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" }, { key: "all", label: "All time" }, { key: "custom", label: "Custom" },
];

const IST_MS = 330 * 60_000;
/** "16 Dec 19:20", IST */
const istText = (ms: number | null): string => {
  if (ms == null) return "";
  const iso = new Date(ms + IST_MS).toISOString();
  return `${dayLabel(iso.slice(0, 10))} ${iso.slice(11, 16)}`;
};
const plural = (n: number, one: string, many = `${one}s`) => `${fmtN(n)} ${n === 1 ? one : many}`;

function Panel({ id, title, sub, right, children }: { id?: string; title: string; sub?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className={`${CARD} scroll-mt-28 overflow-hidden`}>
      <div className="flex flex-wrap items-start justify-between gap-2 border-b-2 border-neutral-900 bg-neutral-50 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="font-['Clash_Display'] text-lg font-semibold leading-tight text-neutral-950">{title}</h2>
          {sub && <p className="mt-0.5 text-xs text-neutral-500">{sub}</p>}
        </div>
        {right}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export default function Referrals() {
  const { isAuthorized, isPending } = useAdminGuard();
  const [params, setParams] = useSearchParams();
  const today = todayIst();

  const given = params.get("range");
  const range = (RANGES.some((r) => r.key === given) ? given : DAY_RE.test(params.get("start") || "") ? "custom" : "all") as RangeKey;
  const { start, end } = useMemo(() => {
    if (range === "today") return { start: today, end: today };
    if (range === "yesterday") return { start: addDays(today, -1), end: addDays(today, -1) };
    if (range === "7d") return { start: addDays(today, -6), end: today };
    if (range === "30d") return { start: addDays(today, -29), end: today };
    if (range === "custom") {
      const e = DAY_RE.test(params.get("end") || "") ? params.get("end")! : today;
      const s = DAY_RE.test(params.get("start") || "") ? params.get("start")! : addDays(e, -6);
      return { start: s <= e ? s : e, end: e };
    }
    return { start: ALL_START <= today ? ALL_START : today, end: today };
  }, [range, params, today]);
  const internal = params.get("internal") === "1";

  const setParam = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const setRange = (key: RangeKey) => setParam(key === "custom" ? { range: key, start, end } : { range: key === "all" ? null : key, start: null, end: null });

  const [data, setData] = useState<ReferralsEnvelope | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [everyone, setEveryone] = useState(false);

  const load = useCallback(async (fresh: boolean) => {
    setLoading(true);
    setError("");
    try {
      setData(await fetchReferrals({ start, end, internal, fresh }));
    } catch (e: any) {
      setError(e?.message || "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [start, end, internal]);
  useEffect(() => {
    if (!isAuthorized) return;
    load(false);
    const id = window.setInterval(() => load(false), 60_000);
    return () => window.clearInterval(id);
  }, [isAuthorized, load]);

  if (isPending || isAuthorized === null) {
    return <div className="flex min-h-screen items-center justify-center bg-neutral-50 text-neutral-500">Loading...</div>;
  }
  if (!isAuthorized) return null;

  const rangeText = range === "all" ? `All time, to ${dayLabel(end)}` : start === end ? dayLabel(start) : `${dayLabel(start)} to ${dayLabel(end)}`;
  const r = data?.report ?? null;
  const envName = data ? (data.env === "staging" ? "Staging" : data.env === "production" ? "Production" : "Unknown") : "";
  const step = (key: string) => r?.funnel.find((x) => x.key === key);
  const copy = r?.shares.byChannel.find((x) => x.key === "copy")?.n ?? 0;
  const wa = r?.shares.byChannel.find((x) => x.key === "wa")?.n ?? 0;

  return (
    <div className="min-h-screen bg-neutral-50">
      <AdminHeader />
      <style>{KIT_CSS}</style>
      <div className="ov mx-auto max-w-7xl px-4 py-6 md:px-8 md:py-8">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="text-xs font-bold uppercase tracking-wide text-purple-700">Stu · <Link to="/" className="hover:underline">Overview</Link></div>
            <h1 className="font-['Clash_Display'] text-3xl font-medium tracking-tight text-neutral-950 md:text-4xl">Referrals</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-500">
              <span>Invite a friend · {rangeText}, IST</span>
              {envName && (
                <span className={`rounded-full border-2 px-2 py-0.5 text-[11px] font-bold ${data?.env === "production" ? "border-emerald-600 text-emerald-700" : "border-amber-500 text-amber-700"}`}>{envName}</span>
              )}
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 lg:items-end">
            <div className="inline-flex flex-wrap gap-1 rounded-xl border-2 border-neutral-900 bg-white p-1 shadow-[3px_3px_0px_0px_rgba(25,26,35,1)]" role="group" aria-label="Date range">
              {RANGES.map((x) => (
                <button key={x.key} type="button" aria-pressed={range === x.key} onClick={() => setRange(x.key)}
                  title={x.key === "all" ? `Referrals went live on ${dayLabel(REFERRALS_LIVE_DAY)} 2026` : undefined}
                  className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${range === x.key ? "bg-purple-500 text-white" : "text-neutral-600 hover:bg-neutral-100"}`}>
                  {x.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-neutral-500">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" className="accent-purple-500" checked={internal} onChange={(e) => setParam({ internal: e.target.checked ? "1" : null })} />
                Include internal
              </label>
              <button type="button" onClick={() => load(true)} disabled={loading} className="font-semibold text-neutral-700 underline decoration-neutral-300 underline-offset-2 hover:decoration-purple-500 disabled:opacity-50">
                {loading ? "Reading" : "Refresh"}
              </button>
              <span>{data ? `Updated ${istTime(Date.parse(data.generatedAt))} IST` : "Reading"}</span>
            </div>
          </div>
        </div>

        {range === "custom" && (
          <div className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border-2 border-neutral-900 bg-white p-4 shadow-[3px_3px_0px_0px_rgba(25,26,35,1)]">
            <div>
              <label htmlFor="rf-from" className="block text-xs font-semibold text-neutral-500">From</label>
              <input id="rf-from" type="date" value={start} max={end} onChange={(e) => e.target.value && setParam({ start: e.target.value })} className="mt-1 rounded-lg border-2 border-neutral-300 px-3 py-1.5 text-sm" />
            </div>
            <div>
              <label htmlFor="rf-to" className="block text-xs font-semibold text-neutral-500">To</label>
              <input id="rf-to" type="date" value={end} min={start} max={today} onChange={(e) => e.target.value && setParam({ end: e.target.value })} className="mt-1 rounded-lg border-2 border-neutral-300 px-3 py-1.5 text-sm" />
            </div>
          </div>
        )}

        {error && <div className="mt-6 rounded-xl border-2 border-red-500 bg-red-50 p-3 text-sm text-red-700">Could not read the referrals: {error}</div>}
        {!data && !error && <div className="mt-6 h-40 animate-pulse rounded-2xl border-2 border-neutral-900 bg-white" />}
        {data && !data.live && (
          <div className="mt-6 rounded-xl border-2 border-amber-500 bg-amber-50 p-4 text-sm text-amber-900">This database has no referral tables yet, so there is nothing to show here.</div>
        )}

        {data && r && (
          <div className="fade mt-6 flex flex-col gap-6" style={{ opacity: loading ? 0.6 : 1 }}>
            <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
              <StatCard value={fmtN(r.links.total)} label="Invite links made" color="purple" title="career_referral_codes: one link a person, made the first time an invite is shown to them"
                note={<>made when an invite is first shown, not on a click<br />{fmtN(r.links.inRange)} in this range</>} />
              <StatCard value={fmtN(step("shared")?.n ?? 0)} label="Shared their link" color="orange" title="People who tapped copy or WhatsApp on their invite (referral_shared) in the range"
                note={<>{plural(r.shares.total, "share")}: {fmtN(copy)} copy, {fmtN(wa)} WhatsApp<br />{step("shared")?.pct == null ? "nobody saw an invite" : `${step("shared")!.pct}% of the ${fmtN(step("seen")?.n ?? 0)} who saw one`}</>} />
              <StatCard value={fmtN(r.signedUp.n)} label="Friends signed up" color="green" title="career_referrals: friends who signed up on a link in the range"
                note={<>on {plural(r.signedUp.inviters, "person's link", "people's links")}<br />{fmtN(r.signedUp.waitingCall)} have not finished the call</>} />
              <StatCard value={fmtN(r.given.rewarded)} label="Rewarded" color="pink" title="Friends who finished the call and whose reward was given in the range"
                note={<>{fmtN(r.given.inviterCredits + r.given.friendCredits)} email credits given<br />{fmtN(r.given.inviterDays + r.given.friendDays)} Jobs plan days given</>} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-neutral-900 bg-white px-4 py-3 text-sm shadow-[3px_3px_0px_0px_rgba(25,26,35,1)]">
              <span className="min-w-0 text-neutral-700">
                {r.heldNow > 0
                  ? <><b className="text-neutral-950">{plural(r.heldNow, "friend")}</b> finished the call and {r.heldNow === 1 ? "waits" : "wait"} for your OK before the gift goes out.</>
                  : "Nobody is waiting for approval right now."}
                <span className="ml-1 text-neutral-500">Since the start: {plural(r.allTime.signedUp, "friend")} signed up on {plural(r.allTime.inviters, "person's link", "people's links")}, {fmtN(r.allTime.rewarded)} rewarded.</span>
              </span>
              <a href={data.staffUrl} target="_blank" rel="noopener noreferrer"
                className="whitespace-nowrap rounded-lg border-2 border-neutral-900 bg-purple-500 px-3 py-1.5 text-sm font-semibold text-white shadow-[2px_2px_0px_0px_rgba(25,26,35,1)] hover:bg-purple-600">
                Approve or reject on the staff page →
              </a>
            </div>

            {data.capped && <p className="text-xs text-amber-700">The range has more rows than the page reads at once; the counts stop at the cap. Pick a shorter range.</p>}

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 [&>*]:min-w-0">
              <Panel id="funnel" title="Funnel" sub="What happened in the range, step by step. A link is made when an invite is shown, so the click is the share. % is of the step before where both count the same thing.">
                <FunnelBars rows={r.funnel} />
              </Panel>

              <Panel id="given" title="What was given" sub="Gifts go out when a friend finishes the call and reaches the desk. More than 5 a day on one link wait for your OK.">
                <table className="tnum w-full text-sm">
                  <thead className="text-left text-[11px] font-bold uppercase tracking-wide text-neutral-500">
                    <tr><th className="px-1 pb-1.5">In this range</th><th className="px-1 pb-1.5 text-right">People</th><th className="px-1 pb-1.5 text-right">Email credits</th><th className="px-1 pb-1.5 text-right">Jobs plan days</th></tr>
                  </thead>
                  <tbody>
                    <tr className="border-t-2 border-neutral-100"><td className="px-1 py-1.5 font-medium text-neutral-900">Inviters</td><td className="px-1 py-1.5 text-right">{fmtN(r.given.inviters)}</td><td className="px-1 py-1.5 text-right font-bold">{fmtN(r.given.inviterCredits)}</td><td className="px-1 py-1.5 text-right font-bold">{fmtN(r.given.inviterDays)}</td></tr>
                    <tr className="border-t-2 border-neutral-100"><td className="px-1 py-1.5 font-medium text-neutral-900">Friends</td><td className="px-1 py-1.5 text-right">{fmtN(r.given.friends)}</td><td className="px-1 py-1.5 text-right font-bold">{fmtN(r.given.friendCredits)}</td><td className="px-1 py-1.5 text-right font-bold">{fmtN(r.given.friendDays)}</td></tr>
                    <tr className="border-t-2 border-neutral-900"><td className="px-1 py-1.5 font-semibold text-neutral-950">Total</td><td className="px-1 py-1.5 text-right font-semibold">{fmtN(r.given.inviters + r.given.friends)}</td><td className="px-1 py-1.5 text-right font-bold">{fmtN(r.given.inviterCredits + r.given.friendCredits)}</td><td className="px-1 py-1.5 text-right font-bold">{fmtN(r.given.inviterDays + r.given.friendDays)}</td></tr>
                  </tbody>
                </table>
                <p className="mt-3 text-xs leading-relaxed text-neutral-500">
                  Each rewarded friend gives the inviter {giftText(r.rewards.inviterDays, r.rewards.inviterCredits)} and the friend {giftText(r.rewards.friendDays, r.rewards.friendCredits)}{r.rewards.isDefault ? " (the built-in amounts; nobody has changed them on the staff page)" : " (set on the staff page)"}.
                </p>
                {data.ledger && (
                  <p className="mt-2 text-xs leading-relaxed text-neutral-500" title="career_outreach_credits with reason referral and career_plan_grants with source referral, made in the range">
                    Check against the ledgers: {plural(data.ledger.credits, "email credit")} to {plural(data.ledger.creditPeople, "person", "people")}, and {plural(data.ledger.grants, "plan grant")} to {plural(data.ledger.grantPeople, "person", "people")}{data.ledger.revoked ? ` (${fmtN(data.ledger.revoked)} taken back since)` : ""}.
                  </p>
                )}
                <p className="mt-2 text-xs leading-relaxed text-neutral-500">
                  Since the start: {fmtN(r.allTime.inviterCredits + r.allTime.friendCredits)} email credits and {fmtN(r.allTime.inviterDays + r.allTime.friendDays)} Jobs plan days for {plural(r.allTime.rewarded, "rewarded friend")}.
                </p>
              </Panel>
            </div>

            <Panel id="places" title="Where the invite was shown" sub="People who saw an invite in each place, who shared from it, and the friends' browsers that opened a link shared from it.">
              {r.places.length === 0 ? <p className="text-sm text-neutral-500">No invite was shown in this range.</p> : (
                <div className="-mx-1 overflow-x-auto">
                  <table className="tnum w-full text-sm">
                    <thead className="text-left text-[11px] font-bold uppercase tracking-wide text-neutral-500">
                      <tr><th className="px-1 pb-1.5">Place</th><th className="px-1 pb-1.5 text-right">Saw it</th><th className="px-1 pb-1.5 text-right">Shared</th><th className="px-1 pb-1.5 text-right">Shares</th><th className="px-1 pb-1.5 text-right">Shared, of saw</th><th className="px-1 pb-1.5 text-right">Friends opened</th></tr>
                    </thead>
                    <tbody>
                      {r.places.map((p) => (
                        <tr key={p.key} className="row-hover border-t-2 border-neutral-100">
                          <td className="px-1 py-1.5 font-medium text-neutral-900">{p.label}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(p.seen)}</td>
                          <td className="px-1 py-1.5 text-right font-bold">{fmtN(p.sharers)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(p.shares)}</td>
                          <td className="px-1 py-1.5 text-right text-neutral-500">{p.seen > 0 ? `${Math.round((p.sharers / p.seen) * 1000) / 10}%` : ""}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(p.opened)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            <Panel id="days" title="By day" sub="IST days, newest first. People and browsers are counted once a day, so the days do not add up to the range's totals.">
              {r.days.length === 0 ? <p className="text-sm text-neutral-500">Nothing happened in this range.</p> : (
                <div className="-mx-1 max-h-[420px] overflow-auto">
                  <table className="tnum w-full text-sm">
                    <thead className="sticky top-0 bg-white text-left text-[11px] font-bold uppercase tracking-wide text-neutral-500">
                      <tr>
                        <th className="px-1 pb-1.5">Day</th><th className="px-1 pb-1.5 text-right">Saw the invite</th><th className="px-1 pb-1.5 text-right">Shared</th><th className="px-1 pb-1.5 text-right">Shares</th>
                        <th className="px-1 pb-1.5 text-right">Friends opened</th><th className="px-1 pb-1.5 text-right">Signed up</th><th className="px-1 pb-1.5 text-right">Finished the call</th>
                        <th className="px-1 pb-1.5 text-right">Rewarded</th><th className="px-1 pb-1.5 text-right">Credits given</th><th className="px-1 pb-1.5 text-right">Plan days given</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.days.map((d) => (
                        <tr key={d.day} className="row-hover border-t-2 border-neutral-100">
                          <td className="whitespace-nowrap px-1 py-1.5 font-medium text-neutral-900">{dayLabel(d.day)}{d.day === today && <span className="ml-1 text-xs font-normal text-neutral-500">so far</span>}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.seen)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.sharers)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.shares)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.opened)}</td>
                          <td className="px-1 py-1.5 text-right font-bold">{fmtN(d.signedUp)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.counted)}</td>
                          <td className="px-1 py-1.5 text-right font-bold">{fmtN(d.rewarded)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.credits)}</td>
                          <td className="px-1 py-1.5 text-right">{fmtN(d.planDays)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            <Inviters rows={r.inviters} everyone={everyone} setEveryone={setEveryone} />

            <p className="text-xs text-neutral-500">
              {internal
                ? "Internal accounts included."
                : `Excluded: staff (admin, ops), @studojo.com, the test accounts, guests, and any account that shares a browser with one of them${r.internalOut.people || r.internalOut.referrals ? ` (${plural(r.internalOut.people, "person", "people")} and ${plural(r.internalOut.referrals, "referral")} left out of this range)` : ""}.`}{" "}
              A friend counts when the call is done and they reach the desk. This page only reads: gifts, approvals and the amounts are on the staff page.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ funnel

function FunnelBars({ rows }: { rows: NonNullable<ReferralsEnvelope["report"]>["funnel"] }) {
  const max = Math.max(1, ...rows.map((x) => x.n));
  return (
    <div className="grid grid-cols-[minmax(110px,170px)_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 text-sm">
      {rows.map((x) => (
        <div key={x.key} className="contents">
          <div className="text-neutral-700">{x.label}</div>
          <div className="min-w-0">
            <div className="flex h-6 items-center">
              {x.n > 0 && <div className="h-[18px] rounded-r-md border-2 border-neutral-900 bg-purple-500" style={{ width: `${(x.n / max) * 70}%`, minWidth: 6 }} />}
              <span className="tnum ml-2 font-bold text-neutral-950">{fmtN(x.n)}</span>
              <span className="ml-1 text-xs text-neutral-500">{x.unit}</span>
            </div>
            <div className="text-[11px] leading-snug text-neutral-500">{x.note}</div>
          </div>
          <div className="tnum whitespace-nowrap text-right text-xs text-neutral-500" title="Of the step before">{x.pct == null ? "" : `${x.pct}%`}</div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ inviters

const STATUS_TONE: Record<string, string> = {
  rewarded: "border-emerald-600 bg-emerald-50 text-emerald-800",
  held: "border-amber-500 bg-amber-50 text-amber-900",
  signed_up: "border-neutral-300 bg-neutral-50 text-neutral-700",
  rejected: "border-red-300 bg-red-50 text-red-700",
};

function Friend({ f }: { f: FriendRow }) {
  const when = f.rewardedAt != null ? `rewarded ${istText(f.rewardedAt)}` : f.countedAt != null ? `call done ${istText(f.countedAt)}` : `signed up ${istText(f.signedUpAt)}`;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5">
      <Link to={`/journeys?u=${encodeURIComponent(f.userId)}`} className="font-medium text-neutral-900 hover:underline" title={f.email}>{f.name || f.email || f.userId.slice(0, 10)}</Link>
      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[f.status] ?? STATUS_TONE.signed_up}`}>{f.text}</span>
      <span className="text-[11px] text-neutral-500">{when}{f.status === "rewarded" && (f.friendDays > 0 || f.friendCredits > 0) ? ` · got ${giftText(f.friendDays, f.friendCredits)}` : ""}</span>
    </div>
  );
}

function Inviters({ rows, everyone, setEveryone }: { rows: InviterRow[]; everyone: boolean; setEveryone: (v: boolean) => void }) {
  const withFriends = rows.filter((x) => x.friends.length > 0 || x.opened > 0);
  const onlyShared = rows.length - withFriends.length;
  const shown = everyone ? rows : withFriends;
  return (
    <Panel
      id="inviters"
      title="Inviters"
      sub="People whose link a friend opened or signed up on in the range, with each friend's state now and what the inviter got. Most rewarded first."
      right={onlyShared > 0 ? (
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-neutral-600">
          <input type="checkbox" className="accent-purple-500" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
          Also show {plural(onlyShared, "person", "people")} who shared and nobody opened yet
        </label>
      ) : undefined}
    >
      {shown.length === 0 ? <p className="text-sm text-neutral-500">{rows.length ? "Nobody's link was opened in this range yet." : "Nobody shared a link in this range."}</p> : (
        <div className="-mx-1 max-h-[640px] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white text-left text-[11px] font-bold uppercase tracking-wide text-neutral-500">
              <tr>
                <th className="px-1 pb-1.5">Inviter</th><th className="px-1 pb-1.5">Link</th><th className="px-1 pb-1.5 text-right">Shares</th><th className="py-0 pb-1.5 pl-1 pr-5 text-right">Friends opened</th>
                <th className="px-1 pb-1.5">Friends</th><th className="px-1 pb-1.5 text-right">Credits given</th><th className="px-1 pb-1.5 text-right">Plan days given</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => (
                <tr key={x.userId} className="row-hover border-t-2 border-neutral-100 align-top">
                  <td className="px-1 py-2">
                    <Link to={`/journeys?u=${encodeURIComponent(x.userId)}`} className="font-medium text-neutral-900 hover:underline">{x.name || x.email || x.userId.slice(0, 10)}</Link>
                    <div className="text-xs text-neutral-500">{x.email}{x.internal ? " · internal" : ""}</div>
                  </td>
                  <td className="whitespace-nowrap px-1 py-2 font-mono text-xs text-neutral-700">{x.code ? `/r/${x.code}` : ""}{x.paused && <span className="ml-1 rounded bg-amber-100 px-1 font-sans text-[10px] font-semibold text-amber-800">paused</span>}</td>
                  <td className="tnum px-1 py-2 text-right">{fmtN(x.shares)}</td>
                  <td className="tnum py-2 pl-1 pr-5 text-right">{fmtN(x.opened)}</td>
                  <td className="px-1 py-1.5">
                    {x.friends.length ? x.friends.map((f) => <Friend key={f.id} f={f} />) : <span className="text-xs text-neutral-400">no sign-up yet</span>}
                  </td>
                  <td className="tnum px-1 py-2 text-right font-bold">{fmtN(x.credits)}</td>
                  <td className="tnum px-1 py-2 text-right font-bold">{fmtN(x.planDays)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
