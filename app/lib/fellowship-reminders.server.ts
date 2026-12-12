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
export async function setMode(mode: unknown, by: string) {
  if (mode !== "off" && mode !== "test" && mode !== "live") throw new Error("Mode must be off, test or live.");
  await ensureReminderTables();
  if (mode !== "off" && !(await settings()).team) throw new Error("Your and Vanshika's email addresses aren't set yet, so nothing can be sent.");
  await db.execute(sql`UPDATE fellowship_reminder_settings SET mode = ${mode}, updated_by = ${by}, updated_at = now() WHERE id = 1`);
  // Fellow emails queued in Test never go out in Live (and the other way round): switching drops what's waiting.
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', error = ${`Dropped when the switch was set to ${mode}`} WHERE status = 'queued'`);
}

// ---------------------------------------------------------------- what a tick sees
/**
 * The days a post was missed, from the moves the queue wrote down (fellowship-queue.ts): a move "missed", or an
 * older one with no reason whose day had already passed. Moves made for other reasons (a fellow's week off) aren't misses.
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
  const log: R.LogRow[] = (await rows(sql`
    SELECT key, kind, status, creator_id, scheduled_for, sent_at, created_at, meta FROM fellowship_reminder_log
    WHERE created_at > now() - interval '21 days' OR status IN ('queued', 'sending', 'received') OR kind = 'approval'
  `)).filter((r) => String(r.key).startsWith(TEST_PREFIX) === testing).map((r) => ({
    key: String(r.key).slice(testing ? TEST_PREFIX.length : 0), kind: r.kind as R.Kind, status: String(r.status), creatorId: r.creator_id == null ? null : Number(r.creator_id),
    scheduledFor: iso(r.scheduled_for), sentAt: iso(r.sent_at), createdAt: iso(r.created_at)!, meta: (r.meta as Record<string, unknown>) ?? null,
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

/** One email through ACS's REST API, signed with the access key (HMAC-SHA256). */
export async function sendAcs(to: { name: string; email: string }, email: R.Email, replyTo: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const c = acsConfig();
  if (!c) return { ok: false, error: "ACS_CONNECTION_STRING is not set on the admin panel" };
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
      headers: { "Content-Type": "application/json", "x-ms-date": date, "x-ms-content-sha256": hash, Authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}` },
      body,
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: `Azure email answered ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}` };
  } catch (e) {
    return { ok: false, error: `Azure email unreachable: ${(e as Error).message}` };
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
async function deliver(st: Settings, to: R.Person, email: R.Email, replyTo: string, viaGmail?: string): Promise<{ ok: boolean; preview?: boolean; error?: string; sentTo: string | null }> {
  if (st.mode === "test") return { ok: true, preview: true, sentTo: null };
  // A fellow's reply goes to the founder from studojo@gmail.com; if Gmail fails, through Azure, so it is never lost.
  const g = viaGmail ? await sendGmail(to, email, replyTo, viaGmail) : null;
  if (g?.ok) return { ok: true, sentTo: to.email };
  const r = await sendAcs(to, email, replyTo);
  return r.ok ? { ok: true, sentTo: to.email } : { ok: false, error: r.error, sentTo: to.email };
}
const statusOf = (r: { ok: boolean; preview?: boolean }) => (r.preview ? "preview" : r.ok ? "sent" : "failed");
const replyToFor = (kind: R.Kind) => (kind === "daily-report" || kind === "reply-ack" ? R.INBOX : R.TEAM_REPLY_TO);

// ---------------------------------------------------------------- the inbox (the founder's "send reminder")
/** A small IMAP client: enough to log in, search Gmail and fetch whole messages. */
class Imap {
  private sock: tls.TLSSocket | null = null;
  private buf = Buffer.alloc(0);
  private n = 0;
  private wake: (() => void) | null = null;
  private failed: Error | null = null;

  async open(host: string) {
    this.sock = tls.connect({ host, port: 993, servername: host });
    this.sock.on("data", (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); this.wake?.(); });
    this.sock.on("error", (e) => { this.failed = e; this.wake?.(); });
    this.sock.on("close", () => { this.failed ??= new Error("The mail server closed the connection"); this.wake?.(); });
    await this.read((b) => { const i = b.indexOf("\r\n"); return i < 0 ? null : i + 2; });
  }
  private async read(done: (b: Buffer) => number | null) {
    const until = Date.now() + 20000;
    for (;;) {
      const used = done(this.buf);
      if (used != null) { this.buf = this.buf.subarray(used); return; }
      if (this.failed) throw this.failed;
      if (Date.now() > until) throw new Error("The mail server didn't answer in time");
      await new Promise<void>((r) => { this.wake = r; setTimeout(r, 1000); });
      this.wake = null;
    }
  }
  /** Runs one command; returns its untagged lines and any literals ({n} blocks, such as a whole message). */
  async run(cmd: string) {
    const tag = `a${++this.n}`;
    this.sock!.write(`${tag} ${cmd}\r\n`);
    let out: { status: string; lines: string[]; literals: Buffer[] } | null = null;
    await this.read((b) => {
      const lines: string[] = [], literals: Buffer[] = [];
      let p = 0, cur = "";
      for (;;) {
        const i = b.indexOf("\r\n", p);
        if (i < 0) return null;
        const line = b.subarray(p, i).toString("latin1");
        const lit = line.match(/\{(\d+)\}$/);
        if (lit) {
          const len = Number(lit[1]);
          if (b.length < i + 2 + len) return null;
          literals.push(Buffer.from(b.subarray(i + 2, i + 2 + len)));
          cur += line; p = i + 2 + len; continue;
        }
        cur += line; p = i + 2;
        if (cur.startsWith(`${tag} `)) { out = { status: cur.slice(tag.length + 1), lines, literals }; return p; }
        lines.push(cur); cur = "";
      }
    });
    const r = out!;
    if (!/^OK\b/i.test(r.status)) throw new Error(`The mail server refused ${cmd.split(" ")[0]}: ${r.status.slice(0, 120)}`);
    return r;
  }
  close() { try { this.sock?.end(); } catch { /* closed already */ } }
}
const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Messages in studojo@gmail.com matching a Gmail search (the founder's replies to the report, fellows' replies). */
/**
 * The two inboxes fellows write to: studojo@gmail.com (where every reminder now replies) and info@studojo.com (where
 * older emails replied, and where fellows write on their own). info@ is read once its app password is set.
 */
const INBOXES = {
  gmail: { user: () => (process.env.STUDOJO_GMAIL_USER || R.INBOX).trim(), pass: () => (process.env.STUDOJO_GMAIL_APP_PASSWORD || "").replace(/\s+/g, ""), env: "STUDOJO_GMAIL_APP_PASSWORD" },
  info: { user: () => (process.env.INFO_GMAIL_USER || R.TEAM_REPLY_TO).trim(), pass: () => (process.env.INFO_GMAIL_APP_PASSWORD || "").replace(/\s+/g, ""), env: "INFO_GMAIL_APP_PASSWORD" },
} as const;
const infoReady = () => Boolean(INBOXES.info.pass());
async function fetchMail(search: string, box: keyof typeof INBOXES = "gmail"): Promise<{ uid: string; raw: string }[]> {
  const user = INBOXES[box].user();
  const pass = INBOXES[box].pass();
  if (!pass) throw new Error(`${INBOXES[box].env} is not set`);
  const c = new Imap();
  try {
    await c.open("imap.gmail.com");
    await c.run(`LOGIN ${quote(user)} ${quote(pass)}`);
    await c.run("SELECT INBOX");
    const found = await c.run(`UID SEARCH X-GM-RAW ${quote(search)}`);
    const uids = found.lines.flatMap((l) => (l.startsWith("* SEARCH") ? l.slice(8).trim().split(/\s+/).filter(Boolean) : []));
    const out: { uid: string; raw: string }[] = [];
    for (const uid of uids.slice(-20)) {
      const f = await c.run(`UID FETCH ${uid} (BODY.PEEK[])`);
      if (f.literals[0]) out.push({ uid, raw: f.literals[0].toString("utf8") });
    }
    await c.run("LOGOUT").catch(() => undefined);
    return out;
  } finally {
    c.close();
  }
}

/**
 * Reads studojo@gmail.com, at most every 5 minutes and only while something waits on it: the founder's replies to
 * a report from the last 3 days, and replies from any fellow we emailed in the last 14 days. True when something new came in.
 */
async function checkInbox(st: Settings, snap: R.Snapshot, now: Date): Promise<boolean> {
  const recent = snap.log.some((l) => l.kind === "daily-report" && l.status === "sent" && l.sentAt && now.getTime() - Date.parse(l.sentAt) < 3 * 86400000);
  const watch = R.replyWatch(snap);
  if ((!recent && !watch.length) || (st.lastInboxAt && now.getTime() - Date.parse(st.lastInboxAt) < 5 * 60000)) return false;
  await db.execute(sql`UPDATE fellowship_reminder_settings SET last_inbox_at = now() WHERE id = 1`);
  let reports: { uid: string; raw: string }[] = [], fellows: { uid: string; raw: string; floor?: string }[] = [];
  try {
    if (recent) reports = await fetchMail(`from:${snap.team.pranav.email} subject:"${R.REPORT_SUBJECT}" newer_than:3d`);
    if (watch.length) {
      const q = `from:(${watch.map((w) => w.email).join(" OR ")}) newer_than:14d`;
      fellows = await fetchMail(q);
      // info@studojo.com: only from REPLIES_FROM on (what came before was passed on by hand).
      if (infoReady()) fellows.push(...(await fetchMail(q, "info")).map((m) => ({ ...m, uid: `info-${m.uid}`, floor: R.REPLIES_FROM })));
    }
    await db.execute(sql`UPDATE fellowship_reminder_settings SET last_inbox_error = NULL WHERE id = 1`);
  } catch (e) {
    await db.execute(sql`UPDATE fellowship_reminder_settings SET last_inbox_error = ${(e as Error).message.slice(0, 300)} WHERE id = 1`);
    return false;
  }
  const today = R.ist(now).date;
  const seen = async (key: string) => (await rows(sql`SELECT 1 FROM fellowship_reminder_log WHERE key = ${keyFor(st.mode, key)}`)).length > 0;
  const idOf = (parsed: ReturnType<typeof R.parseMessage>, uid: string) => (parsed.headers["message-id"] || `uid-${uid}`).replace(/[<>\s]/g, "");
  let news = false;

  for (const m of reports) {
    const parsed = R.parseMessage(m.raw);
    const id = idOf(parsed, m.uid);
    const key = `reply:${id}`;
    if (await seen(key)) continue;
    if (!(parsed.headers.from ?? "").toLowerCase().includes(snap.team.pranav.email.toLowerCase())) continue;
    const reportDate = R.reportDateOf(parsed.headers.subject ?? "", today);
    const text = R.replyText(parsed.text).slice(0, 500);
    if (!reportDate || !R.asksForReminder(text)) {
      await db.execute(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, status, mode, error, meta)
        VALUES (${keyFor(st.mode, key)}, 'reminder-request', 'team', ${snap.team.pranav.name}, ${snap.team.pranav.email}, 'ignored', ${st.mode}, ${reportDate ? "Not a request to send reminders" : "Not a reply to a posting report"}, ${JSON.stringify({ text, reportDate })}::jsonb)
        ON CONFLICT (key) DO NOTHING`);
      continue;
    }
    const who = R.notPostedOn(snap, reportDate).filter((x) => x.fellow.email);
    const inserted = await rows(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, status, mode, meta)
      VALUES (${keyFor(st.mode, key)}, 'reminder-request', 'team', ${snap.team.pranav.name}, ${snap.team.pranav.email}, 'received', ${st.mode}, ${JSON.stringify({ text, reportDate, creatorIds: who.map((x) => x.fellow.id) })}::jsonb)
      ON CONFLICT (key) DO NOTHING RETURNING id`);
    if (!inserted.length) continue;
    news = true;
    await sendTeam(st, { key: `reply-ack:${id}`, kind: "reply-ack", audience: "team", to: snap.team.pranav, email: R.composeReplyAck(reportDate, who.map((x) => x.fellow.name)) });
  }

  // A fellow wrote to either inbox: the founder gets it at once. A reply from a fellow still onboarding or out of
  // stories also stops those daily emails; any other email stops nothing.
  for (const m of fellows) {
    const parsed = R.parseMessage(m.raw);
    const from = (parsed.headers.from ?? "").toLowerCase();
    const w = watch.find((x) => from.includes(x.email.toLowerCase()));
    const sentAt = Date.parse(parsed.headers.date ?? "");
    if (!w || (Number.isFinite(sentAt) && (sentAt < Date.parse(w.since) || (m.floor && sentAt < Date.parse(m.floor))))) continue;
    const id = idOf(parsed, m.uid);
    const key = `onboard-reply:${id}`;
    if (await seen(key)) continue;
    const text = R.replyText(parsed.text).slice(0, 2000);
    const replyKind: R.Kind = w.which === "other" ? "fellow-reply" : "onboard-reply";
    const inserted = await rows(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, subject, status, mode, meta)
      VALUES (${keyFor(st.mode, key)}, ${replyKind}, 'team', ${w.name}, ${w.email}, ${w.id}, ${parsed.headers.subject ?? null}, 'received', ${st.mode}, ${JSON.stringify({ text, which: w.which })}::jsonb)
      ON CONFLICT (key) DO NOTHING RETURNING id`);
    if (!inserted.length) continue;
    news = true;
    await sendTeam(st, { key: `onboard-alert:${id}`, kind: "onboard-alert", audience: "team", to: snap.team.pranav, creatorId: w.id, email: R.composeOnboardAlert(w, text, w.which, parsed.headers.subject), replyTo: w.email }, `${w.name} via Studojo`);
    // Anything still waiting to nudge them today is dropped.
    if (w.which !== "other") await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', error = 'They replied' WHERE kind IN ('onboard-nudge', 'refill-nudge') AND creator_id = ${w.id} AND status = 'queued'`);
  }
  return news;
}

// ---------------------------------------------------------------- the tick
async function sendTeam(st: Settings, p: R.Planned, viaGmail?: string) {
  const claimed = await rows(sql`
    INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, post_id, subject, body, status, mode, error, meta)
    VALUES (${keyFor(st.mode, p.key)}, ${p.kind}, 'team', ${p.to.name}, ${p.to.email}, ${p.creatorId ?? null}, ${p.postId ?? null}, ${p.email?.subject ?? null}, ${p.email?.text ?? null},
      ${p.skip || !p.email ? "skipped" : "sending"}, ${st.mode}, ${p.skip ?? null}, ${p.meta ? JSON.stringify(p.meta) : null}::jsonb)
    ON CONFLICT (key) DO NOTHING RETURNING id
  `);
  if (!claimed.length || p.skip || !p.email) return claimed.length ? "skipped" : null;
  const r = await deliver(st, p.to, p.email, p.replyTo ?? replyToFor(p.kind), viaGmail);
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = ${statusOf(r)}, sent_to = ${r.sentTo}, sent_at = ${r.ok ? new Date() : null}, attempts = 1, error = ${r.ok ? null : r.error ?? null} WHERE id = ${Number(claimed[0].id)}`);
  return statusOf(r);
}

/** The next fellow email whose time has come, if the last one went out at least 4 minutes ago. */
async function sendNextFellow(st: Settings, now: Date) {
  const { date: today, minutes } = R.ist(now);
  // Nothing to fellows late in the evening; anything still queued from an earlier day is dropped.
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', error = 'Its day passed before it went out'
    WHERE audience = 'fellows' AND status = 'queued' AND scheduled_for < ${R.istAt(today, 0)}`);
  if (minutes >= 20 * 60) return "evening";
  const last = (await rows(sql`SELECT max(sent_at) AS t FROM fellowship_reminder_log WHERE audience = 'fellows' AND status IN ('sent', 'sending', 'preview')`))[0]?.t;
  if (last && now.getTime() - new Date(last as string).getTime() < R.GAP.min * 60000) return "spacing";
  const next = (await rows(sql`
    UPDATE fellowship_reminder_log SET status = 'sending', attempts = attempts + 1, sent_at = ${now}
    WHERE id = (SELECT id FROM fellowship_reminder_log WHERE audience = 'fellows' AND status = 'queued' AND scheduled_for <= ${now} ORDER BY scheduled_for, id LIMIT 1)
      AND status = 'queued'
    RETURNING id, kind, creator_id, to_name, to_email, attempts, meta, subject, body
  `))[0];
  if (!next) return "none";
  const id = Number(next.id);
  const snap = await loadSnapshot(now, st.team, st.mode);
  const meta = (next.meta as Record<string, unknown>) ?? {};
  const kind = String(next.kind);
  const nudge = (e: R.Email | null, which: "onboard" | "refill" | "numbers") => (e ? { email: e, merged: [] as string[], onboard: which === "onboard", refill: which === "refill", numbers: null as string | null } : null);
  // A one-off email the team wrote (a warning, 12 Dec 2026): its text waits in the row; it goes only while the fellow is
  // still active and not left out.
  const own = (): R.Email | null => {
    const f = snap.fellows.find((x) => x.id === Number(next.creator_id));
    return f && !f.skip && next.subject && next.body ? { subject: String(next.subject), text: String(next.body) } : null;
  };
  const c = kind === "fellow-warning" ? (() => { const e = own(); return e ? { email: e, merged: [] as string[], onboard: false, refill: false, numbers: null as string | null } : null; })()
    : kind === "onboard-nudge" ? nudge(R.composeOnboard(snap, Number(next.creator_id)), "onboard")
    : kind === "refill-nudge" ? nudge(R.composeRefill(snap, Number(next.creator_id)), "refill")
    : kind === "numbers-nudge" ? nudge(R.composeNumbers(snap, Number(next.creator_id)), "numbers")
    : R.composeFellow(snap, kind as "fellow-day" | "fellow-missed", Number(next.creator_id), meta.reportDate ? String(meta.reportDate) : undefined);
  if (!c) {
    const why = kind === "onboard-nudge" ? "Started talking to their page, or replied, before it went out" : kind === "refill-nudge" ? "Told their page a new story, or replied, before it went out"
      : kind === "numbers-nudge" ? "Uploaded their numbers before it went out" : kind === "fellow-warning" ? "No longer active, or left out of reminders" : "Posted before the email went out";
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = 'skipped', sent_at = NULL, error = ${why} WHERE id = ${id}`);
    return "skipped";
  }
  const to: R.Person = { key: `fellow-${next.creator_id}`, name: String(next.to_name), email: String(next.to_email) };
  // Every fellow email replies into the inbox the server reads, so each reply reaches the founder.
  const r = await deliver(st, to, c.email, R.INBOX);
  if (r.ok) {
    await db.execute(sql`UPDATE fellowship_reminder_log SET status = ${statusOf(r)}, sent_to = ${r.sentTo}, sent_at = ${new Date()}, subject = ${c.email.subject}, body = ${c.email.text}, error = NULL WHERE id = ${id}`);
    // Last week's numbers rode in this email: today's numbers reminder is done (tomorrow's comes again until they upload).
    if (c.numbers) {
      await db.execute(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, status, mode, error, meta, sent_at)
        VALUES (${keyFor(st.mode, `numbers:${today}:${next.creator_id}`)}, 'numbers-nudge', 'fellows', ${to.name}, ${to.email}, ${Number(next.creator_id)}, 'merged', ${st.mode}, ${"In today's post email"}, ${JSON.stringify({ saturday: c.numbers })}::jsonb, ${new Date()})
        ON CONFLICT (key) DO NOTHING`);
    }
    if (kind === "fellow-day" && (c.onboard || c.refill)) {
      const k = c.onboard ? "onboard" : "refill";
      await db.execute(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, status, mode, error, sent_at)
        VALUES (${keyFor(st.mode, `${k}:${today}:${next.creator_id}`)}, ${`${k}-nudge`}, 'fellows', ${to.name}, ${to.email}, ${Number(next.creator_id)}, 'merged', ${st.mode}, ${"In today's 10 am email"}, ${new Date()})
        ON CONFLICT (key) DO NOTHING`);
    }
    for (const day of c.merged) {
      await db.execute(sql`INSERT INTO fellowship_reminder_log (key, kind, audience, to_name, to_email, creator_id, status, mode, error, meta, sent_at)
        VALUES (${keyFor(st.mode, `fellow-missed:${day}:${next.creator_id}`)}, 'fellow-missed', 'fellows', ${to.name}, ${to.email}, ${Number(next.creator_id)}, 'merged', ${st.mode}, ${"Folded into today's 10 am email"}, ${JSON.stringify({ reportDate: day })}::jsonb, ${new Date()})
        ON CONFLICT (key) DO NOTHING`);
    }
    return statusOf(r);
  }
  const retry = Number(next.attempts) < 3;
  await db.execute(sql`UPDATE fellowship_reminder_log SET status = ${retry ? "queued" : "failed"}, sent_at = NULL, error = ${r.error ?? null},
    scheduled_for = ${retry ? new Date(now.getTime() + 5 * 60000) : null} WHERE id = ${id}`);
  return "failed";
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
