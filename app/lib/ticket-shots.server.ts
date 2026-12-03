// TICKET-SHOTS (3 Dec 2026): read-only access to the screenshots on tickets (career-agent's career_ticket_attachments and
// its private blob container, the account of the recordings: AZURE_STORAGE_ACCOUNT_NAME / _KEY by reference, never
// logged). Nothing here writes or deletes. A missing table or storage means no screenshots, never an error.
import { sql } from "drizzle-orm";
import db from "./db.server";
import { getBytes, blobConfigured } from "./recordings/blob.server";
import { shotType, shotViews, shotsContainer, type ShotRow, type ShotView } from "./ticket-shots";

let there: { at: number; ok: boolean } | null = null;

/** Whether the attachments table exists (checked every minute, so a first deploy of career-agent shows up soon). */
export async function shotsTableThere(): Promise<boolean> {
  if (there && Date.now() - there.at < 60_000) return there.ok;
  let ok = false;
  try {
    const r = await db.execute(sql`SELECT to_regclass('career_agent.career_ticket_attachments') IS NOT NULL AS ok`);
    ok = Boolean((r.rows[0] as { ok?: boolean } | undefined)?.ok);
  } catch {
    ok = false;
  }
  there = { at: Date.now(), ok };
  return ok;
}

/** The screenshots on one ticket, oldest first; [] when there is no table. */
export async function shotsOf(ticketId: number): Promise<ShotView[]> {
  if (!(await shotsTableThere())) return [];
  try {
    const r = await db.execute(sql`
      SELECT id, ticket_id, message_id, mime, bytes, source, created_at
        FROM career_agent.career_ticket_attachments WHERE ticket_id = ${ticketId} ORDER BY created_at ASC, id ASC LIMIT 40
    `);
    return shotViews(ticketId, r.rows as unknown as ShotRow[]);
  } catch (e) {
    console.error(`[tickets] screenshots read failed: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** One screenshot's bytes, only when it belongs to this ticket; null otherwise (or when the storage is not set up). */
export async function shotBytes(ticketId: number, shotId: number): Promise<{ bytes: Buffer; type: string } | null> {
  if (!blobConfigured() || !(await shotsTableThere())) return null;
  const r = await db.execute(sql`
    SELECT blob_name, mime FROM career_agent.career_ticket_attachments WHERE id = ${shotId} AND ticket_id = ${ticketId} LIMIT 1
  `);
  const row = r.rows[0] as { blob_name?: string; mime?: string } | undefined;
  const type = shotType(row?.mime);
  if (!row?.blob_name || !type) return null;
  const bytes = await getBytes(shotsContainer(), row.blob_name);
  return bytes ? { bytes, type } : null;
}

/** How many screenshots each of these tickets has (the list's paperclip); {} when there is no table. */
export async function shotCounts(ticketIds: number[]): Promise<Record<number, number>> {
  if (!ticketIds.length || !(await shotsTableThere())) return {};
  try {
    const r = await db.execute(sql`
      SELECT ticket_id, count(*)::int AS n FROM career_agent.career_ticket_attachments WHERE ticket_id IN ${ticketIds} GROUP BY ticket_id
    `);
    return Object.fromEntries((r.rows as { ticket_id: number; n: number }[]).map((x) => [Number(x.ticket_id), Number(x.n)]));
  } catch {
    return {};
  }
}
