import { Fragment, useCallback, useEffect, useState } from "react";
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

// The fellowship reminders (29 Nov 2026), the founder's own design: one half for the founder and Vanshika, one half
// for fellows, each with what goes out, when, to whom, when it last went and when it goes next. The switch on top
// decides whether anything is sent (Off, Test to the founder's own address, Live). Rules: app/lib/fellowship-reminders.ts.

// ---------------------------------------------------------------- types (mirror reminderView in app/lib/fellowship-reminders.server.ts)
type Mode = "off" | "test" | "live";
interface Job { kind: string; what: string; when: string; to: string; last: { at: string | null; status: string; note: string | null } | null; next: string | null }
interface LogRow {
  id: number; key: string; kind: string; audience: string; toName: string | null; toEmail: string | null; sentTo: string | null; subject: string | null; body: string | null;
  status: string; mode: string | null; scheduledFor: string | null; sentAt: string | null; error: string | null; createdAt: string | null; reply: string | null;
}
interface View {
  now: string; today: string; mode: Mode; testTo: string; updatedBy: string | null; updatedAt: string | null;
  health: { lastTickAt: string | null; lastInboxAt: string | null; lastInboxError: string | null; sending: boolean; sender: string; inbox: boolean; team: boolean };
  people: { pranav: { name: string; email: string }; vanshika: { name: string; email: string } };
  counts: { active: number; friends: string[]; noEmail: string[] };
  team: {
    jobs: Job[];
    versions: { fellow: string; title: string; due: string; since: string | null; emailedAt: string | null; escalateAt: string | null; escalated: boolean }[];
    nextWeek: { monday: string; needs: { name: string; friend: boolean; written: number; expected: number; missing: number }[] };
  };
  fellows: {
    jobs: Job[]; postingToday: boolean;
    today: { id: number; name: string; email: string | null; whatsapp: string | null; titles: string[]; posted: boolean; reminder: { status: string; at: string | null; note: string | null } | null }[];
    groupMessage: string; whatsappMessage: string;
  };
  log: LogRow[]; replies: LogRow[];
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
  "sun-deadline": "Sunday deadline", "sun-group": "Group message to paste", "wa-list": "9 pm WhatsApp list", "reminder-request": "Your reply", "reply-ack": "Reply confirmed",
  "fellow-day": "Today's post", "fellow-missed": "Yesterday's post",
};
const STATUS: Record<string, { label: string; cls: string }> = {
  sent: { label: "Sent", cls: "pill-active" }, queued: { label: "Waiting its turn", cls: "pill-new" }, sending: { label: "Sending", cls: "pill-new" },
  failed: { label: "Failed", cls: "pill-risk" }, skipped: { label: "Not needed", cls: "pill-paused" }, merged: { label: "In the 10 am email", cls: "pill-paused" },
  received: { label: "Reminders sent", cls: "pill-active" }, ignored: { label: "Not a request", cls: "pill-paused" },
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
        <Team V={V} />
        <Fellows V={V} />
      </div>
      <Log V={V} />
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
    test: `Every email goes only to ${V.testTo}, with who it was for in the subject. Nobody else gets anything.`,
    live: `Emails go to you, Vanshika and fellows, from ${H.sender}.`,
  };
  return (
    <section className={`card fr-switch fr-mode-${V.mode}`} aria-labelledby="fr-switch-title">
      <div className="fr-switch-row">
        <div>
          <h2 className="card-title" id="fr-switch-title">Sending</h2>
          <p className="card-sub">{words[V.mode]}{V.updatedAt ? ` Set by ${V.updatedBy ?? "someone"} ${when(V.updatedAt, V.now)}.` : ""}</p>
        </div>
        <div className="fr-seg" role="radiogroup" aria-label="Sending">
          {(["off", "test", "live"] as Mode[]).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={V.mode === m} disabled={busy} className={V.mode === m ? `on fr-seg-${m}` : undefined} onClick={() => pick(m)}>
              {m === "off" ? "Off" : m === "test" ? "Test" : "Live"}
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
          {H.lastInboxError ? `Reading your replies failed: ${H.lastInboxError}` : H.inbox ? `Your replies are read from studojo@gmail.com${H.lastInboxAt ? `, last checked ${ago(H.lastInboxAt, V.now)}` : ""}` : "The studojo@gmail.com password isn't set, so replies can't be read"}
        </li>
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- one half
function Jobs({ jobs, now }: { jobs: Job[]; now: string }) {
  return (
    <ol className="fr-jobs">
      {jobs.map((j) => (
        <li key={j.kind + j.to}>
          <div className="fr-job-main">
            <b>{j.what}</b>
            <span>{j.when} · <em>{j.to}</em></span>
          </div>
          <div className="fr-job-side">
            {j.next ? <span className="fr-next">Next: {when(j.next, now)}</span> : null}
            {j.last ? <span className="fr-last">{statusPill(j.last.status)} {when(j.last.at, now)}</span> : <span className="fr-last pd-muted">Not sent yet</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Team({ V }: { V: View }) {
  const T = V.team;
  const short = T.nextWeek.needs.filter((n) => n.missing > 0);
  return (
    <section className="card fr-half fr-team" aria-labelledby="fr-team-title">
      <header className="fr-half-head">
        <span className="fr-tag fr-tag-team">Team</span>
        <h2 className="card-title" id="fr-team-title">For you &amp; Vanshika</h2>
        <p className="card-sub">{V.people.pranav.email} and {V.people.vanshika.email}</p>
      </header>
      <Jobs jobs={T.jobs} now={V.now} />
      <div className="fr-block">
        <h3>Waiting for approval</h3>
        {T.versions.length ? (
          <ul className="fr-list">
            {T.versions.map((v) => (
              <li key={v.fellow + v.title}>
                <span><b>{v.fellow}</b>: "{v.title}" ({dateLabel(v.due)})</span>
                <small>
                  {v.since ? `Sent for approval ${when(v.since, V.now)}. ` : ""}
                  {v.emailedAt ? `You and Vanshika were emailed ${when(v.emailedAt, V.now)}. ` : "Not emailed yet. "}
                  {v.escalated ? "You were emailed again after 12 hours." : v.escalateAt ? `If nobody acts, you're emailed again ${when(v.escalateAt, V.now)}.` : ""}
                </small>
              </li>
            ))}
          </ul>
        ) : <p className="pd-muted">No fellow has a version waiting.</p>}
      </div>
      <div className="fr-block">
        <h3>Next week's posts (from {dateLabel(T.nextWeek.monday)})</h3>
        <p className="pd-muted fr-small">What Vanshika's Saturday 10 am email will say, as of now. Deadline Sunday 6 pm.</p>
        {short.length ? (
          <ul className="fr-list fr-cols">
            {short.map((n) => <li key={n.name}><b>{n.name}</b>{n.friend ? " (friend)" : ""}: {n.missing} more <small>{n.written} of {n.expected} written</small></li>)}
          </ul>
        ) : <p className="pd-ok">Every active fellow's posts for next week are written.</p>}
      </div>
    </section>
  );
}

function Fellows({ V }: { V: View }) {
  const F = V.fellows;
  const notYet = F.today.filter((r) => !r.posted);
  return (
    <section className="card fr-half fr-fellows" aria-labelledby="fr-fellows-title">
      <header className="fr-half-head">
        <span className="fr-tag fr-tag-fellows">Fellows</span>
        <h2 className="card-title" id="fr-fellows-title">For fellows</h2>
        <p className="card-sub">
          {V.counts.active} active fellows. At most one email a day, only when their post isn't up.
          {V.counts.friends.length ? ` Friends get nothing: ${V.counts.friends.join(", ")}.` : ""}
          {V.counts.noEmail.length ? ` No email on file: ${V.counts.noEmail.join(", ")}.` : ""}
        </p>
      </header>
      <Jobs jobs={F.jobs} now={V.now} />
      <div className="fr-block">
        <h3>Today</h3>
        {!F.postingToday ? <p className="pd-muted">Not a posting day, so no fellow emails today.</p> : !F.today.length ? <p className="pd-muted">No fellow has a post due today.</p> : (
          <>
            <p className="pd-muted fr-small">{F.today.length - notYet.length} of {F.today.length} fellows with a post today have posted.</p>
            <ul className="fr-today">
              {F.today.map((r) => (
                <li key={r.id}>
                  <div><b>{r.name}</b><small>{r.titles.map((t) => `"${t}"`).join(", ")}</small></div>
                  <div className="fr-today-state">
                    {r.posted ? <span className="pill pill-active">Posted</span>
                      : r.reminder ? <>{statusPill(r.reminder.status)}<small>{r.reminder.at ? (r.reminder.status === "queued" ? `at ${clock(r.reminder.at)}` : clock(r.reminder.at)) : ""}</small></>
                      : <span className="pill pill-paused">Not posted yet</span>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="fr-block">
        <h3>The WhatsApp messages</h3>
        <p className="pd-muted fr-small">WhatsApp lets no system post into your group, so these come to you and Vanshika by email to send.</p>
        <Copy label="Sunday 6 pm, the fellows' group" text={F.groupMessage} />
        <Copy label="9 pm, to each fellow who hasn't posted" text={F.whatsappMessage} />
      </div>
    </section>
  );
}

function Copy({ label, text }: { label: string; text: string }) {
  const [done, setDone] = useState(false);
  return (
    <figure className="fr-msg">
      <figcaption>{label}<button type="button" className="btn btn-quiet fr-copy" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked */ } }}>{done ? "Copied" : "Copy"}</button></figcaption>
      <p>{text}</p>
    </figure>
  );
}

// ---------------------------------------------------------------- what went out
function Log({ V }: { V: View }) {
  const [tab, setTab] = useState<"all" | "team" | "fellows">("all");
  const [open, setOpen] = useState<number | null>(null);
  const rows = V.log.filter((l) => tab === "all" || l.audience === tab);
  return (
    <section className="card fr-log" aria-labelledby="fr-log-title">
      <div className="fr-log-head">
        <div>
          <h2 className="card-title" id="fr-log-title">What went out</h2>
          <p className="card-sub">Every email, newest first. Click one to read it.</p>
        </div>
        <div className="fr-seg fr-seg-sm" role="tablist" aria-label="Show">
          {(["all", "team", "fellows"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "on" : undefined} onClick={() => setTab(t)}>{t === "all" ? "All" : t === "team" ? "Team" : "Fellows"}</button>
          ))}
        </div>
      </div>
      {rows.length ? (
        <div className="fr-table-wrap">
          <table className="fr-table">
            <thead><tr><th>When</th><th>For</th><th>What</th><th>To</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((l) => (
                <Fragment key={l.id}>
                  <tr className={open === l.id ? "open" : undefined} onClick={() => setOpen(open === l.id ? null : l.id)}>
                    <td className="tnum">{when(l.sentAt ?? l.scheduledFor ?? l.createdAt, V.now)}</td>
                    <td><span className={`fr-tag fr-tag-${l.audience === "fellows" ? "fellows" : "team"}`}>{l.audience === "fellows" ? "Fellows" : "Team"}</span></td>
                    <td>{KIND[l.kind] ?? l.kind}{l.subject ? <small>{l.subject}</small> : null}</td>
                    <td>{l.toName}{l.mode === "test" && l.sentTo ? <small>Test: went to {l.sentTo}</small> : null}</td>
                    <td>{statusPill(l.status)}{l.error && l.status !== "sent" ? <small>{l.error}</small> : null}</td>
                  </tr>
                  {open === l.id && (l.body || l.reply) ? (
                    <tr className="fr-body"><td colSpan={5}><pre>{l.body ?? l.reply}</pre></td></tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="pd-muted">Nothing has gone out yet.</p>}
    </section>
  );
}
