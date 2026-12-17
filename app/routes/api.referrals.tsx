/**
 * Referrals (17 Dec 2026): how the invite a friend program is doing in an IST range. Invites seen, links shared, links
 * opened by friends, friends who signed up, finished the call and were rewarded, what was given, by day and by inviter.
 * Read only, admin only: approving and rejecting stay on the student app's staff page.
 *
 * GET /api/referrals?start=YYYY-MM-DD&end=YYYY-MM-DD[&internal=1][&fresh=1]
 */
import type { Route } from "./+types/api.referrals";
import { requireAdmin } from "~/lib/auth-helper.server";
import { addDays, todayIst } from "~/lib/stu/model";
import { referralsReport } from "~/lib/referrals/referrals.server";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function loader({ request }: Route.LoaderArgs) {
  const admin = await requireAdmin(request);
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const today = todayIst();
  const end = DAY_RE.test(url.searchParams.get("end") || "") ? url.searchParams.get("end")! : today;
  let start = DAY_RE.test(url.searchParams.get("start") || "") ? url.searchParams.get("start")! : end;
  if (start > end) start = end;
  if (start < addDays(end, -400)) start = addDays(end, -400);
  try {
    const out = await referralsReport(start, end, url.searchParams.get("internal") === "1", url.searchParams.get("fresh") === "1");
    return Response.json(out, { headers: { "Cache-Control": "no-store", "Server-Timing": `referrals;dur=${out.ms}` } });
  } catch (err: any) {
    console.error("[api/referrals]", err);
    return Response.json({ error: err?.message || "Failed to load" }, { status: 500 });
  }
}
