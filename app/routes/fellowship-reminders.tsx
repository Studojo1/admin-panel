import { useCallback, useEffect, useState } from "react";
import { AdminHeader } from "~/components";
import { FellowshipProgramSwitch } from "~/components/fellowship-program-switch";
import { useAdminGuard } from "~/lib/auth-guard";
import { getToken } from "~/lib/api";
import type { Route } from "./+types/fellowship-reminders";
import "./fellowship-calendar.css";
import "./fellowship-program.css";
import "./fellowship-reminders.css";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Reminders · Growth Fellowship · Studojo Admin" }];
}

// The fellowship reminders (29 Nov 2026), the founder's own design. The page is only what went out (the founder,
// 1 Dec 2026: everything else comes by email): one half for the founder and Vanshika, one for fellows. The switch on top
// decides whether anything is sent (Off, Test to the founder's own address, Live). Rules: app/lib/fellowship-reminders.ts.

// ---------------------------------------------------------------- types (mirror reminderView in app/lib/fellowship-reminders.server.ts)
type Mode = "off" | "test" | "live";
interface LogRow {
  id: number; key: string; kind: string; audience: string; toName: string | null; toEmail: string | null; sentTo: string | null; subject: string | null; body: string | null;
  status: string; mode: string | null; scheduledFor: string | null; sentAt: string | null; error: string | null; createdAt: string | null; reply: string | null;
}
interface View {
  now: string; today: string; mode: Mode; testTo: string; startAt: string | null; updatedBy: string | null; updatedAt: string | null;
  health: { lastTickAt: string | null; lastInboxAt: string | null; lastInboxError: string | null; sending: boolean; sender: string; inbox: boolean; infoInbox: boolean; team: boolean };
  counts: { active: number };
  skipped: string[];
  log: LogRow[];
}

// ---------------------------------------------------------------- helpers
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOWS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const IST = 330 * 60000;
const istParts = (t: string) => { const d = new Date(Date.parse(t) + IST); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), dow: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
const clock = (t: string) => { const p = istParts(t); return `${((p.h + 11) % 12) + 1}:${String(p.mi).padStart(2, "0")} ${p.h < 12 ? "am" : "pm"}`; };
const dayOf = (t: string) => { const p = istParts(t); return `${DOWS[p.dow]} ${p.d} ${MON[p.m]}`; };
const dateLabel = (s: string) => { const d = new Date(`${s}T00:00:00Z`); return `${DOWS[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };
const when = (t: string | null, now: string) => {
  if (!t) return "";
  const same = dayOf(t) === dayOf(now);
  return same ? `today ${clock(t)}` : `${dayOf(t)}, ${clock(t)}`;
};
const ago = (t: string | null, now: string) => {
  if (!t) return null;
  const m = Math.round((Date.parse(now) - Date.parse(t)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const KIND: Record<string, string> = {
  approval: "Approval request", "approval-12h": "12 hours, no action", "daily-report": "Daily report", "safety-net": "Safety net", "sat-need": "Saturday: posts needed",
  "sun-deadline": "Sunday deadline (until 12 Dec)", "sun-group": "Group message to paste (Sunday, until 12 Dec)", "mon-deadline": "Monday deadline", "mon-group": "Group message to paste", "wa-list": "9 pm WhatsApp list", "reminder-request": "Your reply", "reply-ack": "Reply confirmed",
  "fellow-day": "Today's post", "fellow-missed": "Yesterday's post",
  "onboard-nudge": "Talk to your page", "refill-nudge": "New stories needed", "onboard-reply": "Their reply", "fellow-reply": "Their reply", "onboard-alert": "Their reply, passed to you", "missed-twice": "Missed 2 posts", "numbers-nudge": "Upload your numbers", "numbers-twice": "Numbers missed 2 weeks",
  "stories-ready": "Stories in, no posts written", "fellow-warning": "Warning from the team", "stories-day": "Today's new stories", "vanshika-check": "Did Vanshika write them?",
};
const STATUS: Record<string, { label: string; cls: string }> = {
  sent: { label: "Sent", cls: "pill-active" }, preview: { label: "Would have gone", cls: "pill-new" }, queued: { label: "Waiting its turn", cls: "pill-new" }, sending: { label: "Sending", cls: "pill-new" },
  failed: { label: "Failed", cls: "pill-risk" }, skipped: { label: "Not needed", cls: "pill-paused" }, merged: { label: "In that day's email", cls: "pill-paused" },
  received: { label: "Received", cls: "pill-active" }, ignored: { label: "Not a request", cls: "pill-paused" },
};
const statusPill = (s: string) => { const x = STATUS[s] ?? { label: s, cls: "pill-paused" }; return <span className={`pill ${x.cls}`}>{x.label}</span>; };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getToken();
  const res = await fetch(path, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
  return body as T;
}

export default function FellowshipReminders() {
  const { isAuthorized, isPending } = useAdminGuard();
  const [V, setV] = useState<View | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setV(await api<View>("/api/fellowship-reminders")); setLoadError(null); } catch (e) { setLoadError((e as Error).message); }
  }, []);
  useEffect(() => { if (isAuthorized) load(); }, [isAuthorized, load]);
  useEffect(() => {
    if (!isAuthorized) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 60000);
    return () => clearInterval(t);
  }, [isAuthorized, load]);

  if (isPending || isAuthorized === null) {
    return <div className="flex min-h-screen items-center justify-center bg-[#F5F5F7]"><div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-[#0A66C2] border-r-transparent" /></div>;
  }
  if (!isAuthorized) return null;
  return (
    <>
      <AdminHeader />
      <div className="fx">
        {!V ? (
          <div className="loading">{loadError ? <div className="empty"><b>The reminders didn't load</b>{loadError}<div style={{ marginTop: 12 }}><button className="btn btn-primary" type="button" onClick={load}>Try again</button></div></div> : "Loading the reminders…"}</div>
        ) : <Page V={V} setV={setV} />}
      </div>
    </>
  );
}


function Page({ V, setV }: { V: View; setV: (v: View) => void }) {
  return (
    <div className="wrap pd fr">
      <div className="pd-top">
        <div>
          <p className="pd-date">{dateLabel(V.today)} · {V.counts.active} fellows</p>
          <h1>Reminders</h1>
        </div>
        <div className="head-actions"><FellowshipProgramSwitch /></div>
      </div>
      <Switch V={V} setV={setV} />
      <div className="fr-halves">
        <Sent V={V} side="team" />
        <Sent V={V} side="fellows" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the switch
function Switch({ V, setV }: { V: View; setV: (v: View) => void }) {
  const [ask, setAsk] = useState<Mode | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = async (mode: Mode) => {
    setBusy(true); setErr(null);
    try { setV(await api<View>("/api/fellowship-reminders", { method: "POST", body: JSON.stringify({ intent: "mode", mode }) })); setAsk(null); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const pick = (m: Mode) => { if (m === V.mode) return; if (m === "live") setAsk("live"); else set(m); };
  const H = V.health;
  const tick = ago(H.lastTickAt, V.now);
  const tickOld = !H.lastTickAt || Date.parse(V.now) - Date.parse(H.lastTickAt) > 10 * 60000;
  const words: Record<Mode, string> = {
    off: "Nothing is sent.",
    test: "Preview: nothing is sent to anyone. Every email the system would send shows below as \"Would have gone\", at the time it would have gone.",
    live: `Emails go to you, Vanshika and fellows, from ${H.sender}.`,
  };
  return (
    <section className={`card fr-switch fr-mode-${V.mode}`} aria-labelledby="fr-switch-title">
      <div className="fr-switch-row">
        <div>
          <h2 className="card-title" id="fr-switch-title">Sending</h2>
          <p className="card-sub">{words[V.mode]}{V.mode !== "off" && V.startAt && Date.parse(V.startAt) > Date.parse(V.now) ? ` Nothing goes out before ${when(V.startAt, V.now)}.` : ""}{V.updatedAt ? ` Set by ${V.updatedBy ?? "someone"} ${when(V.updatedAt, V.now)}.` : ""}</p>
        </div>
        <div className="fr-seg" role="radiogroup" aria-label="Sending">
          {(["off", "test", "live"] as Mode[]).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={V.mode === m} disabled={busy} className={V.mode === m ? `on fr-seg-${m}` : undefined} onClick={() => pick(m)}>
              {m === "off" ? "Off" : m === "test" ? "Preview" : "Live"}
            </button>
          ))}
        </div>
      </div>
      {ask === "live" ? (
        <div className="fr-confirm" role="alert">
          <p><b>Send for real?</b> Fellows get their 10 am email, and you and Vanshika get your emails, starting at the next scheduled time.</p>
          <div className="fr-confirm-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => set("live")}>Yes, go live</button>
            <button type="button" className="btn btn-line" disabled={busy} onClick={() => setAsk(null)}>Cancel</button>
          </div>
        </div>
      ) : null}
      {err ? <p className="fr-err">{err}</p> : null}
      <ul className="fr-health">
        <li className={tickOld ? "bad" : "ok"}>{tick ? `Timer last ran ${tick}` : "The timer hasn't run yet"}</li>
        {!H.team ? <li className="bad">Your and Vanshika's email addresses aren't set, so nothing can be sent</li> : null}
        <li className={H.sending ? "ok" : "bad"}>{H.sending ? `Email sending is set up (${H.sender})` : "Email sending isn't set up on the server"}</li>
        <li className={H.lastInboxError ? "bad" : H.inbox ? "ok" : "bad"}>
          {H.lastInboxError ? `Reading your replies failed: ${H.lastInboxError}` : H.inbox ? `Replies are read from studojo@gmail.com${H.infoInbox ? " and info@studojo.com" : " (not yet from info@studojo.com: its app password isn't set)"}${H.lastInboxAt ? `, last checked ${ago(H.lastInboxAt, V.now)}` : ""}` : "The studojo@gmail.com password isn't set, so replies can't be read"}
        </li>
        {V.skipped.length ? <li className="ok">Left out of reminders on your request: {V.skipped.join(", ")}</li> : null}
      </ul>
    </section>
  );
}


// ---------------------------------------------------------------- what went out, one half each: the team and fellows
function Sent({ V, side }: { V: View; side: "team" | "fellows" }) {
  const [open, setOpen] = useState<number | null>(null);
  const rows = V.log.filter((l) => (side === "fellows" ? l.audience === "fellows" : l.audience !== "fellows"));
  const sent = rows.filter((l) => l.status === "sent").length;
  const previewed = rows.filter((l) => l.status === "preview").length;
  return (
    <section className={`card fr-half fr-${side === "team" ? "team" : "fellows"}`} aria-labelledby={`fr-${side}-title`}>
      <header className="fr-half-head">
        <span className={`fr-tag fr-tag-${side}`}>{side === "team" ? "Team" : "Fellows"}</span>
        <h2 className="card-title" id={`fr-${side}-title`}>{side === "team" ? "What went to you & Vanshika" : "What went to fellows"}</h2>
        <p className="card-sub">{rows.length ? `${sent} sent${previewed ? `, ${previewed} would have gone` : ""}. Newest first; click one to read it.` : "Nothing has gone out yet."}</p>
      </header>
      {rows.length ? (
        <ol className="fr-sent">
          {rows.map((l) => (
            <li key={l.id} className={open === l.id ? "open" : undefined}>
              <button type="button" className="fr-sent-row" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                <span className="fr-sent-main">
                  <b>{side === "fellows" ? l.toName : (KIND[l.kind] ?? l.kind)}</b>
                  <small>{side === "fellows" ? (KIND[l.kind] ?? l.kind) : `To ${l.toName}`}{l.subject ? ` · ${l.subject}` : ""}</small>
                  {l.mode === "test" && l.sentTo ? <small>Test: went to {l.sentTo}</small> : null}
                  {l.status === "preview" ? <small>Preview: not sent to anyone</small> : null}
                  {l.error && l.status !== "sent" ? <small>{l.error}</small> : null}
                </span>
                <span className="fr-sent-side">
                  {statusPill(l.status)}
                  <small className="tnum">{when(l.sentAt ?? l.scheduledFor ?? l.createdAt, V.now)}</small>
                </span>
              </button>
              {open === l.id && (l.body || l.reply) ? <pre className="fr-sent-body">{l.body ?? l.reply}</pre> : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
