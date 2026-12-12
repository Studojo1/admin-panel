// FELLOWSHIP REMINDERS (29 Nov 2026): the database, the sending and the inbox. The rules themselves are in
// fellowship-reminders.ts.
//
// An in-cluster CronJob (k8s/fellowship-reminders-tick.yaml) calls POST /api/fellowship-reminders/tick every two
// minutes. Each tick writes down what is due in fellowship_reminder_log (one row per email, keyed, so nothing is
// sent twice), sends the team's emails at once and at most one fellow email, so fellows' emails go out one at a
// time, 4 to 6 minutes apart. Email goes through Azure Communication Services from pranav@support.studojo.com,
// the address our alert emails use (SPF and DKIM pass). The one exception: a fellow's reply, passed on to the founder,
// goes from studojo@gmail.com, so it lands in their inbox like any mail from the team (7 Dec 2026).
//
// The founder's switch on /fellowship-program/reminders decides everything: Off sends nothing; Test sends every
// email to the test address (the founder's own) with whom it was for in the subject; Live sends for real.
// This switch is separate from EMAILS_PAUSED (29 Oct 2026), which still holds the app's other email: the founder
// ordered these reminders on 29 Nov 2026.
//
// Never twice (12 Dec 2026 audit): every Azure send carries a Repeatability-Request-Id (stable per log row) and
// Repeatability-First-Sent, so a retry inside Azure's 5 minutes is answered for the first try instead of sending
// again; a failed email is tried again at most 3 times (R.nextTry), and one that may have gone is never sent in a new
// window. The switch is read again right before anything goes out, and only rows queued under it are sent.
import tls from "node:tls";
import nodemailer, { type Transporter } from "nodemailer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { db, pool } from "./db.server";
import { emailHtml, planOf, programmeRules } from "./fellowship.server";
import * as R from "./fellowship-reminders";

type Row = Record<string, unknown>;
const rows = async (q: SQL) => (await db.execute(q)).rows as Row[];
const str = (v: unknown) => (v == null || v === "" ? null : String(v));
const iso = (v: unknown) => (v == null ? null : new Date(v as string | Date).toISOString());

export const SENDER = (process.env.FELLOWSHIP_REMINDER_SENDER || "pranav@support.studojo.com").trim();
const LOCK_ID = 74210529;
// Test sends are written down under their own keys ("test:..."), so switching to Live later sends everything for
// real instead of treating what went to the test address as already sent.
const TEST_PREFIX = "test:";
const keyFor = (mode: R.Mode, key: string) => (mode === "test" ? TEST_PREFIX + key : key);

// ---------------------------------------------------------------- tables
let ready: Promise<void> | null = null;
export function ensureReminderTables() {
  return (ready ??= (async () => {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS fellowship_reminder_settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        mode TEXT NOT NULL DEFAULT 'off',
        -- The founder's and Vanshika's addresses, set in the database (this repository is public). Test sends go to
        -- test_to, or to the founder's address when it's empty.
        pranav_email TEXT,
        vanshika_email TEXT,
        test_to TEXT,
        updated_by TEXT,
        updated_at TIMESTAMPTZ,
        last_tick_at TIMESTAMPTZ,
        last_inbox_at TIMESTAMPTZ,
        last_inbox_error TEXT
      )
    `);
    await db.execute(sql`INSERT INTO fellowship_reminder_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    // Nothing goes out before this moment, whatever the switch says (the founder, 1 Dec 2026: "don't send today, from tomorrow").
    await db.execute(sql`ALTER TABLE fellowship_reminder_settings ADD COLUMN IF NOT EXISTS start_at TIMESTAMPTZ`);
    // Fellows left out of reminders on the founder's request (8 Dec 2026), by ugc_creators id.
    await db.execute(sql`ALTER TABLE fellowship_reminder_settings ADD COLUMN IF NOT EXISTS skip_ids INTEGER[] NOT NULL DEFAULT '{}'`);
    // Fellows left out only until a day (inclusive, India time), by ugc_creators id: {"12": "2026-12-13"}.
    await db.execute(sql`ALTER TABLE fellowship_reminder_settings ADD COLUMN IF NOT EXISTS skip_until JSONB NOT NULL DEFAULT '{}'`);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS fellowship_reminder_log (
        id SERIAL PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        audience TEXT NOT NULL,
        to_name TEXT,
        to_email TEXT,
        sent_to TEXT,
        creator_id INTEGER,
        post_id INTEGER,
        subject TEXT,
        body TEXT,
        status TEXT NOT NULL,
        mode TEXT,
        scheduled_for TIMESTAMPTZ,
        sent_at TIMESTAMPTZ,
        attempts INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        meta JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_fellowship_reminder_queue ON fellowship_reminder_log (status, scheduled_for)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_fellowship_reminder_created ON fellowship_reminder_log (created_at DESC)`);
    // Retries (12 Dec 2026): when the current window of tries began (Azure's repeatable requests), whether an earlier
    // try got no answer (so it may have gone), and where a team email's reply goes, so a retry is the same email.
    await db.execute(sql`ALTER TABLE fellowship_reminder_log ADD COLUMN IF NOT EXISTS first_try_at TIMESTAMPTZ`);
    await db.execute(sql`ALTER TABLE fellowship_reminder_log ADD COLUMN IF NOT EXISTS unsure BOOLEAN NOT NULL DEFAULT false`);
    await db.execute(sql`ALTER TABLE fellowship_reminder_log ADD COLUMN IF NOT EXISTS reply_to TEXT`);
    // When a new fellow's onboarding email went (1 Dec 2026): set by whoever sends it; the daily nudges start the next day.
    await db.execute(sql`ALTER TABLE ugc_creators ADD COLUMN IF NOT EXISTS onboarding_mail_at TIMESTAMPTZ`);
  })().catch((e) => { ready = null; throw e; }));
}

// ---------------------------------------------------------------- settings
export interface Settings {
  mode: R.Mode; testTo: string; team: R.Team | null; startAt: string | null; updatedBy: string | null; updatedAt: string | null;
  lastTickAt: string | null; lastInboxAt: string | null; lastInboxError: string | null;
}
export async function settings(): Promise<Settings> {
  await ensureReminderTables();
  const r = (await rows(sql`SELECT * FROM fellowship_reminder_settings WHERE id = 1`))[0] ?? {};
  const mode = r.mode === "test" || r.mode === "live" ? r.mode : "off";
  const pranav = str(r.pranav_email)?.trim(), vanshika = str(r.vanshika_email)?.trim();
  return {
    mode, team: pranav && vanshika ? R.teamOf(pranav, vanshika) : null, startAt: iso(r.start_at), testTo: String(r.test_to || pranav || ""), updatedBy: str(r.updated_by), updatedAt: iso(r.updated_at),
    lastTickAt: iso(r.last_tick_at), lastInboxAt: iso(r.last_inbox_at), lastInboxError: str(r.last_inbox_error),
  };
}
/** The switch as it is now (a tick reads it once at the start; sending reads it again right before each email). */
async function currentMode(): Promise<R.Mode> {
  const r = (await rows(sql`SELECT mode FROM fellowship_reminder_settings WHERE id = 1`))[0];
  return r?.mode === "test" || r?.mode === "live" ? r.mode : "off";
}
export async function setMode(mode: unknown, by: string) {
  if (mode !== "off" && mode !== "test" && mode !== "live") throw new Error("Mode must be off, test or live.");
  await ensureReminderTables();
  if (mode !== "off" && !(await settings()).team) throw new Error("Your and Vanshika's email addresses aren't set yet, so nothing can be sent.");
  await db.execute(sql`UPDATE fellowship_reminder_settings SET mode = ${mode}, updated_by = ${by}, updated_at = now() WHERE id = 1`);
  // Emails queued in Test never go out in Live (and the other way round): switching drops what's waiting, fellow emails
  // and team retries alike. A tick already running sends only rows queued under its mode, after reading it again.
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', error = ${`Dropped when the switch was set to ${mode}`} WHERE status = 'queued'`);
}

// ---------------------------------------------------------------- what a tick sees
/**
 * The days a post was missed, from the moves the queue wrote down (fellowship-queue.ts): a move "missed", or an
 * older one with no reason whose day had already passed. Moves for any other reason aren't misses: "paused" (the
 * fellow was left out that day), "waiting" (their own version waited for the team), "pushed", "studojo first".
 */
function missedFrom(moved: unknown): string[] {
  if (!Array.isArray(moved)) return [];
  const out: string[] = [];
  for (const m of moved as { from?: unknown; at?: unknown; why?: unknown }[]) {
    const from = typeof m?.from === "string" ? m.from : "";
    const at = typeof m?.at === "string" ? Date.parse(m.at) : NaN;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) continue;
    if (m.why === "missed" || (m.why == null && Number.isFinite(at) && from < R.ist(new Date(at)).date)) out.push(from);
  }
  return [...new Set(out)];
}
export async function loadSnapshot(now = new Date(), team?: R.Team | null, mode?: R.Mode): Promise<R.Snapshot> {
  await ensureReminderTables();
  const st0 = team === undefined || mode === undefined ? await settings() : null;
  const who = team ?? st0?.team ?? R.teamOf("", "");
  const testing = (mode ?? st0?.mode) === "test";
  const rules = await programmeRules();
  const today = R.ist(now).date;
  const from = R.addDays(today, -10), to = R.addDays(today, 14);
  const fellows: R.FellowRow[] = (await rows(sql`
    SELECT c.id, c.full_name, c.email, c.whatsapp, c.slug, c.friend, c.plan, c.onboarding_mail_at,
      c.id = ANY(COALESCE((SELECT skip_ids FROM fellowship_reminder_settings WHERE id = 1), '{}')) AS skip,
      (SELECT skip_until ->> c.id::text FROM fellowship_reminder_settings WHERE id = 1) AS skip_until,
      (SELECT min(s.created_at) FROM ugc_creator_stories s WHERE s.creator_id = c.id) AS talked_at,
      (SELECT max(s.created_at) FROM ugc_creator_stories s WHERE s.creator_id = c.id) AS last_story_at,
      (SELECT count(*) FROM ugc_creator_stories s WHERE s.creator_id = c.id) AS stories,
      GREATEST((SELECT max(p.created_at) FROM ugc_creator_posts p WHERE p.creator_id = c.id), (SELECT max(d.created_at) FROM ugc_creator_drafts d WHERE d.creator_id = c.id)) AS last_written_at,
      (SELECT array_agg(to_char(a.uploaded_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')) FROM ugc_creator_analytics a WHERE a.creator_id = c.id AND a.uploaded_at > now() - interval '45 days') AS uploads
    FROM ugc_creators c WHERE c.status = 'active' ORDER BY c.full_name
  `)).map((r) => ({
    id: Number(r.id), name: String(r.full_name ?? "").trim(), email: str(r.email)?.trim() || null, whatsapp: str(r.whatsapp), slug: str(r.slug),
    friend: r.friend === true || r.friend === "t" || r.friend === "true", skip: r.skip === true || r.skip === "t" || r.skip === "true" || (/^\d{4}-\d{2}-\d{2}$/.test(String(r.skip_until ?? "")) && String(r.skip_until) >= today),
    skipUntil: /^\d{4}-\d{2}-\d{2}$/.test(String(r.skip_until ?? "")) && String(r.skip_until) >= today ? String(r.skip_until) : null, postsPerWeek: planOf(r.plan)?.postsPerWeek ?? rules.postsPerWeek,
    pausedThrough: /^\d{4}-\d{2}-\d{2}$/.test(String(r.skip_until ?? "")) ? String(r.skip_until) : null,
    onboardingMailAt: iso(r.onboarding_mail_at), talkedAt: iso(r.talked_at), lastStoryAt: iso(r.last_story_at), stories: Number(r.stories ?? 0), lastWrittenAt: iso(r.last_written_at),
    uploads: Array.isArray(r.uploads) ? (r.uploads as unknown[]).map(String) : [],
  }));
  const posts: R.PostRow[] = (await rows(sql`
    SELECT p.id, p.creator_id, p.title, p.kind, to_char(p.due_date, 'YYYY-MM-DD') AS due, p.status, p.post_url, p.rewrite_body, p.rewrite_at,
      p.posted_at, p.impressions, p.review->'moved' AS moved, p.created_at
    FROM ugc_creator_posts p JOIN ugc_creators c ON c.id = p.creator_id
    WHERE c.status = 'active' AND ((p.due_date BETWEEN ${from}::date AND ${to}::date) OR (p.planned_due BETWEEN ${from}::date AND ${to}::date)
      OR p.rewrite_body IS NOT NULL OR (p.status = 'posted' AND p.posted_at > now() - interval '35 days'))
  `)).map((r) => ({
    id: Number(r.id), creatorId: Number(r.creator_id), title: String(r.title ?? ""), due: String(r.due), status: String(r.status),
    postUrl: str(r.post_url), rewriteBody: str(r.rewrite_body), rewriteAt: iso(r.rewrite_at),
    kind: str(r.kind) ?? "personal", postedAt: iso(r.posted_at), impressions: r.impressions == null ? null : Number(r.impressions), missedFrom: missedFrom(r.moved), createdAt: iso(r.created_at),
  }));
  const drafts: R.DraftRow[] = (await rows(sql`
    SELECT d.id, d.creator_id, d.title, to_char(d.due_date, 'YYYY-MM-DD') AS due, d.status, d.created_at
    FROM ugc_creator_drafts d JOIN ugc_creators c ON c.id = d.creator_id
    WHERE c.status = 'active' AND d.due_date BETWEEN ${R.addDays(today, -1)}::date AND ${to}::date
  `)).map((r) => ({ id: Number(r.id), creatorId: Number(r.creator_id), title: String(r.title ?? ""), due: String(r.due), status: String(r.status), createdAt: iso(r.created_at) }));
  // 42 days: the numbers alert looks back 4 weeks (R.numbersTwice), so what it already told must still be here (12 Dec
  // 2026 audit: with 21 days a week could be told twice). A warning waiting to go brings its text, to ride in that
  // day's email.
  const log: R.LogRow[] = (await rows(sql`
    SELECT key, kind, status, creator_id, scheduled_for, sent_at, created_at, meta,
      CASE WHEN kind = 'fellow-warning' AND status IN ('queued', 'sending') THEN subject END AS subject,
      CASE WHEN kind = 'fellow-warning' AND status IN ('queued', 'sending') THEN body END AS body
    FROM fellowship_reminder_log
    WHERE created_at > now() - interval '42 days' OR status IN ('queued', 'sending', 'received') OR kind = 'approval'
  `)).filter((r) => String(r.key).startsWith(TEST_PREFIX) === testing).map((r) => ({
    key: String(r.key).slice(testing ? TEST_PREFIX.length : 0), kind: r.kind as R.Kind, status: String(r.status), creatorId: r.creator_id == null ? null : Number(r.creator_id),
    scheduledFor: iso(r.scheduled_for), sentAt: iso(r.sent_at), createdAt: iso(r.created_at)!, meta: (r.meta as Record<string, unknown>) ?? null,
    subject: str(r.subject), body: str(r.body),
  }));
  const stories: R.StoryRow[] = (await rows(sql`
    SELECT s.id, s.creator_id, s.created_at, left(s.prompt, 300) AS prompt, left(s.text, 600) AS text FROM ugc_creator_stories s JOIN ugc_creators c ON c.id = s.creator_id
    WHERE c.status = 'active' AND s.created_at > now() - interval '7 days'
  `)).map((r) => ({ id: Number(r.id), creatorId: Number(r.creator_id), at: iso(r.created_at)!, prompt: str(r.prompt), text: String(r.text ?? "") }));
  return { now, team: who, postingDays: rules.postingDays, fellows, posts, drafts, log, stories };
}

// ---------------------------------------------------------------- sending (Azure Communication Services, REST)
function acsConfig() {
  const cs = process.env.ACS_CONNECTION_STRING ?? "";
  const endpoint = cs.match(/endpoint=([^;]+)/i)?.[1]?.trim();
  const key = cs.match(/accesskey=([^;]+)/i)?.[1]?.trim();
  return endpoint && key ? { endpoint: endpoint.replace(/\/?$/, "/"), key } : null;
}
export const sendingReady = () => acsConfig() !== null;

/** Azure's repeatable request: the same id and first-sent on every try of one email, so it never goes twice. */
export interface Repeat { id: string; firstSent: Date }
/** One email through ACS's REST API, signed with the access key (HMAC-SHA256). */
export async function sendAcs(to: { name: string; email: string }, email: R.Email, replyTo: string, rep: Repeat): Promise<{ ok: true } | { ok: false; error: string; fail: R.SendFail }> {
  const c = acsConfig();
  if (!c) return { ok: false, error: "ACS_CONNECTION_STRING is not set on the admin panel", fail: "down" };
  // The full address, never a relative "emails:send" against the endpoint: "emails:" would read as a URL scheme.
  const url = new URL(`${c.endpoint}emails:send?api-version=2023-03-31`);
  const body = JSON.stringify({
    senderAddress: SENDER,
    recipients: { to: [{ address: to.email, displayName: to.name }] },
    content: { subject: email.subject, plainText: email.text, html: emailHtml(email.text) },
    replyTo: [{ address: replyTo }],
    userEngagementTrackingDisabled: true,
  });
  const date = new Date().toUTCString();
  const hash = createHash("sha256").update(body, "utf8").digest("base64");
  const signature = createHmac("sha256", Buffer.from(c.key, "base64")).update(`POST\n${url.pathname}${url.search}\n${date};${url.host};${hash}`, "utf8").digest("base64");
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "x-ms-date": date, "x-ms-content-sha256": hash, Authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`,
        "repeatability-request-id": rep.id, "repeatability-first-sent": rep.firstSent.toUTCString(),
      },
      body,
      signal: AbortSignal.timeout(20000),
    });
    const outcome = R.sendOutcome(res.status);
    if (outcome === "ok") return { ok: true };
    return { ok: false, fail: outcome, error: `Azure email answered ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}` };
  } catch (e) {
    const err = e as Error & { code?: string; cause?: { code?: string } };
    const code = err.cause?.code ?? err.code ?? null;
    return { ok: false, fail: R.noAnswer(code), error: `Azure email unreachable: ${err.message}${code ? ` (${code})` : ""}` };
  }
}

/** A fellow's reply, passed on to the founder from studojo@gmail.com (a handful a week; reminders never go this way). */
let gmail: Transporter | null = null;
async function sendGmail(to: { name: string; email: string }, email: R.Email, replyTo: string, fromName: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = (process.env.STUDOJO_GMAIL_USER || R.INBOX).trim();
  const pass = (process.env.STUDOJO_GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  if (!pass) return { ok: false, error: "STUDOJO_GMAIL_APP_PASSWORD is not set" };
  gmail ??= nodemailer.createTransport({ host: "smtp.gmail.com", port: 587, secure: false, requireTLS: true, auth: { user, pass }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 });
  try {
    await gmail.sendMail({ from: { name: fromName.replace(/[<>"\r\n]/g, ""), address: user }, to: { name: to.name, address: to.email }, replyTo, subject: email.subject, text: email.text, html: emailHtml(email.text) });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Gmail: ${(e as Error).message}` };
  }
}

/**
 * Live sends. Preview (the switch's middle setting, mode "test") sends nothing at all, not even to the founder (2 Dec
 * 2026: "don't spam my mail"): the email is only written down, and the page shows it as "Would have gone".
 */
interface Delivery { ok: boolean; preview?: boolean; aborted?: boolean; error?: string; fail?: R.SendFail; sentTo: string | null }
async function deliver(st: Settings, to: R.Person, email: R.Email, replyTo: string, rep: Repeat, viaGmail?: string): Promise<Delivery> {
  if (st.mode === "test") return { ok: true, preview: true, sentTo: null };
  // The switch may have moved since this tick read it (12 Dec 2026 audit): read again right before anything goes out.
  const mode = await currentMode();
  if (mode !== st.mode) return { ok: false, aborted: true, error: `Not sent: the switch was set to ${mode === "test" ? "Preview" : mode === "off" ? "Off" : "Live"} before it went`, sentTo: null };
  // A fellow's reply goes to the founder from studojo@gmail.com; if Gmail fails, through Azure, so it is never lost.
  const g = viaGmail ? await sendGmail(to, email, replyTo, viaGmail) : null;
  if (g?.ok) return { ok: true, sentTo: to.email };
  const r = await sendAcs(to, email, replyTo, rep);
  return r.ok ? { ok: true, sentTo: to.email } : { ok: false, error: r.error, fail: r.fail, sentTo: to.email };
}
/** The repeatable-request id and first-sent time of a log row's current window of tries. */
const repeatOf = (storedKey: string, id: number, firstTryAt: unknown): Repeat => ({ id: R.repeatId(`${storedKey}#${id}`), firstSent: firstTryAt ? new Date(firstTryAt as string) : new Date() });
const statusOf = (r: { ok: boolean; preview?: boolean }) => (r.preview ? "preview" : r.ok ? "sent" : "failed");
const replyToFor = (kind: R.Kind) => (kind === "daily-report" || kind === "reply-ack" ? R.INBOX : R.TEAM_REPLY_TO);

// ---------------------------------------------------------------- the inbox (the founder's "send reminder")
/** A small IMAP client: enough to log in, search Gmail and fetch a message's headers and text. */
class Imap {
  private sock: tls.TLSSocket | null = null;
  private buf = Buffer.alloc(0);
  private n = 0;
  private wake: (() => void) | null = null;
  private failed: Error | null = null;
  private lastData = 0;

  async open(host: string) {
    this.sock = tls.connect({ host, port: 993, servername: host });
    this.sock.on("data", (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); this.lastData = Date.now(); this.wake?.(); });
    this.sock.on("error", (e) => { this.failed = e; this.wake?.(); });
    this.sock.on("close", () => { this.failed ??= new Error("The mail server closed the connection"); this.wake?.(); });
    await this.read((b) => { const i = b.indexOf("\r\n"); return i < 0 ? null : i + 2; });
  }
  /** Waits for `done` to find a whole answer: gives up after 20 s with nothing new, or `limitMs` in all. */
  private async read(done: (b: Buffer) => number | null, limitMs = 60000) {
    const start = Date.now();
    this.lastData = Math.max(this.lastData, start);
    for (;;) {
      const used = done(this.buf);
      if (used != null) { this.buf = this.buf.subarray(used); return; }
      if (this.failed) throw this.failed;
      if (Date.now() - this.lastData > 20000) throw new Error("The mail server didn't answer in time");
      if (Date.now() - start > limitMs) throw new Error("The mail server took too long");
      await new Promise<void>((r) => { this.wake = r; setTimeout(r, 1000); });
      this.wake = null;
    }
  }
  /** Runs one command; returns its untagged lines and any literals ({n} blocks), each with the line that named it. */
  async run(cmd: string, limitMs = 60000) {
    const tag = `a${++this.n}`;
    this.sock!.write(`${tag} ${cmd}\r\n`);
    let out: { status: string; lines: string[]; literals: { label: string; data: Buffer }[] } | null = null;
    await this.read((b) => {
      const lines: string[] = [], literals: { label: string; data: Buffer }[] = [];
      let p = 0, cur = "";
      for (;;) {
        const i = b.indexOf("\r\n", p);
        if (i < 0) return null;
        const line = b.subarray(p, i).toString("latin1");
        const lit = line.match(/\{(\d+)\}$/);
        if (lit) {
          const len = Number(lit[1]);
          if (b.length < i + 2 + len) return null;
          literals.push({ label: line, data: Buffer.from(b.subarray(i + 2, i + 2 + len)) });
          cur += line; p = i + 2 + len; continue;
        }
        cur += line; p = i + 2;
        if (cur.startsWith(`${tag} `)) { out = { status: cur.slice(tag.length + 1), lines, literals }; return p; }
        lines.push(cur); cur = "";
      }
    }, limitMs);
    const r = out!;
    if (!/^OK\b/i.test(r.status)) throw new Error(`The mail server refused ${cmd.split(" ")[0]}: ${r.status.slice(0, 120)}`);
    return r;
  }
  close() { try { this.sock?.end(); } catch { /* closed already */ } }
}
const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * The two inboxes fellows write to: studojo@gmail.com (where every reminder now replies) and info@studojo.com (where
 * older emails replied, and where fellows write on their own). info@ is read once its app password is set.
 */
const INBOXES = {
  gmail: { user: () => (process.env.STUDOJO_GMAIL_USER || R.INBOX).trim(), pass: () => (process.env.STUDOJO_GMAIL_APP_PASSWORD || "").replace(/\s+/g, ""), env: "STUDOJO_GMAIL_APP_PASSWORD" },
  info: { user: () => (process.env.INFO_GMAIL_USER || R.TEAM_REPLY_TO).trim(), pass: () => (process.env.INFO_GMAIL_APP_PASSWORD || "").replace(/\s+/g, ""), env: "INFO_GMAIL_APP_PASSWORD" },
} as const;
const infoReady = () => Boolean(INBOXES.info.pass());
type Mail = { uid: string; raw: string; floor?: string };
/** Caps on what's read of one message: its headers, and the start of its text. Attachments are never fetched whole. */
const MAX_HEADER = 64 * 1024, MAX_TEXT = 256 * 1024;
/** The longest one inbox is read for in one check. */
const INBOX_MS = 90000;
/**
 * Messages in one inbox matching a Gmail search (the founder's replies to the report, fellows' replies), the newest
 * 20. Each message's headers and the start of its text only (12 Dec 2026 audit: one huge message could stall the
 * read): if one can't be read, what came before it is kept and the error said. Throws only if the inbox can't be opened.
 */
async function fetchMail(search: string, box: keyof typeof INBOXES = "gmail"): Promise<{ mails: Mail[]; error: string | null }> {
  const user = INBOXES[box].user();
  const pass = INBOXES[box].pass();
  if (!pass) throw new Error(`${INBOXES[box].env} is not set`);
  const c = new Imap();
  const until = Date.now() + INBOX_MS;
  try {
    await c.open("imap.gmail.com");
    await c.run(`LOGIN ${quote(user)} ${quote(pass)}`);
    await c.run("SELECT INBOX");
    const found = await c.run(`UID SEARCH X-GM-RAW ${quote(search)}`);
    const uids = found.lines.flatMap((l) => (l.startsWith("* SEARCH") ? l.slice(8).trim().split(/\s+/).filter(Boolean) : []));
    const out: Mail[] = [];
    let error: string | null = null;
    for (const uid of uids.slice(-20)) {
      const left = until - Date.now();
      if (left < 5000) { error = "Stopped early: the mail server was slow"; break; }
      try {
        const f = await c.run(`UID FETCH ${uid} (BODY.PEEK[HEADER]<0.${MAX_HEADER}> BODY.PEEK[TEXT]<0.${MAX_TEXT}>)`, Math.min(left, 30000));
        const head = f.literals.find((l) => /BODY\[HEADER\]/i.test(l.label))?.data;
        const text = f.literals.find((l) => /BODY\[TEXT\]/i.test(l.label))?.data;
        if (head) out.push({ uid, raw: `${head.toString("utf8").replace(/(\r?\n)+$/, "")}\r\n\r\n${text?.toString("utf8") ?? ""}` });
      } catch (e) {
        // The connection may be half-way through an answer: stop here, keep what was read.
        error = `Message ${uid}: ${(e as Error).message}`;
        break;
      }
    }
    if (!error) await c.run("LOGOUT", 10000).catch(() => undefined);
    return { mails: out, error };
  } finally {
    c.close();
  }
}

/**
 * Reads the inboxes, at most every 5 minutes and only while something waits on it: the founder's replies to a report
 * from the last 3 days, and messages from any fellow (replyWatch). Each inbox on its own: one that fails (a changed
 * password, a slow server) never stops the other (12 Dec 2026 audit). True when something new came in.
 */
async function checkInbox(st: Settings, snap: R.Snapshot, now: Date): Promise<boolean> {
  const recent = snap.log.some((l) => l.kind === "daily-report" && l.status === "sent" && l.sentAt && now.getTime() - Date.parse(l.sentAt) < 3 * 86400000);
  const watch = R.replyWatch(snap);
  if ((!recent && !watch.length) || (st.lastInboxAt && now.getTime() - Date.parse(st.lastInboxAt) < 5 * 60000)) return false;
  await db.execute(sql`UPDATE fellowship_reminder_settings SET last_inbox_at = now() WHERE id = 1`);
  const errors: string[] = [];
  const read = async (label: string, search: string, box: keyof typeof INBOXES = "gmail") => {
    try {
      const r = await fetchMail(search, box);
      if (r.error) errors.push(`${label}: ${r.error}`);
      return r.mails;
    } catch (e) {
      errors.push(`${label}: ${(e as Error).message}`);
      return [];
    }
  };
  const reports = recent ? await read("studojo@gmail.com (your replies)", `from:${snap.team.pranav.email} subject:"${R.REPORT_SUBJECT}" newer_than:3d`) : [];
  const fellows: Mail[] = [];
  if (watch.length) {
    const q = `from:(${watch.map((w) => w.email).join(" OR ")}) newer_than:14d`;
    fellows.push(...(await read("studojo@gmail.com", q)));
    // info@studojo.com: only from REPLIES_FROM on (what came before was passed on by hand).
    if (infoReady()) fellows.push(...(await read("info@studojo.com", q, "info")).map((m) => ({ ...m, uid: `info-${m.uid}`, floor: R.REPLIES_FROM })));
  }
  await db.execute(sql`UPDATE fellowship_reminder_settings SET last_inbox_error = ${errors.length ? errors.join(" | ").slice(0, 300) : null} WHERE id = 1`);
  const today = R.ist(now).date;
  const seen = async (key: string) => (await rows(sql`SELECT 1 FROM fellowship_reminder_log WHERE key = ${keyFor(st.mode, key)}`)).length > 0;
  const idOf = (parsed: ReturnType<typeof R.parseMessage>, uid: string) => (parsed.headers["message-id"] || `uid-${uid}`).replace(/[<>\s]/g, "");
  let news = false;

  for (const m of reports) {
    const parsed = R.parseMessage(m.raw);
    const id = idOf(parsed, m.uid);
    const key = `reply:${id}`;
    if (await seen(key)) continue;
    // The founder's own address exactly, and a reply a person wrote (an out-of-office is neither a yes nor a no).
    if (R.addressOf(parsed.headers.from) !== snap.team.pranav.email.trim().toLowerCase() || R.isAutoReply(parsed.headers)) continue;
    const reportDate = R.reportDateOf(parsed.headers.subject ?? "", today);
    const text = R.replyText(parsed.text).slice(0, 500);
    if (!reportDate || !R.asksForReminder(text)) {
      await db.execute(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, status, mode, error, meta)
        VALUES (${keyFor(st.mode, key)}, 'reminder-request', 'team', ${snap.team.pranav.name}, ${snap.team.pranav.email}, 'ignored', ${st.mode}, ${reportDate ? "Not a request to send reminders" : "Not a reply to a posting report"}, ${JSON.stringify({ text, reportDate })}::jsonb)
        ON CONFLICT (key) DO NOTHING`);
      continue;
    }
    // Only the fellows actually emailed (now, or with tomorrow's email), and the confirmation says who isn't and why.
    const t = R.reminderTargets(snap, reportDate);
    const inserted = await rows(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, status, mode, meta)
      VALUES (${keyFor(st.mode, key)}, 'reminder-request', 'team', ${snap.team.pranav.name}, ${snap.team.pranav.email}, 'received', ${st.mode}, ${JSON.stringify({ text, reportDate, creatorIds: [...t.send, ...t.tomorrow].map((f) => f.id) })}::jsonb)
      ON CONFLICT (key) DO NOTHING RETURNING id`);
    if (!inserted.length) continue;
    news = true;
    await sendTeam(st, { key: `reply-ack:${id}`, kind: "reply-ack", audience: "team", to: snap.team.pranav, email: R.composeReplyAck(reportDate, t) });
  }

  // A fellow wrote to either inbox: the founder gets it at once, labelled by the email of ours it answers. Any email
  // from a fellow still onboarding stops their onboarding emails; only a reply to the out-of-stories email (or a post
  // email that carried its line) stops those (R.replyStops).
  const testing = st.mode === "test";
  const sent = fellows.length ? (await rows(sql`
    SELECT key, kind, creator_id, subject, sent_at, meta FROM fellowship_reminder_log
    WHERE audience = 'fellows' AND status IN ('sent', 'preview') AND sent_at > now() - interval '30 days'
  `)).filter((r) => String(r.key).startsWith(TEST_PREFIX) === testing).map((r) => ({
    creatorId: Number(r.creator_id),
    mail: { key: String(r.key), kind: r.kind as R.Kind, subject: str(r.subject), sentAt: iso(r.sent_at)!, carried: Array.isArray((r.meta as Row | null)?.carried) ? ((r.meta as Row).carried as R.Kind[]) : [] } as R.SentMail,
  })) : [];
  for (const m of fellows) {
    const parsed = R.parseMessage(m.raw);
    const from = R.addressOf(parsed.headers.from);
    const w = watch.find((x) => x.email.trim().toLowerCase() === from);
    const sentAt = Date.parse(parsed.headers.date ?? "");
    if (!w || (Number.isFinite(sentAt) && (sentAt < Date.parse(w.since) || (m.floor && sentAt < Date.parse(m.floor))))) continue;
    if (R.isAutoReply(parsed.headers)) continue;
    const id = idOf(parsed, m.uid);
    const key = `onboard-reply:${id}`;
    if (await seen(key)) continue;
    const text = R.replyText(parsed.text).slice(0, 2000);
    const answered = R.repliedTo(parsed.headers.subject, sent.filter((x) => x.creatorId === w.id).map((x) => x.mail), sentAt);
    const which = R.replyWhich(answered);
    const stops = R.replyStops(w, answered);
    // An "onboard-reply" row is what stops a sequence (R.onboarding, R.refill); meta.which says which one.
    const replyKind: R.Kind = stops ? "onboard-reply" : "fellow-reply";
    const inserted = await rows(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, subject, status, mode, meta)
      VALUES (${keyFor(st.mode, key)}, ${replyKind}, 'team', ${w.name}, ${w.email}, ${w.id}, ${parsed.headers.subject ?? null}, 'received', ${st.mode}, ${JSON.stringify({ text, which: stops ?? which, label: which, answered: answered?.key ?? null })}::jsonb)
      ON CONFLICT (key) DO NOTHING RETURNING id`);
    if (!inserted.length) continue;
    news = true;
    await sendTeam(st, { key: `onboard-alert:${id}`, kind: "onboard-alert", audience: "team", to: snap.team.pranav, creatorId: w.id, email: R.composeOnboardAlert(w, text, which, parsed.headers.subject, stops), replyTo: w.email }, `${w.name} via Studojo`);
    // Anything of that sequence still waiting to go to them today is dropped.
    if (stops) await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', error = 'They replied' WHERE kind = ${`${stops}-nudge`} AND creator_id = ${w.id} AND status = 'queued'`);
  }
  return news;
}

// ---------------------------------------------------------------- the tick
/** A team email planned this tick: written down (claimed) and sent at once. */
async function sendTeam(st: Settings, p: R.Planned, viaGmail?: string) {
  const replyTo = p.replyTo ?? replyToFor(p.kind);
  const claimed = await rows(sql`
    INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, post_id, subject, body, status, mode, error, meta, reply_to, first_try_at, attempts)
    VALUES (${keyFor(st.mode, p.key)}, ${p.kind}, 'team', ${p.to.name}, ${p.to.email}, ${p.creatorId ?? null}, ${p.postId ?? null}, ${p.email?.subject ?? null}, ${p.email?.text ?? null},
      ${p.skip || !p.email ? "skipped" : "sending"}, ${st.mode}, ${p.skip ?? null}, ${p.meta ? JSON.stringify(p.meta) : null}::jsonb, ${replyTo}, ${p.skip || !p.email ? null : new Date()}, ${p.skip || !p.email ? 0 : 1})
    ON CONFLICT (key) DO NOTHING RETURNING id, key, first_try_at
  `);
  if (!claimed.length || p.skip || !p.email) return claimed.length ? "skipped" : null;
  const c = claimed[0];
  return tryTeam(st, { id: Number(c.id), storedKey: String(c.key), to: p.to, email: p.email, replyTo, attempts: 1, firstTryAt: c.first_try_at, unsure: false }, viaGmail);
}
/** One try of a team email; on failure, a later try (R.nextTry) or "failed". Never sent twice. */
async function tryTeam(st: Settings, t: { id: number; storedKey: string; to: R.Person; email: R.Email; replyTo: string; attempts: number; firstTryAt: unknown; unsure: boolean }, viaGmail?: string) {
  const rep = repeatOf(t.storedKey, t.id, t.firstTryAt);
  const r = await deliver(st, t.to, t.email, t.replyTo, rep, viaGmail);
  if (r.aborted) {
    // Claimed under the old setting: freed, so it can go under the new one if it's still due.
    await db.execute(sql`DELETE FROM fellowship_reminder_log WHERE id = ${t.id} AND status = 'sending'`);
    return "switched";
  }
  if (r.ok) {
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = ${statusOf(r)}, sent_to = ${r.sentTo}, sent_at = ${new Date()}, attempts = ${t.attempts}, error = NULL, unsure = false WHERE id = ${t.id}`);
    return statusOf(r);
  }
  const next = R.nextTry({ attempts: t.attempts, firstTryAt: rep.firstSent, unsure: t.unsure, fail: r.fail ?? "unsure", now: new Date() });
  if ("giveUp" in next) {
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'failed', sent_to = ${r.sentTo}, attempts = ${t.attempts}, unsure = ${t.unsure || r.fail === "unsure"}, error = ${`${r.error ?? "Not sent"} (${next.giveUp})`} WHERE id = ${t.id}`);
    return "failed";
  }
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'queued', scheduled_for = ${next.retryAt}, attempts = ${t.attempts}, unsure = ${next.unsure},
    first_try_at = ${next.freshWindow ? null : rep.firstSent}, error = ${`${r.error ?? "Not sent"} (trying again at ${R.timeLabel(next.retryAt)})`} WHERE id = ${t.id}`);
  return "retrying";
}
/** Team emails waiting for another try (queued under the current switch only), a few a tick. */
async function retryTeam(st: Settings, now: Date) {
  let n = 0;
  for (; n < 5; n++) {
    const t = (await rows(sql`
      UPDATE fellowship_reminder_log SET status = 'sending', attempts = attempts + 1, first_try_at = COALESCE(first_try_at, ${now})
      WHERE id = (SELECT id FROM fellowship_reminder_log WHERE audience = 'team' AND status = 'queued' AND mode = ${st.mode} AND scheduled_for <= ${now} ORDER BY scheduled_for, id LIMIT 1)
        AND status = 'queued'
      RETURNING id, key, kind, to_name, to_email, subject, body, reply_to, attempts, first_try_at, unsure
    `))[0];
    if (!t) break;
    await tryTeam(st, {
      id: Number(t.id), storedKey: String(t.key), to: { key: "team", name: String(t.to_name ?? ""), email: String(t.to_email ?? "") },
      email: { subject: String(t.subject ?? ""), text: String(t.body ?? "") }, replyTo: str(t.reply_to) ?? replyToFor(t.kind as R.Kind),
      attempts: Number(t.attempts), firstTryAt: t.first_try_at, unsure: t.unsure === true,
    });
  }
  return n;
}

/**
 * Something a fellow email carried, written down as done ("merged"), so it isn't planned on its own: a row still
 * queued for it becomes merged too, so it never goes as a second email that day.
 */
async function markMerged(st: Settings, key: string, kind: R.Kind, to: R.Person, creatorId: number, why: string, meta?: Record<string, unknown>) {
  await db.execute(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, status, mode, error, meta, sent_at)
    VALUES (${keyFor(st.mode, key)}, ${kind}, 'fellows', ${to.name}, ${to.email}, ${creatorId}, 'merged', ${st.mode}, ${why}, ${meta ? JSON.stringify(meta) : null}::jsonb, ${new Date()})
    ON CONFLICT (key) DO UPDATE SET status = 'merged', error = EXCLUDED.error, sent_at = EXCLUDED.sent_at
    WHERE fellowship_reminder_log.status = 'queued'`);
}

/** The next fellow email whose time has come, if the last one went out at least 4 minutes ago. */
async function sendNextFellow(st: Settings, now: Date) {
  const { date: today, minutes } = R.ist(now);
  // Nothing to fellows late in the evening; anything still queued from an earlier day is dropped.
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', error = 'Its day passed before it went out'
    WHERE audience = 'fellows' AND status = 'queued' AND scheduled_for < ${R.istAt(today, 0)}`);
  if (minutes >= R.FELLOW_UNTIL) return "evening";
  const last = (await rows(sql`SELECT max(sent_at) AS t FROM fellowship_reminder_log WHERE audience = 'fellows' AND status IN ('sent', 'sending', 'preview')`))[0]?.t;
  if (last && now.getTime() - new Date(last as string).getTime() < R.GAP.min * 60000) return "spacing";
  // Only rows queued under the switch as it is (12 Dec 2026 audit: a tick that read the old setting).
  const next = (await rows(sql`
    UPDATE fellowship_reminder_log SET status = 'sending', attempts = attempts + 1, sent_at = ${now}, first_try_at = COALESCE(first_try_at, ${now})
    WHERE id = (SELECT id FROM fellowship_reminder_log WHERE audience = 'fellows' AND status = 'queued' AND mode = ${st.mode} AND scheduled_for <= ${now} ORDER BY scheduled_for, id LIMIT 1)
      AND status = 'queued'
    RETURNING id, key, kind, creator_id, to_name, to_email, attempts, meta, subject, body, first_try_at, unsure
  `))[0];
  if (!next) return "none";
  const id = Number(next.id);
  const creatorId = Number(next.creator_id);
  const kind = String(next.kind) as R.FellowKind;
  // One email to a fellow a day (12 Dec 2026 audit). If one already went today, this one isn't needed (today's post, a
  // nudge, the numbers: planned again each day) or waits for tomorrow's (a missed post, a team-written warning).
  const went = await rows(sql`SELECT 1 FROM fellowship_reminder_log WHERE audience = 'fellows' AND creator_id = ${creatorId} AND id <> ${id} AND mode = ${st.mode}
    AND status IN ('sent', 'preview') AND sent_at >= ${R.istAt(today, 0)} LIMIT 1`);
  if (went.length) {
    if (kind === "fellow-missed" || kind === "fellow-warning") {
      await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'queued', sent_at = NULL, attempts = attempts - 1, first_try_at = NULL,
        scheduled_for = ${R.istAt(R.addDays(today, 1), R.AT.fellowEmail)}, error = 'They had an email from us today already: this goes with tomorrow''s' WHERE id = ${id}`);
      return "tomorrow";
    }
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', sent_at = NULL, error = 'They had an email from us today already (one a day)' WHERE id = ${id}`);
    return "skipped";
  }
  const snap = await loadSnapshot(now, st.team, st.mode);
  const meta = (next.meta as Record<string, unknown>) ?? {};
  // Team-written warnings due for them by now ride in this email, this one's own first if it is one (12 Dec 2026).
  const nowIso = now.toISOString();
  const own: R.Email[] = kind === "fellow-warning" && next.subject && next.body ? [{ subject: String(next.subject), text: String(next.body) }] : [];
  const others = snap.log.filter((l) => l.kind === "fellow-warning" && l.creatorId === creatorId && l.status === "queued" && l.subject && l.body
    && (l.scheduledFor ?? l.createdAt) <= nowIso && keyFor(st.mode, l.key) !== String(next.key));
  const c = R.composeFellowMail(snap, kind, creatorId, { reportDate: meta.reportDate ? String(meta.reportDate) : undefined, warnings: [...own, ...others.map((l) => ({ subject: String(l.subject), text: String(l.body) }))] });
  if (!c) {
    const why = kind === "onboard-nudge" ? "Started talking to their page, or replied, before it went out" : kind === "refill-nudge" ? "Told their page a new story, or replied, before it went out"
      : kind === "numbers-nudge" ? "Uploaded their numbers before it went out" : kind === "fellow-warning" ? "No longer active, or left out of reminders" : "Posted before the email went out";
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', sent_at = NULL, error = ${why} WHERE id = ${id}`);
    return "skipped";
  }
  const to: R.Person = { key: `fellow-${creatorId}`, name: String(next.to_name), email: String(next.to_email) };
  // Every fellow email replies into the inbox the server reads, so each reply reaches the founder.
  const rep = repeatOf(String(next.key), id, next.first_try_at);
  const r = await deliver(st, to, c.email, R.INBOX, rep);
  if (r.aborted) {
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', sent_at = NULL, error = ${r.error ?? "The switch changed"} WHERE id = ${id}`);
    return "switched";
  }
  if (r.ok) {
    // What it carried, so a reply can be matched to it (R.replyWhich) and nothing it covered goes again.
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = ${statusOf(r)}, sent_to = ${r.sentTo}, sent_at = ${new Date()}, subject = ${c.email.subject}, body = ${c.email.text}, error = NULL, unsure = false,
      meta = COALESCE(meta, '{}'::jsonb) || ${JSON.stringify({ carried: c.carried })}::jsonb WHERE id = ${id}`);
    const why = "In that day's email";
    for (const day of c.merged) await markMerged(st, `fellow-missed:${day}:${creatorId}`, "fellow-missed", to, creatorId, why, { reportDate: day });
    if (c.today && kind !== "fellow-day") await markMerged(st, `fellow-day:${today}:${creatorId}`, "fellow-day", to, creatorId, why);
    if (c.onboard && kind !== "onboard-nudge") await markMerged(st, `onboard:${today}:${creatorId}`, "onboard-nudge", to, creatorId, why);
    if (c.refill && kind !== "refill-nudge") await markMerged(st, `refill:${today}:${creatorId}`, "refill-nudge", to, creatorId, why);
    // Last week's numbers rode in this email: today's numbers reminder is done (tomorrow's comes again until they upload).
    if (c.numbers && kind !== "numbers-nudge") await markMerged(st, `numbers:${today}:${creatorId}`, "numbers-nudge", to, creatorId, why, { saturday: c.numbers });
    for (const l of others) await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'merged', sent_at = ${new Date()}, error = ${why} WHERE key = ${keyFor(st.mode, l.key)} AND status = 'queued'`);
    return statusOf(r);
  }
  const t = R.nextTry({ attempts: Number(next.attempts), firstTryAt: rep.firstSent, unsure: next.unsure === true, fail: r.fail ?? "unsure", now: new Date() });
  if ("giveUp" in t) {
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'failed', sent_at = NULL, unsure = ${next.unsure === true || r.fail === "unsure"}, error = ${`${r.error ?? "Not sent"} (${t.giveUp})`} WHERE id = ${id}`);
    return "failed";
  }
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'queued', sent_at = NULL, scheduled_for = ${t.retryAt}, unsure = ${t.unsure},
    first_try_at = ${t.freshWindow ? null : rep.firstSent}, error = ${`${r.error ?? "Not sent"} (trying again at ${R.timeLabel(t.retryAt)})`} WHERE id = ${id}`);
  return "retrying";
}

export async function tick(now = new Date()) {
  await ensureReminderTables();
  await db.execute(sql`UPDATE fellowship_reminder_settings SET last_tick_at = now() WHERE id = 1`);
  const st = await settings();
  if (st.mode === "off") return { mode: st.mode, ran: false };
  if (!st.team) return { mode: st.mode, ran: false, error: "team addresses not set" };
  if (st.startAt && now.getTime() < Date.parse(st.startAt)) return { mode: st.mode, ran: false, waitingUntil: st.startAt };
  // Two admin pods and a CronJob that may overlap: one tick at a time.
  const client = await pool.connect();
  try {
    const got = (await client.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_ID])).rows[0]?.ok === true;
    if (!got) return { mode: st.mode, ran: false, busy: true };
    try {
      let snap = await loadSnapshot(now, st.team, st.mode);
      if (await checkInbox(st, snap, now)) snap = await loadSnapshot(now, st.team, st.mode);
      const done: Record<string, number> = {};
      const count = (k: string | null) => { if (k) done[k] = (done[k] ?? 0) + 1; };
      const retried = await retryTeam(st, now);
      if (retried) done["team-retried"] = retried;
      // The switch moved while this tick ran: nothing more is written down under the old setting.
      if ((await currentMode()) !== st.mode) return { mode: st.mode, ran: true, switched: true, done };
      for (const p of R.plan(snap)) {
        if (p.audience === "team") { count(await sendTeam(st, p)); continue; }
        const q = await rows(sql`
          INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, status, mode, scheduled_for, meta)
          VALUES (${keyFor(st.mode, p.key)}, ${p.kind}, 'fellows', ${p.to.name}, ${p.to.email}, ${p.creatorId ?? null}, 'queued', ${st.mode}, ${p.scheduledFor ?? now}, ${p.meta ? JSON.stringify(p.meta) : null}::jsonb)
          ON CONFLICT (key) DO NOTHING RETURNING id
        `);
        if (q.length) count("queued");
      }
      count(`fellow-${await sendNextFellow(st, now)}`);
      return { mode: st.mode, ran: true, done };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

export function tokenOk(got: string | null) {
  const want = (process.env.FELLOWSHIP_REMINDER_TOKEN ?? "").trim();
  if (!want || !got) return false;
  const a = Buffer.from(got.trim()), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- the page
export async function reminderView(now = new Date()) {
  const st = await settings();
  const s = await loadSnapshot(now, st.team, st.mode);
  const log: R.ViewLogRow[] = (await rows(sql`
    SELECT id, key, kind, audience, to_name, to_email, sent_to, subject, body, status, mode, scheduled_for, sent_at, error, created_at, meta
    FROM fellowship_reminder_log
    ORDER BY coalesce(sent_at, scheduled_for, created_at) DESC, id DESC LIMIT 300
  `)).map((r) => ({
    id: Number(r.id), key: String(r.key), kind: String(r.kind), audience: String(r.audience), toName: str(r.to_name), toEmail: str(r.to_email), sentTo: str(r.sent_to),
    subject: str(r.subject), body: str(r.body), status: String(r.status), mode: str(r.mode), scheduledFor: iso(r.scheduled_for), sentAt: iso(r.sent_at), error: str(r.error), createdAt: iso(r.created_at),
    reply: typeof (r.meta as Row | null)?.text === "string" ? String((r.meta as Row).text) : null,
  }));
  return R.buildView({
    now, s, log,
    settings: { mode: st.mode, testTo: st.testTo, startAt: st.startAt, updatedBy: st.updatedBy, updatedAt: st.updatedAt, lastTickAt: st.lastTickAt, lastInboxAt: st.lastInboxAt, lastInboxError: st.lastInboxError },
    health: { sending: sendingReady(), sender: SENDER, inbox: Boolean(INBOXES.gmail.pass()), infoInbox: infoReady(), team: Boolean(st.team) },
  });
}
export type ReminderView = Awaited<ReturnType<typeof reminderView>>;
