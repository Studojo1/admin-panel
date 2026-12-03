// GET   /api/tickets/:id — ticket detail + full thread
// PATCH /api/tickets/:id — update status / assignee
// :id is the internal id (the team's). TICKET-REF (3 Nov 2026): the detail also has user_number and name, the number and
// name the student sees in Stu and Settings, Help (ticket-label.ts).
import type { Route } from "./+types/api.tickets.$id";
import { requireAdmin } from "~/lib/auth-helper.server";
import db from "~/lib/db.server";
import { ticketName } from "~/lib/ticket-label";
import { numberedTickets } from "~/lib/ticket-number.server";
import { sql } from "drizzle-orm";
import { repeatedText } from "~/lib/ticket-shots";
import { shotsOf } from "~/lib/ticket-shots.server";
import { earlierTicketsSql, repeatSql } from "~/lib/ticket-repeat.server";

const ALLOWED_STATUSES = ["open", "in_progress", "resolved", "wont_fix"];

async function staffAuth(request: Request) {
  const user = await requireAdmin(request);
  if (!user) {
    return { error: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  return { user, email: user.email || user.id };
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const auth = await staffAuth(request);
  if ("error" in auth) return auth.error;

  const id = Number(params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }

  const tRes = await db.execute(sql`
    WITH numbered AS (${numberedTickets})
    SELECT t.id, t.user_id, t.user_email, t.user_name, t.category, t.priority, t.status,
           t.source, t.context, t.assignee_email, t.attachments,
           t.created_at, t.updated_at, t.closed_at, t.user_number,
           ${repeatSql}
    FROM numbered t WHERE t.id = ${id} LIMIT 1
  `);
  const ticket = tRes.rows[0];
  if (!ticket) return Response.json({ error: "Not found" }, { status: 404 });

  const mRes = await db.execute(sql`
    SELECT id, ticket_id, author_type, author_email, body, created_at
    FROM ticket_messages
    WHERE ticket_id = ${id}
    ORDER BY created_at ASC, id ASC
  `);

  const t = ticket as Record<string, any>;
  const first = mRes.rows[0] as { body?: string } | undefined;
  const name = ticketName({ summary: t.context?.summary, firstMessage: first?.body, category: t.category });
  // TICKET-SHOTS (3 Dec 2026): their screenshots (read only, none without the table) and, when the same person (user id
  // or email) has earlier tickets, the Repeated words and links to those tickets.
  const earlier = Number(t.earlier_count) || 0;
  const [shots, earlierRows] = await Promise.all([
    shotsOf(id),
    earlier > 0 ? db.execute(earlierTicketsSql(id)).then((r) => r.rows as Record<string, any>[]).catch(() => []) : Promise.resolve([]),
  ]);
  const repeated = repeatedText({ earlier, earlierSameCategory: Number(t.earlier_same_category) || 0, category: t.category });
  const earlier_tickets = earlierRows.map((e) => ({
    id: Number(e.id),
    category: e.category,
    status: e.status,
    source: e.source,
    created_at: e.created_at,
    name: ticketName({ summary: e.summary, firstMessage: e.first_message, category: e.category }),
  }));
  return Response.json({ ...t, name, messages: mRes.rows, shots, repeated, earlier_tickets });
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== "PATCH" && request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  const auth = await staffAuth(request);
  if ("error" in auth) return auth.error;

  const id = Number(params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const status = typeof body?.status === "string" ? body.status : undefined;
  const assignee_email =
    typeof body?.assignee_email === "string" ? body.assignee_email : undefined;

  if (status && !ALLOWED_STATUSES.includes(status)) {
    return Response.json({ error: "Invalid status" }, { status: 400 });
  }

  // Build update set + handle closed_at side effect for terminal statuses.
  const closedAtClause =
    status === "resolved" || status === "wont_fix"
      ? sql`, closed_at = NOW()`
      : status === "open" || status === "in_progress"
        ? sql`, closed_at = NULL`
        : sql``;

  const result = await db.execute(sql`
    UPDATE tickets
    SET
      updated_at = NOW()
      ${status !== undefined ? sql`, status = ${status}` : sql``}
      ${assignee_email !== undefined ? sql`, assignee_email = ${assignee_email || null}` : sql``}
      ${closedAtClause}
    WHERE id = ${id}
    RETURNING id, status, assignee_email, closed_at, updated_at
  `);

  if (result.rows.length === 0) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  return Response.json({ ok: true, ticket: result.rows[0] });
}
