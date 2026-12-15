import type { Route } from "./+types/api.b2b-hiring";
import { requireAdmin } from "~/lib/auth-helper.server";
import { readB2bHiring } from "~/lib/b2b-hiring/db.server";
import { summarize } from "~/lib/b2b-hiring/model";

// B2B HIRING LIST (15 Dec 2026): every company on the hiring list and the counts, for /b2b-hiring. Admins only.
export async function loader({ request }: Route.LoaderArgs) {
  const user = await requireAdmin(request);
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { rows, missing } = await readB2bHiring();
    return Response.json({ rows, summary: summarize(rows), missing });
  } catch (e) {
    console.error("[b2b-hiring] read failed", e);
    return Response.json({ error: "Could not read the hiring list." }, { status: 500 });
  }
}
