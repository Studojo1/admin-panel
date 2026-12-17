// Browser side of the Stu pages: one fetch of /api/stu, shared by every page.
import { getToken } from "~/lib/api";
import type { StuData } from "./model";
import { type CopyStatus, isNewer, watchForNewer } from "./refresh-poll";

let last: { at: number; data: StuData } | null = null;

export async function fetchStu(fresh = false): Promise<StuData> {
  if (!fresh && last && Date.now() - last.at < 60_000) return last.data;
  const token = await getToken();
  const res = await fetch(`/api/stu${fresh ? "?fresh=1" : ""}`, {
    credentials: "include",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new Error(body?.error || `HTTP ${res.status}`);
  // WARM (17 Dec 2026): the two servers each hold their own copy, so an answer can be older than the one in hand
  // (after a Refresh above all): the page never goes back to an older copy.
  const next = body as StuData;
  last = { at: Date.now(), data: last && isNewer(next.generatedAt, last.data.generatedAt) ? last.data : next };
  return last.data;
}

/** When the server's copy was built and whether a newer one is being built: a tiny read. */
export async function fetchStuStatus(): Promise<CopyStatus> {
  const token = await getToken();
  const res = await fetch("/api/stu?view=status", { credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new Error(body?.error || `HTTP ${res.status}`);
  return { generatedAt: typeof body?.generatedAt === "string" ? body.generatedAt : null, building: Boolean(body?.building) };
}

/**
 * WARM (17 Dec 2026): after a Refresh, which answers at once with the copy the server holds: calls `onNewer` once when
 * the copy being built in the background is ready, and `onEnd` when the watch is over. Returns a function that cancels.
 */
export function afterRefresh(have: string | null, onNewer: () => void, onEnd?: () => void): () => void {
  return watchForNewer({ have, read: fetchStuStatus, onNewer, onEnd });
}

/**
 * The dataset once it is newer than `have`: reads the server (not the page's one-minute copy) up to `tries` times, a
 * moment apart, because the answer can come from the server that has not rebuilt yet. Ends with what it has.
 */
export async function fetchStuNewerThan(have: string | null, tries = 3, waitMs = 1500): Promise<StuData> {
  for (let i = 1; ; i++) {
    if (last) last = { at: 0, data: last.data };
    const d = await fetchStu(false);
    if (isNewer(have, d.generatedAt) || i >= tries) return d;
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

export async function fetchUserLog(id: string): Promise<{ events: any[]; source: any }> {
  const token = await getToken();
  const res = await fetch(`/api/stu?view=user&id=${encodeURIComponent(id)}`, {
    credentials: "include",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new Error(body?.error || `HTTP ${res.status}`);
  return body;
}
