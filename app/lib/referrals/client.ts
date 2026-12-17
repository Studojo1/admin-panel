// Browser side of the Referrals page: one read of /api/referrals. The admin authenticates by bearer token (getToken),
// as every admin API call does; the studojo.com session cookie never reaches the admin host.
import { getToken } from "~/lib/api";
import type { ReferralsEnvelope } from "./model";

export async function fetchReferrals(o: { start: string; end: string; internal?: boolean; fresh?: boolean }): Promise<ReferralsEnvelope> {
  const token = await getToken();
  const qs = new URLSearchParams({ start: o.start, end: o.end });
  if (o.internal) qs.set("internal", "1");
  if (o.fresh) qs.set("fresh", "1");
  const res = await fetch(`/api/referrals?${qs}`, { credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new Error(body?.error || `HTTP ${res.status}`);
  return body as ReferralsEnvelope;
}
