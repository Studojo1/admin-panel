// Server side of the Referrals page (model.ts has the rules and the words). Read only, a short statement timeout, and
// every journey read goes through career_journey_events_step_idx (step, at): the three referral steps of the range,
// grouped. The referral tables are small and read whole. Who is a team or test account comes from the Stu dataset the
// other Stu pages share (data.server.ts stuData), so the exclusions match theirs; an account it does not hold is read
// from public."user" for its flag. Nothing is written: approvals and settings live on the student app's staff page.
import { sql, type SQL } from "drizzle-orm";
import db from "~/lib/db.server";
import { swrCache } from "~/lib/swr-cache";
import { internalReason, stuData, testUsers } from "~/lib/stu/data.server";
import {
  type CodeRow, type EventRow, type Ledger, type Person, type ReferralRow, type ReferralsEnvelope, type Rewards, DEFAULT_REWARDS, STEPS, addDays, buildReferrals,
} from "./model";

const J = "career_agent.career_journey_events";
const EVENT_CAP = 200_000;
const REFERRAL_CAP = 20_000;
const CODE_CAP = 200_000;

async function read<T>(fn: (q: (s: SQL) => Promise<any[]>) => Promise<T>): Promise<T> {
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
      return fn(async (s) => (await tx.execute(s)).rows as any[]);
    },
    { accessMode: "read only" },
  );
}

const lit = (xs: readonly string[]) => `ARRAY[${xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(",")}]::text[]`;
const ms = (x: string) => `(extract(epoch from (${x})) * 1000)::float8`;
const istDaySql = (x: string) => `to_char((${x}) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
/** Browser ids are the site's stu_vid and user ids are ours: letters, digits, _ and -, so a comma list is safe. */
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const num = (v: unknown) => Number(v ?? 0) || 0;

/** A report under a minute old is served as is; up to 5 minutes old it is served at once and rebuilt in the background. */
const reports = swrCache<ReferralsEnvelope>({
  freshMs: 60_000, maxStaleMs: 5 * 60_000, max: 40,
  onError: (k, err) => console.error("[referrals] background rebuild failed, serving the last copy", k, err),
});

export async function referralsReport(start: string, end: string, internal: boolean, fresh: boolean): Promise<ReferralsEnvelope> {
  const t0 = Date.now();
  const out = await reports.get(`${start}|${end}|${internal ? 1 : 0}`, () => build(start, end, internal, fresh), fresh);
  return { ...out, ms: Date.now() - t0 };
}

const STAFF_URL = { production: "https://platform.studojo.com/admin/referrals", staging: "https://platform.studojo.pro/admin/referrals" } as const;

async function build(start: string, end: string, internal: boolean, fresh: boolean): Promise<ReferralsEnvelope> {
  const t0 = Date.now();
  const from = `${start}T00:00:00+05:30`;
  const to = `${addDays(end, 1)}T00:00:00+05:30`;
  const [d, base] = await Promise.all([
    stuData(fresh),
    read(async (q) => {
      const reg = (await q(sql`
        SELECT to_regclass('career_agent.career_journey_events') IS NOT NULL AS j,
               to_regclass('career_agent.career_referrals') IS NOT NULL AS r,
               to_regclass('career_agent.career_referral_codes') IS NOT NULL AS c,
               to_regclass('career_agent.career_referral_settings') IS NOT NULL AS s,
               to_regclass('career_agent.career_outreach_credits') IS NOT NULL AS oc,
               to_regclass('career_agent.career_plan_grants') IS NOT NULL AS pg,
               current_database() AS db`))[0] ?? {};
      const env: "staging" | "production" = /staging/i.test(String(reg.db ?? "")) ? "staging" : "production";
      if (!reg.r || !reg.c) return { env, live: false as const };
      // Production's log holds production rows only; the filter keeps it so if another environment ever writes here.
      const envOnly = env === "production" ? sql` AND env = 'prod'` : sql``;
      const events = reg.j
        ? await q(sql`
            SELECT step, ${sql.raw(istDaySql("at"))} AS day, user_id AS u, visitor_id AS v,
                   coalesce(left(props->>'where', 24), '') AS place, coalesce(left(props->>'channel', 16), '') AS channel,
                   coalesce(left(props->>'code', 24), '') AS code, count(*)::int AS n
              FROM ${sql.raw(J)}
             WHERE step = ANY(${sql.raw(lit(STEPS))}) AND at >= ${from}::timestamptz AND at < ${to}::timestamptz${envOnly}
             GROUP BY 1, 2, 3, 4, 5, 6, 7
             LIMIT ${EVENT_CAP + 1}`)
        : [];
      const referrals = await q(sql`
        SELECT id, inviter_id, friend_id, code, status, reason, via,
               ${sql.raw(ms("signed_up_at"))} AS signed_up_at, ${sql.raw(ms("counted_at"))} AS counted_at, ${sql.raw(ms("rewarded_at"))} AS rewarded_at,
               inviter_days, inviter_credits, friend_days, friend_credits
          FROM career_agent.career_referrals ORDER BY id DESC LIMIT ${REFERRAL_CAP + 1}`);
      const codes = await q(sql`
        SELECT user_id, code, ${sql.raw(istDaySql("created_at"))} AS day, paused_at IS NOT NULL AS paused
          FROM career_agent.career_referral_codes LIMIT ${CODE_CAP + 1}`);
      const settings = reg.s
        ? (await q(sql`SELECT inviter_days, inviter_credits, friend_days, friend_credits FROM career_agent.career_referral_settings WHERE id = 1`))[0] ?? null
        : null;
      const credits = reg.oc
        ? await q(sql`SELECT user_id, delta FROM career_agent.career_outreach_credits
                       WHERE reason = 'referral' AND created_at >= ${from}::timestamptz AND created_at < ${to}::timestamptz LIMIT 50000`)
        : null;
      const grants = reg.pg
        ? await q(sql`SELECT user_id, revoked_at IS NOT NULL AS revoked FROM career_agent.career_plan_grants
                       WHERE source = 'referral' AND created_at >= ${from}::timestamptz AND created_at < ${to}::timestamptz LIMIT 50000`)
        : null;
      // The accounts behind the browsers that opened a link: to tell an owner opening their own link, and a team browser.
      const browsers = [...new Set(events.filter((e) => e.step === "referral_link_opened" && e.v).map((e) => String(e.v)))].filter((v) => ID_RE.test(v));
      const links = browsers.length && reg.j
        ? await q(sql`SELECT DISTINCT visitor_id AS v, user_id AS u FROM ${sql.raw(J)}
                       WHERE visitor_id = ANY(string_to_array(${browsers.join(",")}, ',')) AND user_id IS NOT NULL LIMIT 50000`)
        : [];
      return { env, live: true as const, events, referrals, codes, settings, credits, grants, links };
    }),
  ]);

  const staffUrl = STAFF_URL[base.env];
  if (!base.live) {
    return { generatedAt: new Date().toISOString(), env: base.env, ms: Date.now() - t0, internal, live: false, capped: false, report: null, ledger: null, staffUrl };
  }

  const events: EventRow[] = base.events.slice(0, EVENT_CAP).map((e) => ({
    step: String(e.step), day: String(e.day), u: e.u == null ? null : String(e.u), v: e.v == null ? null : String(e.v),
    place: String(e.place ?? ""), channel: String(e.channel ?? ""), code: String(e.code ?? ""), n: num(e.n),
  }));
  const referrals: ReferralRow[] = base.referrals.slice(0, REFERRAL_CAP).map((r) => ({
    id: num(r.id), inviter: String(r.inviter_id), friend: String(r.friend_id), code: String(r.code ?? ""), status: String(r.status), reason: r.reason == null ? null : String(r.reason),
    via: String(r.via ?? ""), signedUpAt: num(r.signed_up_at), countedAt: r.counted_at == null ? null : num(r.counted_at), rewardedAt: r.rewarded_at == null ? null : num(r.rewarded_at),
    inviterDays: num(r.inviter_days), inviterCredits: num(r.inviter_credits), friendDays: num(r.friend_days), friendCredits: num(r.friend_credits),
  }));
  const codes: CodeRow[] = base.codes.slice(0, CODE_CAP).map((c) => ({ user: String(c.user_id), code: String(c.code), day: String(c.day), paused: Boolean(c.paused) }));
  const browserUsers: Record<string, string[]> = {};
  for (const l of base.links) (browserUsers[String(l.v)] ??= []).push(String(l.u));

  // Everyone the rows name: from the Stu dataset; an account it does not hold is read for its flag and its name.
  const known = new Map(d.users.map((u) => [u.id, u]));
  const ids = new Set<string>();
  for (const e of events) if (e.u) ids.add(e.u);
  for (const r of referrals) ids.add(r.inviter).add(r.friend);
  for (const c of codes) ids.add(c.user);
  for (const us of Object.values(browserUsers)) for (const u of us) ids.add(u);
  for (const r of base.credits ?? []) ids.add(String(r.user_id));
  for (const r of base.grants ?? []) ids.add(String(r.user_id));
  const people: Record<string, Person> = {};
  const unknown: string[] = [];
  for (const id of ids) {
    const u = known.get(id);
    if (u) people[id] = { id, name: u.name ?? "", email: u.email ?? "", internal: Boolean(u.internal) };
    else if (ID_RE.test(id)) unknown.push(id);
  }
  if (unknown.length) {
    const tests = testUsers();
    for (let k = 0; k < unknown.length; k += 2000) {
      const list = unknown.slice(k, k + 2000).join(",");
      const rows = await read((q) => q(sql`SELECT id, email, name, role FROM public."user" WHERE id = ANY(string_to_array(${list}, ','))`));
      for (const r of rows) {
        people[String(r.id)] = {
          id: String(r.id), name: String(r.name ?? ""), email: String(r.email ?? ""),
          internal: Boolean(internalReason({ id: String(r.id), email: r.email ?? null, role: r.role ?? null }, tests)),
        };
      }
    }
  }

  const s = base.settings;
  const rewards: Rewards = s
    ? { inviterDays: num(s.inviter_days), inviterCredits: num(s.inviter_credits), friendDays: num(s.friend_days), friendCredits: num(s.friend_credits), isDefault: false }
    : { ...DEFAULT_REWARDS, isDefault: true };

  const report = buildReferrals({ start, end, internal, events, referrals, codes, people, browserUsers, rewards });

  const counts = (id: unknown) => internal || !people[String(id)]?.internal;
  const cr = (base.credits ?? []).filter((r) => counts(r.user_id));
  const gr = (base.grants ?? []).filter((r) => counts(r.user_id));
  const ledger: Ledger | null = base.credits == null && base.grants == null ? null : {
    credits: cr.reduce((a, r) => a + num(r.delta), 0), creditPeople: new Set(cr.map((r) => String(r.user_id))).size,
    grants: gr.length, grantPeople: new Set(gr.map((r) => String(r.user_id))).size, revoked: gr.filter((r) => r.revoked).length,
  };

  return {
    generatedAt: new Date().toISOString(), env: base.env, ms: Date.now() - t0, internal, live: true,
    capped: base.events.length > EVENT_CAP || base.referrals.length > REFERRAL_CAP || base.codes.length > CODE_CAP,
    report, ledger, staffUrl,
  };
}
