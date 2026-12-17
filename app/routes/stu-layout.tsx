// The Stu section (new product, studojo.pro) at the root of the admin panel:
// the admin gate, the shared range / channel / internal controls (kept in the
// address, so a view can be shared), the reset line, and the drill-down.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Outlet, useSearchParams } from "react-router";
import { AdminHeader } from "~/components";
import { DrillModal, type StuCtx, channelLabel } from "~/components/stu/ui";
import { useAdminGuard } from "~/lib/auth-guard";
import { afterRefresh, fetchStu, fetchStuNewerThan } from "~/lib/stu/client";
import { type Cell, type Filters, type StuData, addDays, fmtIst, scopeUsers, todayIst } from "~/lib/stu/model";

export function meta() {
  return [{ title: "Stu tracking · Studojo Admin" }];
}

const TABS = [
  { to: "/", label: "Overview", end: true },
  { to: "/daily", label: "Daily" },
  { to: "/funnel", label: "Funnel" },
  { to: "/ratios", label: "Ratios" },
  { to: "/drop-offs", label: "Drop-offs" },
  { to: "/sources", label: "Sources" },
  { to: "/journeys", label: "Journeys" },
  { to: "/retention", label: "Retention" },
  { to: "/usage", label: "Usage" },
  { to: "/auditor", label: "Auditor" },
];

/** Stu's history starts here: the reset of 3 Nov 2026 (model.ts COUNT_FROM_DEFAULT). */
const HISTORY_START = "2026-11-03";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export default function StuLayout() {
  const { isAuthorized, isPending } = useAdminGuard();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<StuData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [drill, setDrill] = useState<{ title: string; cell: Cell } | null>(null);

  const today = todayIst();
  const filters: Filters = useMemo(() => {
    const end = DAY_RE.test(params.get("end") || "") ? params.get("end")! : today;
    const start = DAY_RE.test(params.get("start") || "") ? params.get("start")! : addDays(end, -13);
    return { start: start <= end ? start : end, end, internal: params.get("internal") === "1", channel: params.get("channel") || "all" };
  }, [params, today]);

  const setFilters = useCallback(
    (f: Partial<Filters>) => {
      const next = new URLSearchParams(params);
      const merged = { ...filters, ...f };
      next.set("start", merged.start);
      next.set("end", merged.end);
      if (merged.internal) next.set("internal", "1");
      else next.delete("internal");
      if (merged.channel && merged.channel !== "all") next.set("channel", merged.channel);
      else next.delete("channel");
      setParams(next, { replace: true });
    },
    [params, filters, setParams],
  );

  // WARM (17 Dec 2026): Refresh answers at once with the copy the server holds and a newer one is built in the
  // background; the page reads again once when it is ready (app/lib/stu/refresh-poll.ts).
  const [newer, setNewer] = useState(false);
  const watch = useRef<(() => void) | null>(null);
  const load = useCallback(async (fresh: boolean) => {
    setLoading(true);
    setError("");
    try {
      const d = await fetchStu(fresh);
      setData(d);
      if (fresh) {
        watch.current?.();
        setNewer(true);
        watch.current = afterRefresh(
          d.generatedAt,
          () => {
            fetchStuNewerThan(d.generatedAt).then(setData, () => {});
          },
          () => setNewer(false),
        );
      }
    } catch (e: any) {
      setError(e?.message || "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (isAuthorized) load(false);
  }, [isAuthorized, load]);
  useEffect(() => () => watch.current?.(), []);

  if (isPending || isAuthorized === null) {
    return <div className="flex min-h-screen items-center justify-center bg-neutral-50 text-neutral-500">Loading...</div>;
  }
  if (!isAuthorized) return null;

  const channels = data ? [...new Set(scopeUsers(data, { ...filters, channel: "all" }).map((i) => data.users[i].ch))].sort() : [];
  const ctx: StuCtx | null = data ? { data, filters, setFilters, drill: (title, cell) => setDrill({ title, cell }) } : null;
  const qs = params.toString() ? `?${params.toString()}` : "";
  const preset = (days: number) => setFilters({ start: addDays(today, -(days - 1)), end: today });

  return (
    <div className="min-h-screen bg-neutral-50">
      <AdminHeader />
      <main className="mx-auto max-w-[100rem] px-4 py-6 sm:px-6 lg:px-8">
        <div className="mb-5 flex flex-col gap-3 2xl:flex-row 2xl:items-end 2xl:justify-between">
          <div>
            <div className="text-xs font-bold uppercase tracking-wide text-purple-700">Stu</div>
            <nav className="mt-1.5 inline-flex flex-wrap gap-1 rounded-xl border-2 border-neutral-900 bg-white p-1 shadow-[3px_3px_0px_0px_rgba(25,26,35,1)]">
              {TABS.map((t) => (
                <NavLink
                  key={t.to}
                  to={`${t.to}${qs}`}
                  end={t.end}
                  className={({ isActive }) =>
                    `rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${isActive ? "bg-purple-500 text-white" : "text-neutral-600 hover:bg-neutral-100"}`
                  }
                >
                  {t.label}
                </NavLink>
              ))}
            </nav>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <div className="inline-flex flex-wrap gap-0.5 rounded-xl border-2 border-neutral-900 bg-white p-0.5 shadow-[2px_2px_0px_0px_rgba(25,26,35,1)]">
              {[7, 14, 30, 90].map((n) => (
                <button key={n} onClick={() => preset(n)} className="rounded-lg px-2.5 py-1 font-semibold text-neutral-600 hover:bg-neutral-100">{n}d</button>
              ))}
              <button onClick={() => setFilters({ start: HISTORY_START, end: today })} className="rounded-lg px-2.5 py-1 font-semibold text-neutral-600 hover:bg-neutral-100">Since 3 Nov</button>
            </div>
            <input type="date" value={filters.start} max={filters.end} onChange={(e) => e.target.value && setFilters({ start: e.target.value })} className="rounded-lg border-2 border-neutral-900 bg-white px-2 py-1" />
            <span className="text-neutral-500">to</span>
            <input type="date" value={filters.end} min={filters.start} onChange={(e) => e.target.value && setFilters({ end: e.target.value })} className="rounded-lg border-2 border-neutral-900 bg-white px-2 py-1" />
            <select value={filters.channel} onChange={(e) => setFilters({ channel: e.target.value })} className="rounded-lg border-2 border-neutral-900 bg-white px-2 py-1">
              <option value="all">All channels</option>
              {channels.map((c) => <option key={c} value={c}>{channelLabel(c)}</option>)}
            </select>
            <label className="flex items-center gap-1.5 rounded-lg border-2 border-neutral-900 bg-white px-2 py-1">
              <input type="checkbox" checked={filters.internal} onChange={(e) => setFilters({ internal: e.target.checked })} />
              Include internal
            </label>
            <button onClick={() => load(true)} disabled={loading} className="rounded-lg border-2 border-neutral-900 bg-purple-500 px-2.5 py-1 font-semibold text-white shadow-[2px_2px_0px_0px_rgba(25,26,35,1)] disabled:opacity-50">{loading ? "Loading" : "Refresh"}</button>
          </div>
        </div>

        {data && (
          <p className="mb-3 text-xs text-neutral-500">
            Days are IST. Read {fmtIst(Date.parse(data.generatedAt))}.{newer ? " Reading newer data, the page updates by itself." : ""}{data.countFrom ? ` Counting from ${fmtIst(data.countFrom)} (the reset).` : ""} {filters.internal ? "Internal accounts included" : "Excluded: staff (admin, ops), @studojo.com, the test accounts, guests, and any account that shares a browser with one of them"}.
            Every number opens the people behind it.
          </p>
        )}
        {data && !data.journeyLive && (
          <div className="mb-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            The journey log (career_agent.career_journey_events) is not in this database yet. Numbers from the product's own tables show; steps only the log records show n/a until it goes live.
          </div>
        )}
        {error && <div className="mb-3 rounded-xl border-2 border-red-300 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>}
        {!data && !error && (
          <div className="flex justify-center py-24"><div className="h-8 w-8 animate-spin rounded-full border-[3px] border-purple-500 border-t-transparent" /></div>
        )}
        {ctx && <Outlet context={ctx} />}
        {drill && data && <DrillModal title={drill.title} cell={drill.cell} data={data} onClose={() => setDrill(null)} />}
      </main>
    </div>
  );
}
