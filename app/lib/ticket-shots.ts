// TICKET-SHOTS (3 Dec 2026, the owner: "on the ticketing side we need to add a screenshot for the ticket and if its
// repeated"). Pure rules for the Tickets pages: the "Repeated" badge words, the ordinal, and the screenshot rows.
// The screenshots live in career-agent's career_ticket_attachments (private blob container; this panel reads only, and
// tolerates the table missing: no screenshots are shown). career-agent app/lib/support/shots.ts writes them.

/** Their Stu categories in the words "N about ..." takes. Anything else reads as "other things". */
const ABOUT: Record<string, string> = {
  account: "their account",
  billing: "billing",
  bug: "something broken",
  sign_in: "signing in",
  whatsapp: "WhatsApp linking",
  data_deletion: "deleting their data",
  human: "wanting a person",
  feature_request: "feature requests",
  campaign_broken: "a broken campaign",
  campaign_changes: "campaign changes",
  website_broken: "the site being broken",
  info_request: "info requests",
};

/** 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
  const v = n % 100;
  const suffix = v >= 11 && v <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] || "th";
  return `${n}${suffix}`;
}

export interface RepeatFacts {
  /** Tickets this person opened before this one (same user id or same email), all sources. */
  earlier: number;
  /** Of those, how many have this ticket's category. */
  earlierSameCategory: number;
  category: string;
}

/** Null when it is their first. Else "3rd ticket from this person, 2 about billing" (the tail only when there are some). */
export function repeatedText(f: RepeatFacts): string | null {
  const earlier = Math.max(0, Math.floor(Number(f.earlier) || 0));
  if (earlier < 1) return null;
  const same = Math.max(0, Math.floor(Number(f.earlierSameCategory) || 0));
  const head = `${ordinal(earlier + 1)} ticket from this person`;
  return same > 0 ? `${head}, ${same} about ${ABOUT[f.category] ?? "other things"}` : head;
}

/** Image types the viewer serves. Anything else is refused (never reflected as a type from the table). */
export const SHOT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;

export function shotType(v: unknown): (typeof SHOT_TYPES)[number] | null {
  return typeof v === "string" && (SHOT_TYPES as readonly string[]).includes(v) ? (v as (typeof SHOT_TYPES)[number]) : null;
}

/** The private container career-agent writes to (TICKET_SHOTS_CONTAINER there too). A valid Azure container name. */
export function shotsContainer(env: NodeJS.ProcessEnv = process.env): string {
  const c = env.TICKET_SHOTS_CONTAINER?.trim();
  return c && /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(c) ? c : "career-agent-ticket-shots";
}

export interface ShotRow {
  id: number;
  ticket_id: number;
  message_id: number | null;
  mime: string;
  bytes: number | null;
  source: string;
  created_at: string;
}

export interface ShotView {
  id: number;
  message_id: number | null;
  /** The admin-only route that streams it (never a blob link). */
  url: string;
  content_type: string;
  filename: string;
  source: string;
  created_at: string;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** Rows as the page's thumbnails: only image types, each with the route that serves it. */
export function shotViews(ticketId: number, rows: readonly ShotRow[]): ShotView[] {
  const out: ShotView[] = [];
  for (const r of rows) {
    const t = shotType(r.mime);
    if (!t) continue;
    out.push({
      id: Number(r.id),
      message_id: r.message_id === null || r.message_id === undefined ? null : Number(r.message_id),
      url: `/api/tickets/${ticketId}/shots/${Number(r.id)}`,
      content_type: t,
      filename: `screenshot-${Number(r.id)}.${EXT[t]}`,
      source: r.source,
      created_at: typeof r.created_at === "string" ? r.created_at : new Date(r.created_at as unknown as Date).toISOString(),
    });
  }
  return out;
}
