import type { Route } from "./+types/api.fellowship-reminders-tick";
import { tick, tokenOk } from "~/lib/fellowship-reminders.server";

// Called every two minutes by the in-cluster CronJob (k8s/fellowship-reminders-tick.yaml) with the
// FELLOWSHIP_REMINDER_TOKEN shared secret. It sends only what the founder's switch on
// /fellowship-program/reminders allows: nothing when it's off.

export async function action({ request }: Route.ActionArgs) {
  if (!tokenOk(request.headers.get("x-reminder-token"))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  try {
    return Response.json(await tick());
  } catch (e) {
    console.error("[fellowship-reminders] tick failed:", (e as Error).message);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
