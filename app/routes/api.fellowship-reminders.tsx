import type { Route } from "./+types/api.fellowship-reminders";
import { requireAdmin } from "~/lib/auth-helper.server";
import { reminderView, setMode } from "~/lib/fellowship-reminders.server";

// The reminders page's data (/fellowship-program/reminders): GET is everything the page shows; POST sets the
// switch (off, test or live) and answers with the fresh page. The sending itself happens in
// /api/fellowship-reminders/tick, called by the in-cluster CronJob.

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });

export async function loader({ request }: Route.LoaderArgs) {
  if (!(await requireAdmin(request))) return unauthorized();
  return Response.json(await reminderView());
}

export async function action({ request }: Route.ActionArgs) {
  const admin = await requireAdmin(request);
  if (!admin) return unauthorized();
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || body.intent !== "mode") return Response.json({ error: "Unknown request" }, { status: 400 });
  try {
    await setMode(body.mode, admin.email);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
  return Response.json(await reminderView());
}
