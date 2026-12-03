// GET /api/tickets/:id/shots/:shotId: one screenshot on a ticket, streamed from the private blob container to an admin
// (never a public or SAS link). Only when it belongs to this ticket; the type comes from an allow-list, never from the
// stored string. Read only.
import type { Route } from "./+types/api.tickets.$id.shots.$shotId";
import { requireAdmin } from "~/lib/auth-helper.server";
import { shotBytes } from "~/lib/ticket-shots.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  const user = await requireAdmin(request);
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(params.id);
  const shot = Number(params.shotId);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(shot) || shot <= 0) return Response.json({ error: "Invalid id" }, { status: 400 });
  try {
    const r = await shotBytes(id, shot);
    if (!r) return Response.json({ error: "No such screenshot" }, { status: 404 });
    return new Response(new Uint8Array(r.bytes), {
      headers: {
        "Content-Type": r.type,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; sandbox",
        "Content-Disposition": "inline",
      },
    });
  } catch (err: any) {
    console.error("[api/tickets/:id/shots]", err);
    return Response.json({ error: "Failed to load" }, { status: 500 });
  }
}
