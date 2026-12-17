// REFERRALS (17 Dec 2026, the owner: "have a portal called referrals, where I can see how referrals are performing
// ... How many people have clicked and created their own referral link? How many of the referral links have actually
// signed up? How many of them have got the credits?"). The rules and the words of the admin's /referrals page; the
// reads are referrals.server.ts. Read only: approving, rejecting and the settings stay on the student app's staff page
// (career-agent app/routes/admin.referrals.tsx), which this page links to.
//
// Where the numbers come from (career-agent app/lib/referrals):
// - career_referral_codes: one invite link a person. It is made the first time an invite is SHOWN to them, not when
//   they click, so "links made" is not "people who clicked". The click is a share (referral_shared).
// - career_journey_events: referral_seen (an invite piece was shown; once a person, a place and an India day),
//   referral_shared (copy or WhatsApp tapped), referral_link_opened (a browser opened /r/<code>).
// - career_referrals: one row a friend who signed up on a link. status signed_up (call not finished), held (finished,
//   waiting for staff), rewarded, rejected. counted_at: the friend finished the call and reached the desk.
//   inviter_days, inviter_credits, friend_days and friend_credits are what was given, set when rewarded.
//
// The rules:
// - A range is IST days, both ends in. Every step counts what happened in the range, so a friend who signed up before
//   it and finished the call in it is in "Finished the call" only.
// - Team and test accounts are left out unless "include internal" is on: an event by one, a referral whose inviter or
//   friend is one, a link opened in a browser that belongs to one.
// - A link opened by its own owner (signed in, or in a browser their account used) is not a friend: counted apart.
// - A share tapped with nobody signed in is a share (in the shares, by channel, day and place) but no person.
// - Friends signed up leaves out rows rejected as old_account or own_account, as the staff page does: nobody new came.
// No imports, so `node --test scripts/referrals-model.test.mjs` reads it as is.

export const STEPS = ["referral_seen", "referral_shared", "referral_link_opened"] as const;

/** REFERRALS went live on production on this IST day (the switch, 12 Dec 2026 09:49 IST). */
export const REFERRALS_LIVE_DAY = "2026-12-12";

/** career-agent's DEFAULT_SETTINGS: what a rewarded friend gives while career_referral_settings has no row. */
export const DEFAULT_REWARDS = { inviterDays: 3, inviterCredits: 10, friendDays: 3, friendCredits: 0 } as const;

export interface Rewards {
  inviterDays: number;
  inviterCredits: number;
  friendDays: number;
  friendCredits: number;
  /** no settings row: the code's defaults */
  isDefault: boolean;
}

/** Where an invite is shown or shared from (the link's ?w=, the events' where), with the staff page's names. */
export const PLACE_LABELS: Record<string, string> = {
  chip: "Top bar chip",
  menu: "Menu",
  invite: "Invite friends page",
  matches: "5 matches limit",
  upgrade: "Upgrade page",
  gate: "Locked pages (emails, search)",
  review: "After the call",
  popup: "Popup",
  stu: "Stu shared the link",
  wa: "Stu's WhatsApp",
  code: "Invite code box",
};
export const placeLabel = (k: string): string => PLACE_LABELS[k] ?? (k || "Not known");

/** How a link was shared (the link's ?c=). */
export const CHANNEL_LABELS: Record<string, string> = { wa: "WhatsApp", copy: "Copied the link", stu: "Stu shared it", other: "Other" };
export const channelLabel = (k: string): string => CHANNEL_LABELS[k] ?? (k || "Not known");

/** A friend's state in plain words. */
export const STATUS_LABELS: Record<string, string> = {
  signed_up: "Signed up, call not finished",
  held: "Finished the call, waiting for approval",
  rewarded: "Rewarded",
  rejected: "Not counted",
};
export const REASON_LABELS: Record<string, string> = {
  over_day: "over the daily limit on one link",
  same_device: "same browser as the inviter",
  review_all: "every referral waits for staff",
  old_account: "had an account before opening the link",
  own_account: "the inviter's own account",
  same_phone: "same phone number as the inviter",
  phone_reused: "phone number of an older account",
  abroad: "friends abroad are off",
  staff: "staff said no",
  taken_back: "reward taken back",
};
export function statusText(status: string, reason: string | null): string {
  const base = STATUS_LABELS[status] ?? status;
  const why = reason ? REASON_LABELS[reason] ?? reason : "";
  return why && status !== "rewarded" ? `${base} (${why})` : base;
}

// ------------------------------------------------------------------ input

/** Journey rows of the range, grouped by the server: one row a step, IST day, person or browser, place, channel and code. */
export interface EventRow {
  step: string;
  /** IST day */
  day: string;
  /** user id, when signed in */
  u: string | null;
  /** browser id (stu_vid) */
  v: string | null;
  place: string;
  channel: string;
  /** referral_link_opened: the code in the link */
  code: string;
  n: number;
}

export interface ReferralRow {
  id: number;
  inviter: string;
  friend: string;
  code: string;
  status: string;
  reason: string | null;
  via: string;
  /** epoch ms */
  signedUpAt: number;
  countedAt: number | null;
  rewardedAt: number | null;
  inviterDays: number;
  inviterCredits: number;
  friendDays: number;
  friendCredits: number;
}

export interface CodeRow {
  user: string;
  code: string;
  /** IST day the link was made */
  day: string;
  paused: boolean;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  internal: boolean;
}

export interface ReferralsInput {
  /** IST days, both in */
  start: string;
  end: string;
  /** count team and test accounts too */
  internal: boolean;
  events: EventRow[];
  /** every referral, any time */
  referrals: ReferralRow[];
  /** every invite link, any time */
  codes: CodeRow[];
  /** everyone the rows name, by user id */
  people: Record<string, Person>;
  /** browser id -> the accounts it belongs to, for the browsers that opened a link */
  browserUsers: Record<string, string[]>;
  rewards: Rewards;
}

// ------------------------------------------------------------------ output

export interface FunnelStep {
  key: "seen" | "shared" | "opened" | "signed_up" | "counted" | "rewarded";
  label: string;
  n: number;
  /** what n counts */
  unit: string;
  /** % of the step before, when both count the same kind of thing; null otherwise */
  pct: number | null;
  note: string;
}

export interface DayRow {
  day: string;
  seen: number;
  sharers: number;
  shares: number;
  opened: number;
  signedUp: number;
  counted: number;
  rewarded: number;
  /** email credits given that day (inviters and friends) */
  credits: number;
  /** Jobs plan days given that day (inviters and friends) */
  planDays: number;
}

export interface PlaceRow {
  key: string;
  label: string;
  seen: number;
  sharers: number;
  shares: number;
  opened: number;
}

export interface FriendRow {
  id: number;
  userId: string;
  name: string;
  email: string;
  status: string;
  reason: string | null;
  text: string;
  signedUpAt: number;
  countedAt: number | null;
  rewardedAt: number | null;
  /** what the inviter got for this friend (0 unless rewarded) */
  inviterDays: number;
  inviterCredits: number;
  /** what the friend got */
  friendDays: number;
  friendCredits: number;
}

export interface InviterRow {
  userId: string;
  name: string;
  email: string;
  code: string;
  paused: boolean;
  internal: boolean;
  /** in the range */
  shares: number;
  /** friends' browsers that opened their link in the range */
  opened: number;
  /** friends with a sign-up, a finished call or a reward in the range, newest first */
  friends: FriendRow[];
  /** friends rewarded in the range, and what this person got for them */
  rewarded: number;
  credits: number;
  planDays: number;
}

export interface Given {
  /** referrals rewarded in the range */
  rewarded: number;
  /** people who got something: inviters and friends */
  inviters: number;
  friends: number;
  inviterDays: number;
  inviterCredits: number;
  friendDays: number;
  friendCredits: number;
}

export interface ReferralsReport {
  start: string;
  end: string;
  rewards: Rewards;
  /** invite links: all there are, made in the range, paused now */
  links: { total: number; inRange: number; paused: number };
  funnel: FunnelStep[];
  shares: { total: number; byChannel: { key: string; label: string; n: number }[] };
  /** link opens in the range: friends' browsers, the links they opened, and owners opening their own (not friends) */
  opens: { friends: number; links: number; own: number };
  /** of the friends who signed up in the range, where they are now */
  signedUp: { n: number; inviters: number; waitingCall: number; held: number; rewarded: number; rejected: number; notNew: number };
  given: Given;
  /** referrals waiting for staff now (any day) */
  heldNow: number;
  /** everything since the start, the same rules: for the line under the cards */
  allTime: { signedUp: number; inviters: number; counted: number; rewarded: number; inviterCredits: number; friendCredits: number; inviterDays: number; friendDays: number };
  places: PlaceRow[];
  days: DayRow[];
  inviters: InviterRow[];
  /** team and test accounts left out of the range's numbers (0 when they are included) */
  internalOut: { people: number; referrals: number };
}

/** What the credits ledger and the plan grants say was given in the range: the check on the referral rows' own sums. */
export interface Ledger {
  /** career_outreach_credits, reason referral: credits added less credits taken back, and the people */
  credits: number;
  creditPeople: number;
  /** career_plan_grants, source referral: grants made in the range, the people, and how many were revoked since */
  grants: number;
  grantPeople: number;
  revoked: number;
}

export interface ReferralsEnvelope {
  generatedAt: string;
  /** this database: staging or production */
  env: string;
  ms: number;
  internal: boolean;
  /** false: this database has no referral tables yet */
  live: boolean;
  /** the range has more rows than the page reads at once */
  capped: boolean;
  report: ReferralsReport | null;
  ledger: Ledger | null;
  /** the student app's staff page, where a referral is approved or rejected */
  staffUrl: string;
}

// ------------------------------------------------------------------ helpers

const IST_MS = 330 * 60_000;
export const istDay = (ms: number): string => new Date(ms + IST_MS).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const dayRange = (start: string, end: string): string[] => {
  const out: string[] = [];
  for (let d = start; d <= end && out.length < 800; d = addDays(d, 1)) out.push(d);
  return out;
};
export const pct = (n: number, of: number): number | null => (of > 0 ? Math.round((n / of) * 1000) / 10 : null);

/** A sign-up that brought nobody new: the staff page leaves these out of "signed up" too. */
export const notNew = (r: Pick<ReferralRow, "status" | "reason">): boolean => r.status === "rejected" && (r.reason === "old_account" || r.reason === "own_account");

// ------------------------------------------------------------------ the report

export function buildReferrals(x: ReferralsInput): ReferralsReport {
  const inRange = (day: string | null) => day != null && day >= x.start && day <= x.end;
  const isInternal = (id: string | null | undefined) => Boolean(id && x.people[id]?.internal);
  const out = (id: string | null | undefined) => !x.internal && isInternal(id);
  const who = (id: string) => x.people[id] ?? { id, name: "", email: "", internal: false };

  const ownerOf = new Map(x.codes.map((c) => [c.code, c.user]));
  const codeOf = new Map(x.codes.map((c) => [c.user, c]));
  const leftOut = new Set<string>();

  // ---- invite links
  const codes = x.codes.filter((c) => !out(c.user));
  const links = { total: codes.length, inRange: codes.filter((c) => inRange(c.day)).length, paused: codes.filter((c) => c.paused).length };

  // ---- journey rows of the range
  interface Day { seen: Set<string>; sharers: Set<string>; shares: number; opened: Set<string>; signedUp: number; counted: number; rewarded: number; credits: number; planDays: number }
  const days = new Map<string, Day>();
  const dayOf = (day: string): Day => {
    let d = days.get(day);
    if (!d) days.set(day, (d = { seen: new Set(), sharers: new Set(), shares: 0, opened: new Set(), signedUp: 0, counted: 0, rewarded: 0, credits: 0, planDays: 0 }));
    return d;
  };
  interface Place { seen: Set<string>; sharers: Set<string>; shares: number; opened: Set<string> }
  const places = new Map<string, Place>();
  const placeOf = (k: string): Place => {
    let p = places.get(k);
    if (!p) places.set(k, (p = { seen: new Set(), sharers: new Set(), shares: 0, opened: new Set() }));
    return p;
  };
  const seen = new Set<string>();
  const sharers = new Set<string>();
  const channels = new Map<string, number>();
  let shares = 0;
  let noPerson = 0;
  const friendBrowsers = new Set<string>();
  const ownBrowsers = new Set<string>();
  const linksOpened = new Set<string>();
  const sharesBy = new Map<string, number>();
  const openedBy = new Map<string, Set<string>>();

  for (const e of x.events) {
    if (!inRange(e.day)) continue;
    if (e.step === "referral_seen" || e.step === "referral_shared") {
      if (!e.u) {
        // A share tapped with nobody signed in (2 of 103 on 17 Dec 2026): a share, with no person to count.
        if (e.step === "referral_shared") {
          shares += e.n;
          noPerson += e.n;
          channels.set(e.channel, (channels.get(e.channel) ?? 0) + e.n);
          dayOf(e.day).shares += e.n;
          placeOf(e.place).shares += e.n;
        }
        continue;
      }
      if (out(e.u)) {
        leftOut.add(e.u);
        continue;
      }
      if (e.step === "referral_seen") {
        seen.add(e.u);
        dayOf(e.day).seen.add(e.u);
        placeOf(e.place).seen.add(e.u);
      } else {
        sharers.add(e.u);
        shares += e.n;
        channels.set(e.channel, (channels.get(e.channel) ?? 0) + e.n);
        const d = dayOf(e.day);
        d.sharers.add(e.u);
        d.shares += e.n;
        const p = placeOf(e.place);
        p.sharers.add(e.u);
        p.shares += e.n;
        sharesBy.set(e.u, (sharesBy.get(e.u) ?? 0) + e.n);
      }
    } else if (e.step === "referral_link_opened") {
      const browser = e.v ?? (e.u ? `u:${e.u}` : null);
      if (!browser) continue;
      const accounts = [...new Set([...(e.u ? [e.u] : []), ...(e.v ? x.browserUsers[e.v] ?? [] : [])])];
      if (accounts.some((a) => out(a))) {
        for (const a of accounts) if (isInternal(a)) leftOut.add(a);
        continue;
      }
      const owner = ownerOf.get(e.code);
      if (owner && out(owner)) continue;
      if (owner && accounts.includes(owner)) {
        ownBrowsers.add(browser);
        continue;
      }
      friendBrowsers.add(browser);
      if (e.code) linksOpened.add(e.code);
      dayOf(e.day).opened.add(browser);
      placeOf(e.place).opened.add(browser);
      if (owner) (openedBy.get(owner) ?? openedBy.set(owner, new Set()).get(owner)!).add(browser);
    }
  }
  // A browser that opened a friend's link and its own owner's link is a friend's browser.
  for (const b of friendBrowsers) ownBrowsers.delete(b);

  // ---- referrals
  const refs: ReferralRow[] = [];
  let refsOut = 0;
  for (const r of x.referrals) {
    if (out(r.inviter) || out(r.friend)) {
      if (inRange(istDay(r.signedUpAt)) || (r.countedAt != null && inRange(istDay(r.countedAt))) || (r.rewardedAt != null && inRange(istDay(r.rewardedAt)))) refsOut++;
      continue;
    }
    refs.push(r);
  }
  const signed = refs.filter((r) => inRange(istDay(r.signedUpAt)));
  const signedNew = signed.filter((r) => !notNew(r));
  const counted = refs.filter((r) => r.countedAt != null && inRange(istDay(r.countedAt)) && !notNew(r));
  const rewarded = refs.filter((r) => r.status === "rewarded" && r.rewardedAt != null && inRange(istDay(r.rewardedAt)));
  for (const r of signedNew) dayOf(istDay(r.signedUpAt)).signedUp++;
  for (const r of counted) dayOf(istDay(r.countedAt!)).counted++;
  for (const r of rewarded) {
    const d = dayOf(istDay(r.rewardedAt!));
    d.rewarded++;
    d.credits += r.inviterCredits + r.friendCredits;
    d.planDays += r.inviterDays + r.friendDays;
  }
  const sum = (rows: ReferralRow[], f: (r: ReferralRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const given: Given = {
    rewarded: rewarded.length,
    inviters: new Set(rewarded.filter((r) => r.inviterDays > 0 || r.inviterCredits > 0).map((r) => r.inviter)).size,
    friends: new Set(rewarded.filter((r) => r.friendDays > 0 || r.friendCredits > 0).map((r) => r.friend)).size,
    inviterDays: sum(rewarded, (r) => r.inviterDays),
    inviterCredits: sum(rewarded, (r) => r.inviterCredits),
    friendDays: sum(rewarded, (r) => r.friendDays),
    friendCredits: sum(rewarded, (r) => r.friendCredits),
  };
  const everNew = refs.filter((r) => !notNew(r));
  const everRewarded = refs.filter((r) => r.status === "rewarded");
  const allTime = {
    signedUp: everNew.length,
    inviters: new Set(everNew.map((r) => r.inviter)).size,
    counted: everNew.filter((r) => r.countedAt != null).length,
    rewarded: everRewarded.length,
    inviterCredits: sum(everRewarded, (r) => r.inviterCredits),
    friendCredits: sum(everRewarded, (r) => r.friendCredits),
    inviterDays: sum(everRewarded, (r) => r.inviterDays),
    friendDays: sum(everRewarded, (r) => r.friendDays),
  };

  // ---- the funnel
  const copy = channels.get("copy") ?? 0;
  const wa = channels.get("wa") ?? 0;
  const otherShares = shares - copy - wa;
  const shareNote = shares
    ? `${shares} share${shares === 1 ? "" : "s"}: ${copy} copied the link, ${wa} opened WhatsApp${otherShares > 0 ? `, ${otherShares} another way` : ""}${noPerson > 0 ? `; ${noPerson} of them with nobody signed in` : ""}`
    : "nobody tapped copy or WhatsApp";
  const outcomes = counted.reduce(
    (a, r) => {
      if (r.status === "rewarded") a.rewarded++;
      else if (r.status === "held") a.held++;
      else if (r.status === "rejected") a.rejected++;
      return a;
    },
    { rewarded: 0, held: 0, rejected: 0 },
  );
  const funnel: FunnelStep[] = [
    { key: "seen", label: "Saw the invite", n: seen.size, unit: "people", pct: null, note: "an invite was shown to them; their link is made at that moment" },
    { key: "shared", label: "Shared their link", n: sharers.size, unit: "people", pct: pct(sharers.size, seen.size), note: shareNote },
    {
      key: "opened", label: "Friends opened a link", n: friendBrowsers.size, unit: "browsers", pct: null,
      note: `${linksOpened.size} link${linksOpened.size === 1 ? "" : "s"} opened${ownBrowsers.size ? `; ${ownBrowsers.size} more opened their own link, not counted` : ""}`,
    },
    {
      key: "signed_up", label: "Friends signed up", n: signedNew.length, unit: "friends", pct: pct(signedNew.length, friendBrowsers.size),
      note: `on ${new Set(signedNew.map((r) => r.inviter)).size} ${new Set(signedNew.map((r) => r.inviter)).size === 1 ? "person's link" : "people's links"}`,
    },
    {
      key: "counted", label: "Finished the call", n: counted.length, unit: "friends", pct: pct(counted.length, signedNew.length),
      note: counted.length ? `${outcomes.rewarded} rewarded, ${outcomes.held} waiting for approval, ${outcomes.rejected} not counted` : "a friend counts once the call is done and they reach the desk",
    },
    {
      key: "rewarded", label: "Rewarded", n: rewarded.length, unit: "friends", pct: pct(rewarded.length, counted.length),
      note: rewarded.length ? `${given.inviters} inviter${given.inviters === 1 ? "" : "s"} and ${given.friends} friend${given.friends === 1 ? "" : "s"} got their gift` : "nothing given in this range",
    },
  ];

  // ---- by place
  const placeRows: PlaceRow[] = [...places.entries()]
    .map(([key, p]) => ({ key, label: placeLabel(key), seen: p.seen.size, sharers: p.sharers.size, shares: p.shares, opened: p.opened.size }))
    .sort((a, b) => b.seen - a.seen || b.shares - a.shares || b.opened - a.opened || a.key.localeCompare(b.key));

  // ---- by day, newest first, from the first day anything happened
  const active = [...days.keys()].sort();
  const firstDay = active[0];
  const dayRows: DayRow[] = firstDay
    ? dayRange(firstDay > x.start ? firstDay : x.start, x.end).reverse().map((day) => {
        const d = days.get(day);
        return {
          day, seen: d?.seen.size ?? 0, sharers: d?.sharers.size ?? 0, shares: d?.shares ?? 0, opened: d?.opened.size ?? 0,
          signedUp: d?.signedUp ?? 0, counted: d?.counted ?? 0, rewarded: d?.rewarded ?? 0, credits: d?.credits ?? 0, planDays: d?.planDays ?? 0,
        };
      })
    : [];

  // ---- inviters: anyone who shared, whose link a friend opened, or with a friend who moved in the range
  const moved = (r: ReferralRow) => inRange(istDay(r.signedUpAt)) || (r.countedAt != null && inRange(istDay(r.countedAt))) || (r.rewardedAt != null && inRange(istDay(r.rewardedAt)));
  const friendsOf = new Map<string, ReferralRow[]>();
  for (const r of refs) if (moved(r)) (friendsOf.get(r.inviter) ?? friendsOf.set(r.inviter, []).get(r.inviter)!).push(r);
  const ids = new Set<string>([...sharesBy.keys(), ...openedBy.keys(), ...friendsOf.keys()]);
  const inviters: InviterRow[] = [...ids].map((id) => {
    const p = who(id);
    const c = codeOf.get(id);
    const fr = (friendsOf.get(id) ?? []).sort((a, b) => b.signedUpAt - a.signedUpAt);
    const won = fr.filter((r) => r.status === "rewarded" && r.rewardedAt != null && inRange(istDay(r.rewardedAt)));
    return {
      userId: id, name: p.name, email: p.email, code: c?.code ?? fr[0]?.code ?? "", paused: Boolean(c?.paused), internal: p.internal,
      shares: sharesBy.get(id) ?? 0, opened: openedBy.get(id)?.size ?? 0,
      friends: fr.map((r) => {
        const f = who(r.friend);
        const got = r.status === "rewarded";
        return {
          id: r.id, userId: r.friend, name: f.name, email: f.email, status: r.status, reason: r.reason, text: statusText(r.status, r.reason),
          signedUpAt: r.signedUpAt, countedAt: r.countedAt, rewardedAt: r.rewardedAt,
          inviterDays: got ? r.inviterDays : 0, inviterCredits: got ? r.inviterCredits : 0, friendDays: got ? r.friendDays : 0, friendCredits: got ? r.friendCredits : 0,
        };
      }),
      rewarded: won.length, credits: sum(won, (r) => r.inviterCredits), planDays: sum(won, (r) => r.inviterDays),
    };
  }).sort((a, b) => b.rewarded - a.rewarded || b.friends.length - a.friends.length || b.opened - a.opened || b.shares - a.shares || a.userId.localeCompare(b.userId));

  return {
    start: x.start, end: x.end, rewards: x.rewards, links, funnel,
    shares: {
      total: shares,
      byChannel: [...channels.entries()].map(([key, n]) => ({ key, label: channelLabel(key), n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key)),
    },
    opens: { friends: friendBrowsers.size, links: linksOpened.size, own: ownBrowsers.size },
    signedUp: {
      n: signedNew.length, inviters: new Set(signedNew.map((r) => r.inviter)).size,
      waitingCall: signedNew.filter((r) => r.status === "signed_up").length, held: signedNew.filter((r) => r.status === "held").length,
      rewarded: signedNew.filter((r) => r.status === "rewarded").length, rejected: signedNew.filter((r) => r.status === "rejected").length,
      notNew: signed.length - signedNew.length,
    },
    given,
    heldNow: refs.filter((r) => r.status === "held").length,
    allTime, places: placeRows, days: dayRows, inviters,
    internalOut: { people: leftOut.size, referrals: refsOut },
  };
}

/** "3 days and 10 email credits", "3 days", "nothing": a gift in words. */
export function giftText(days: number, credits: number): string {
  const parts = [days > 0 ? `${days} Jobs plan day${days === 1 ? "" : "s"}` : "", credits > 0 ? `${credits} email credit${credits === 1 ? "" : "s"}` : ""].filter(Boolean);
  return parts.join(" and ") || "nothing";
}
