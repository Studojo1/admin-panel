// TICKET-SHOTS (3 Dec 2026): "Repeated" = the same person (same user id or same email, any source) has earlier tickets.
// Earlier is by created_at then id, as the ticket numbers are. SQL fragments over a ticket aliased t.
import { sql } from "drizzle-orm";

/** Select-list columns: earlier_count and earlier_same_category for the ticket aliased t. */
export const repeatSql = sql`
  (SELECT COUNT(*)::int FROM tickets e
    WHERE (e.created_at, e.id) < (t.created_at, t.id)
      AND ((t.user_id IS NOT NULL AND e.user_id::text = t.user_id::text) OR lower(e.user_email) = lower(t.user_email))) AS earlier_count,
  (SELECT COUNT(*)::int FROM tickets e
    WHERE (e.created_at, e.id) < (t.created_at, t.id) AND e.category = t.category
      AND ((t.user_id IS NOT NULL AND e.user_id::text = t.user_id::text) OR lower(e.user_email) = lower(t.user_email))) AS earlier_same_category
`;

/** The earlier tickets of the person who opened ticket :id, newest first (at most 10), for the links. */
export const earlierTicketsSql = (id: number) => sql`
  SELECT e.id, e.category, e.status, e.source, e.created_at, e.context->>'summary' AS summary,
         (SELECT LEFT(m.body, 200) FROM ticket_messages m WHERE m.ticket_id = e.id ORDER BY m.created_at ASC, m.id ASC LIMIT 1) AS first_message
    FROM tickets e JOIN tickets t ON t.id = ${id}
   WHERE (e.created_at, e.id) < (t.created_at, t.id)
     AND ((t.user_id IS NOT NULL AND e.user_id::text = t.user_id::text) OR lower(e.user_email) = lower(t.user_email))
   ORDER BY e.created_at DESC, e.id DESC LIMIT 10
`;
