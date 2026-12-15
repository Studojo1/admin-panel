import { useEffect, useMemo, useState } from "react";
import { AdminHeader } from "~/components";
import { useAdminGuard } from "~/lib/auth-guard";
import { getToken } from "~/lib/api";
import {
  LEVELS, NEXT, ROLES, hiresWords, istTime, locationLabel, pickedLabel, siteOf, toCsv,
  type B2bRow, type B2bSummary, type Count,
} from "~/lib/b2b-hiring/model";
import type { Route } from "./+types/b2b-hiring";

// B2B HIRING LIST (15 Dec 2026, the owner: "add this as a dashboard pane in admin panel, so it can be tracked"):
// companies that joined at studojo.com/b2b/hiring or studojo.pro/b2b/hiring, one table for both sites, the same list
// on admin.studojo.com and admin.studojo.pro (app/lib/b2b-hiring/db.server.ts).

export function meta({}: Route.MetaArgs) {
  return [{ title: "B2B Hiring List – Admin Panel" }];
}

const WHEN_PILL: Record<string, string> = {
  "Hiring now": "bg-green-100 text-green-700 border-green-200",
  "In the next 3 months": "bg-violet-100 text-violet-700 border-violet-200",
  "In 3-6 months": "bg-amber-50 text-amber-700 border-amber-200",
  "Not right now": "bg-gray-100 text-gray-600 border-gray-200",
};

export default function B2bHiring() {
  const { isAuthorized, isPending } = useAdminGuard();
  const [rows, setRows] = useState<B2bRow[]>([]);
  const [summary, setSummary] = useState<B2bSummary | null>(null);
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [when, setWhen] = useState("");
  const [q, setQ] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (isPending || !isAuthorized) return;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const token = await getToken();
        if (!token) throw new Error("Not authenticated");
        const res = await fetch("/api/b2b-hiring", { headers: { Authorization: `Bearer ${token}` }, credentials: "include" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setRows(data.rows || []);
        setSummary(data.summary || null);
        setMissing(!!data.missing);
      } catch (e: any) {
        setError(e.message || "Failed to load");
      } finally {
        setLoading(false);
      }
    })();
  }, [isPending, isAuthorized, reloadKey]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (when && r.next_hire !== when) return false;
      if (!needle) return true;
      return [r.name, r.title, r.work_email, r.website].some((v) => (v || "").toLowerCase().includes(needle));
    });
  }, [rows, when, q]);

  function downloadCsv() {
    const blob = new Blob([toCsv(filtered)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `b2b-hiring-list-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (isPending) return null;

  const tiles = summary
    ? [
        { label: "Companies on the list", value: String(summary.total) },
        { label: "Hiring now", value: String(summary.hiringNow), accent: true },
        { label: "In the next 3 months", value: String(summary.next3Months) },
        { label: "Joined in the last 7 days", value: String(summary.last7Days) },
        { label: "Hires a year they expect", value: hiresWords(summary.hires), hint: "summed from each company's answer" },
      ]
    : [];

  return (
    <div className="min-h-screen bg-[#F5F5F0]">
      <AdminHeader />
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900" style={{ fontFamily: "Clash Display, sans-serif" }}>
              B2B Hiring List
            </h1>
            <p className="mt-1 text-sm text-gray-500">
              Companies that joined at{" "}
              <a href="https://studojo.com/b2b/hiring" target="_blank" rel="noreferrer" className="text-violet-600 underline">
                studojo.com/b2b/hiring
              </a>{" "}
              or studojo.pro/b2b/hiring. One list for both sites, newest first.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setReloadKey((k) => k + 1)}
              className="rounded-lg border-2 border-neutral-900 bg-white px-4 py-1.5 text-sm font-semibold text-gray-900 shadow-[2px_2px_0px_0px_rgba(25,26,35,1)] transition-all hover:shadow-[3px_3px_0px_0px_rgba(25,26,35,1)]"
            >
              Refresh
            </button>
            <button
              onClick={downloadCsv}
              disabled={!filtered.length}
              className="rounded-lg border-2 border-neutral-900 bg-violet-500 px-4 py-1.5 text-sm font-semibold text-white shadow-[2px_2px_0px_0px_rgba(25,26,35,1)] transition-all hover:shadow-[3px_3px_0px_0px_rgba(25,26,35,1)] disabled:opacity-50"
            >
              Download CSV
            </button>
          </div>
        </div>

        {error && <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {missing && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            The hiring list table is not in this database yet.
          </div>
        )}

        {summary && (
          <div className="mb-6 grid grid-cols-2 gap-4 xl:grid-cols-5">
            {tiles.map((s) => (
              <div
                key={s.label}
                className={`rounded-2xl border p-5 shadow-sm ${s.accent ? "border-green-200 bg-green-50" : "border-gray-200 bg-white"}`}
              >
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{s.label}</p>
                <p className={`mt-1 text-3xl font-bold ${s.accent ? "text-green-700" : "text-gray-900"}`}>{s.value}</p>
                {s.hint && <p className="mt-1 text-xs text-gray-400">{s.hint}</p>}
              </div>
            ))}
          </div>
        )}

        {summary && summary.total > 0 && (
          <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <BreakdownCard title="When they are hiring" items={summary.byWhen} />
            <BreakdownCard title="Company size (employees)" items={summary.bySize} />
            <BreakdownCard title="Roles they hire for" items={summary.byRoles} />
            <BreakdownCard title="Experience level" items={summary.byLevels} />
            <BreakdownCard title="Job location" items={summary.byLocations} />
            <BreakdownCard title="Site they joined on" items={summary.bySite} />
          </div>
        )}

        <div className="mb-4 flex flex-wrap items-center gap-3">
          <label className="text-sm font-medium text-gray-600">When hiring:</label>
          <select
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-violet-300"
          >
            <option value="">Any time</option>
            {NEXT.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search company, name or email"
            className="w-64 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-violet-300"
          />
          <span className="text-sm text-gray-400">{filtered.length} shown</span>
        </div>

        {loading ? (
          <div className="py-16 text-center text-sm text-gray-400">Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl border border-gray-200 bg-white p-12 text-center text-sm text-gray-400">
            No companies{when || q ? " match this filter" : " on the list yet"}.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="border-b border-gray-200 bg-gray-50">
                <tr>
                  {["Joined (IST)", "Company", "Person", "Size", "When hiring", "Roles", "Levels", "Hires / yr", "Locations", "Site"].map((h) => (
                    <th key={h} className="whitespace-nowrap px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.map((r) => (
                  <tr key={r.id} className={r.next_hire === "Hiring now" ? "bg-green-50/40" : undefined}>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-gray-500">{istTime(r.created_at)}</td>
                    <td className="px-4 py-3">
                      <a href={`https://${r.website}`} target="_blank" rel="noreferrer" className="font-semibold text-gray-900 hover:text-violet-600">
                        {r.website}
                      </a>
                      <div>
                        <a href={`mailto:${r.work_email}`} className="text-xs text-violet-600 hover:underline">{r.work_email}</a>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-gray-900">{r.name}</div>
                      <div className="text-xs text-gray-500">{r.title}</div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-800">{r.company_size}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${WHEN_PILL[r.next_hire] || WHEN_PILL["Not right now"]}`}>
                        {r.next_hire}
                      </span>
                    </td>
                    <td className="min-w-[160px] px-4 py-3 text-xs text-gray-800">{pickedLabel(r.roles, ROLES, "All roles")}</td>
                    <td className="min-w-[120px] px-4 py-3 text-xs text-gray-800">{pickedLabel(r.levels, LEVELS, "All levels")}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-800">{r.hires_per_year}</td>
                    <td className="min-w-[120px] px-4 py-3 text-xs text-gray-800">{locationLabel(r)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-gray-500">{siteOf(r.source) || "?"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}

function BreakdownCard({ title, items }: { title: string; items: Count[] }) {
  const max = items.reduce((m, [, n]) => Math.max(m, n), 0) || 1;
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500">{title}</p>
      {items.length === 0 ? (
        <p className="text-sm text-gray-400">No data.</p>
      ) : (
        <div className="space-y-2.5">
          {items.map(([label, count]) => (
            <div key={label}>
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-700">{label}</span>
                <span className="font-semibold text-gray-900">{count}</span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
                <div className="h-full rounded-full bg-violet-500" style={{ width: `${(count / max) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
