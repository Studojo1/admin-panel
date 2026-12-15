// node --test scripts/fellowship-desk.test.mjs
// FELLOWSHIP DESK (audit, 12 Dec 2026): the calendar and dashboard's rules, run as the admin runs them
// (app/lib/fellowship-desk.ts has no database), plus checks that the server code is wired to them. Every person,
// post and date here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  POST_MAX,
  appendNote,
  approvableByPerson,
  checkPosts,
  creatorStats,
  emailHtml,
  isApprovable,
  isMissMove,
  missDays,
  missedOn,
  onPostingDay,
  pastDue,
  postVersion,
  problemWith,
  rulesFor,
  sameVersion,
  standing,
  textVersion,
  weekOf,
} from "../app/lib/fellowship-desk.ts";

const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const SERVER = src("app/lib/fellowship.server.ts");
const CALENDAR = src("app/routes/fellowship-calendar.tsx");
const POST_ROUTE = src("app/routes/api.ugc-creators.$id.tsx");
const CAL_ROUTE = src("app/routes/api.fellowship-calendar.tsx");
const AGENT_ROUTE = src("app/routes/api.agent.$.tsx");
/** The body of one function in a source file, from its declaration to the next top-level declaration. */
const fn = (text, name) => {
  const at = text.search(new RegExp(`\\n(export )?(async )?function ${name}\\(`));
  assert.ok(at >= 0, `${name} is in the file`);
  const rest = text.slice(at + 1);
  const end = rest.slice(1).search(/\n(export |async function |function |const |\/\*\*|\/\/ -{10})/);
  return end < 0 ? rest : rest.slice(0, end + 1);
};

// Friday 11 Dec 2026, in the week Wednesday 9 to Tuesday 15 Dec.
const TODAY = "2026-12-11";
const NOW = Date.parse("2026-12-11T06:00:00Z");
const at = (day, hh = "19") => `${day}T${hh}:00:00Z`; // 19:00 UTC is half past midnight the next day in India
const post = (id, due, o = {}) => ({ id, status: "ready", due, planned: null, kind: "personal", copiedAt: null, postedAt: null, metricsAt: null, impressions: null, review: null, ...o });

// ---------------------------------------------------------------- 1. versions

test("1. a save carries the version it opened; anything else is stale", () => {
  assert.equal(sameVersion("2026-12-11T05:00:00.123Z", "2026-12-11T05:00:00.123Z"), true);
  assert.equal(sameVersion("2026-12-11T05:00:00.123Z", "2026-12-11T05:30:00.000Z"), false, "Claude revised it since");
  assert.equal(sameVersion(undefined, "2026-12-11T05:00:00.123Z"), false, "a page opened before versions is stale too");
  assert.equal(sameVersion("", ""), false);
  const p = { title: "Six hackathons", body: "Six hackathons and six losses taught me this.", kind: "personal", due: "2026-12-14" };
  assert.equal(postVersion(p), postVersion({ ...p }));
  for (const change of [{ title: "Seven" }, { body: p.body + " Really." }, { kind: "studojo" }, { due: "2026-12-15" }]) {
    assert.notEqual(postVersion({ ...p, ...change }), postVersion(p), `${Object.keys(change)[0]} changes the version`);
  }
  assert.notEqual(textVersion("Notes from the call."), textVersion("Notes from the call.\n\nAdded by Claude: more."));
});

test("1. the server refuses a draft save, approve or send-back over a newer draft, and a version decision over a newer version", () => {
  assert.match(fn(SERVER, "teamEdit"), /if \(!sameVersion\(input\.version, d\.updatedAt\)\) throw new Refused\(DRAFT_CHANGED, 409\)/);
  for (const f of ["saveDraft", "sendBack", "approveDraft"]) assert.match(fn(SERVER, f), /teamEdit\(tx, d, input, by/, `${f} goes through teamEdit`);
  for (const f of ["approveVersion", "keepOriginal"]) assert.match(fn(SERVER, f), /if \(!sameVersion\(seenAt, p\.fellowVersion\.at\)\) throw new Refused\(NEWER_VERSION/, f);
  assert.match(CAL_ROUTE, /approveVersion\(id, body\.text, by, body\.seenAt\)/);
  assert.match(CAL_ROUTE, /keepOriginal\(id, body\.reply, by, body\.seenAt\)/);
  // The page sends what it opened.
  assert.match(CALENDAR, /version: dirty \? base\.current : d\.updatedAt/, "drafts: the version the edits began from");
  assert.match(CALENDAR, /act\(\{ \.\.\.b, seenAt \}, done\)/, "the fellow's version box");
  assert.match(CALENDAR, /intent: "update-post", postId: existing\.id, [^}]*version: baseVersion/, "the post editor");
});

test("1. update-post compares the post's version under the fellow's lock", () => {
  assert.match(POST_ROUTE, /SELECT id FROM ugc_creators WHERE id = \$\{id\} FOR UPDATE/);
  assert.match(POST_ROUTE, /if \(!sameVersion\(body\.version, postVersion\(post\)\)\)/);
  // The same fields, read the same way, as the calendar's version (toPost).
  assert.match(POST_ROUTE, /SELECT status, title, body, kind, to_char\(due_date, 'YYYY-MM-DD'\) AS due FROM ugc_creator_posts/);
  assert.match(SERVER, /version: postVersion\(\{ title: String\(r\.title\), body: String\(r\.body\), kind: String\(r\.kind\), due: String\(r\.due\) \}\)/);
});

// ---------------------------------------------------------------- 2. misses after the queue moved them

test("2. a miss is read from the queue's moves: only \"missed\" is one", () => {
  assert.equal(isMissMove({ from: "2026-12-09", to: "2026-12-10", at: at("2026-12-09"), why: "missed" }), true);
  for (const why of ["pushed", "studojo first", "off day", "paused", "waiting"]) {
    assert.equal(isMissMove({ from: "2026-12-09", to: "2026-12-10", at: at("2026-12-09"), why }), false, why);
  }
  // Before moves said why: a miss when its day had passed, not a move the team made ahead of time.
  assert.equal(isMissMove({ from: "2026-12-09", to: "2026-12-10", at: at("2026-12-09") }), true);
  assert.equal(isMissMove({ from: "2026-12-09", to: "2026-12-16", at: "2026-12-08T06:00:00Z" }), false);
});

// Wednesday's post was missed twice and is now due today; Thursday's was pushed back to make room.
const MISSED = post(1, "2026-12-11", { planned: "2026-12-09", review: { moved: [
  { from: "2026-12-09", to: "2026-12-10", at: at("2026-12-09"), why: "missed" },
  { from: "2026-12-10", to: "2026-12-11", at: at("2026-12-10"), why: "missed" },
] } });
const PUSHED = post(2, "2026-12-14", { planned: "2026-12-10", review: { moved: [{ from: "2026-12-10", to: "2026-12-14", at: at("2026-12-09"), why: "pushed" }] } });

test("2. a post the queue moved up is still missed, and past due until it's up", () => {
  assert.deepEqual(missDays(MISSED, TODAY), ["2026-12-09", "2026-12-10"]);
  assert.equal(missedOn(MISSED, TODAY), "2026-12-09");
  assert.equal(pastDue(MISSED, TODAY), true);
  assert.equal(missedOn(PUSHED, TODAY), null, "pushed back isn't missed");
  assert.equal(pastDue({ ...MISSED, status: "posted" }, TODAY), false, "posted late: the miss stays, past due doesn't");
  assert.deepEqual(missDays({ ...MISSED, status: "posted" }, TODAY), ["2026-12-09", "2026-12-10"]);
  assert.equal(pastDue({ ...MISSED, status: "blocked" }, TODAY), false, "on hold is the team's, never past due");
  assert.equal(missedOn(post(3, "2026-12-10"), TODAY), "2026-12-10", "not moved yet: its own day");
});

test("2. standing: missed and at risk count the queue's misses (they were always 0)", () => {
  const st = standing([MISSED, PUSHED, post(4, "2026-12-15", { kind: "studojo" })], TODAY, 5, false, NOW);
  assert.equal(st.thisWeek.due, 3);
  assert.equal(st.thisWeek.missed, 1);
  assert.equal(st.atRisk, true);
  assert.equal(standing([PUSHED], TODAY, 5, false, NOW).atRisk, false, "nothing missed yet");
});

test("2. the dashboard counts past due and misses the same way", () => {
  const dash = fn(SERVER, "programmeDashboard");
  assert.match(dash, /missed: weekPosts\.filter\(\(p\) => pastDue\(p, today\)\)\.length/);
  assert.match(dash, /const overdue = held\.filter\(\(p\) => p\.status === "ready" && pastDue\(p, today\)\)/);
  assert.match(dash, /overdueThisWeek: overdue\.filter\(\(p\) => weekOf\(missedOn\(p, today\)!\) === thisWeek\)/);
  assert.match(dash, /due: held\.filter\(\(p\) => p\.due === d \|\| missedOnDay\(p, d\)\)\.length/, "a day shows the posts missed on it");
  assert.match(dash, /pastDue\(p, today\) \? "missed"/, "the week's dots");
  assert.doesNotMatch(dash, /p\.due < today/, "never a due date in the past");
  assert.match(CALENDAR, /m\.from === date && isMissMove\(m\)/, "the week grid shows only real misses");
  assert.match(CALENDAR, /m\.why \? m\.why === "missed" : m\.from < istDay\(m\.at\)/);
});

// ---------------------------------------------------------------- 3. paused fellows

test("3. a paused fellow's open posts aren't due, missed or at risk; their weeks still count as they stand", () => {
  const posts = [MISSED, PUSHED, post(5, "2026-12-02", { status: "posted", postedAt: "2026-12-02T05:00:00Z" })];
  const st = standing(posts, TODAY, 5, true, NOW);
  assert.deepEqual(st.thisWeek, { due: 0, posted: 0, missed: 0 });
  assert.equal(st.atRisk, false);
  assert.deepEqual([st.run, st.completedWeeks], [standing(posts, TODAY, 5, false, NOW).run, standing(posts, TODAY, 5, false, NOW).completedWeeks]);
  assert.match(SERVER, /standing\(ps, today, rulesFor\(f, rules\)\.postsPerWeek, f\.status === "paused"\)/);
  assert.match(fn(SERVER, "programmeDashboard"), /const held = posts\.filter\(\(p\) => p\.status !== "blocked" && \(isPosted\(p\) \|\| !paused\.has\(p\.creatorId\)\)\)/);
  // The calendar checks Paused before Missed, and its grid never marks a paused fellow's post missed.
  const slot = fn(CALENDAR, "postSlot");
  assert.ok(slot.indexOf("if (paused) return SLOT.paused") < slot.indexOf("return SLOT.missed"), "Paused first");
  assert.match(fn(CALENDAR, "calState"), /p\.status === "ready" && !friend && !paused && p\.due < today/);
  assert.match(CALENDAR, /calState\(p, today, f\.friend, f\.status === "paused"\)/);
});

// ---------------------------------------------------------------- 4. removed fellows

test("4. Studojo-post impressions count fellows still in the programme, on every total", () => {
  const cal = fn(SERVER, "calendarView");
  assert.match(cal, /const prog = posts\.filter\(\(p\) => inProgramme\.has\(p\.creatorId\)\)/);
  assert.match(cal, /const studojoImpressions = prog\.filter/);
  assert.match(fn(SERVER, "programmeDashboard"), /const everyone = cal\.fellows\.filter\(\(f\) => f\.status !== "removed"\)/);
  assert.match(SERVER, /const inProgramme = \(f: Fellow \| undefined\) => !!f && f\.status !== "removed" && !f\.friend;/, "Claude's results count the same");
  assert.match(CALENDAR, /D\.fellows\.filter\(\(f\) => !f\.friend && f\.status !== "removed"\)/, "the calendar's results card");
  assert.match(CALENDAR, /Counts fellows still in the programme: removed fellows and friends of the team are left out\./, "and it says so");
});

// ---------------------------------------------------------------- 5. approve all

test("5. Approve all runs the checks one Approve makes, skips what fails and says why", () => {
  const all = fn(SERVER, "approveAll");
  assert.match(all, /const n = await teamEdit\(tx, d, \{ version \}, by, \{ forApproval: true, ctx \}\);\s*await approveIn\(tx, n, by\);/);
  assert.match(all, /skipped\.push\(\{ id: d\.id, title: d\.title, why: e\.message === DRAFT_CHANGED/);
  assert.match(all, /it came in after you opened the page/);
  assert.match(all, /return \{ approved, skipped, name/);
  assert.match(CAL_ROUTE, /approveAll\(id, by, body\.seen\)/);
  assert.match(CALENDAR, /seen: ready\.map\(\(x\) => \(\{ id: x\.id, version: x\.updatedAt \}\)\)/);
});

test("5. Approve all (everyone) takes what each person's Approve all would, and nothing else", () => {
  const d = (id, due, status = "review") => ({ id, due, status, updatedAt: `v${id}` });
  const people = [
    { id: 1, name: "Asha Kumar", status: "active", drafts: [d(11, "2026-12-15"), d(12, "2026-12-14"), d(13, "2026-12-10"), d(14, "2026-12-16", "changes")] },
    { id: 2, name: "Ben Ray", status: "paused", drafts: [d(21, TODAY)] },
    { id: 3, name: "Cara Lee", status: "removed", drafts: [d(31, "2026-12-14")] },
    { id: 4, name: "Dev Shah", status: "active", friend: true, drafts: [d(41, "2026-12-14")] },
    { id: 5, name: "Eli Moss", status: "active", drafts: [d(51, "2026-12-09"), d(52, "2026-12-15", "changes")] },
    { id: 6, name: "Fay Ng", status: "active", drafts: [] },
  ];
  const got = approvableByPerson(people, TODAY);
  assert.deepEqual(got.map((x) => [x.f.id, x.drafts.map((y) => y.id)]), [[2, [21]], [1, [12, 11]], [4, [41]]], "earliest due first; sent back, past-due and removed left out");
  assert.equal(isApprovable(d(1, TODAY), TODAY), true, "due today still goes");
  assert.equal(isApprovable(d(1, "2026-12-10"), TODAY), false);
  assert.equal(isApprovable(d(1, "2026-12-20", "changes"), TODAY), false);
  assert.deepEqual(approvableByPerson([], TODAY), []);
});

test("5. Approve all (everyone) runs each person's Approve all on the server, one at a time, and needs what the page showed", () => {
  const every = fn(SERVER, "approveAllEveryone");
  assert.match(every, /if \(!Array\.isArray\(seen\)\) throw new Refused/, "no seen list, nothing approved");
  assert.match(every, /approvableByPerson\(/);
  assert.match(every, /const r = await approveAll\(f\.id, by, seen\);/, "the same function, so the same checks");
  assert.match(every, /catch \(e\) \{[\s\S]*out\.people\.push\(\{ id: f\.id, name: f\.name, approved: 0, skipped: \[\], error:/, "one person failing doesn't stop the rest");
  assert.match(fn(SERVER, "approveAll"), /filter\(\(d\) => isApprovable\(d, today\)\)/, "and the same drafts");
  assert.match(CAL_ROUTE, /case "approve-all-everyone": extra = \{ everyone: await approveAllEveryone\(by, body\.seen\) \}; break;/);
  assert.match(CAL_ROUTE, /const admin = await requireAdmin\(request\);\s*if \(!admin\) return unauthorized\(\);/, "behind the same admin check");
  assert.match(CALENDAR, /intent: "approve-all-everyone", seen: people\.flatMap\(\(x\) => x\.drafts\.map\(\(y\) => \(\{ id: y\.id, version: y\.updatedAt \}\)\)\)/);
  assert.match(CALENDAR, /disabled=\{busy \|\| !total\}/, "off while it runs and when there's nothing to approve");
});

// ---------------------------------------------------------------- 6. posting days and length

const CTX = { today: TODAY, fellow: { id: 1, name: "Asha Kumar" }, own: [], others: [], otherNames: [], mix: { studojo: 2, personal: 3 }, postingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"] };
const X = (due, o = {}) => ({ title: "Stall lessons", body: "Forty people stopped at our stall in one hour, here is why.", kind: "personal", due, ...o });

test("6. a post never goes on a day fellows don't post, and never over LinkedIn's 3,000 characters", () => {
  assert.match(problemWith(X("2026-12-19"), CTX), /Saturday 2026-12-19 isn't a posting day: fellows post Mon, Tue, Wed, Thu, Fri\./);
  assert.match(problemWith(X("2026-12-20"), CTX), /Sunday/);
  assert.equal(problemWith(X("2026-12-21"), CTX), null, "Monday is fine");
  assert.equal(onPostingDay("2026-12-19", ["Sat"]), true, "the programme's own days");
  assert.equal(onPostingDay("2026-12-19", []), false, "none named: Monday to Friday");
  assert.match(problemWith(X("2026-12-21", { body: "a".repeat(POST_MAX + 1) }), CTX), /3001 characters\. LinkedIn allows 3000\./);
  assert.match(SERVER, /mix: weekMix\(rulesFor\(f, rules\)\), postingDays: rules\.postingDays/, "Claude's drafts and the team's edits are checked against the programme's days");
});

test("6. a plan never asks for more posts a week than there are posting days", () => {
  const rules = { postsPerWeek: 5, studojoPerWeek: 2, postingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"] };
  assert.deepEqual([rulesFor({ plan: { postsPerWeek: 7, studojoPerWeek: 3 } }, rules)].map((r) => [r.postsPerWeek, r.studojoPerWeek])[0], [5, 3]);
  assert.deepEqual([rulesFor({ plan: { postsPerWeek: 6, studojoPerWeek: 6 } }, rules)].map((r) => [r.postsPerWeek, r.studojoPerWeek])[0], [5, 5]);
  assert.equal(rulesFor({ plan: { postsPerWeek: 3, studojoPerWeek: 1 } }, rules).postsPerWeek, 3);
  assert.match(src("app/routes/api.ugc-creators.tsx"), /if \(plan && plan\.postsPerWeek > days\.length\)/);
});

test("6. the team's posts and a release are held to the posting days, the length and one post a day", () => {
  assert.match(POST_ROUTE, /if \(postBody\.length > POST_MAX\)/);
  assert.doesNotMatch(POST_ROUTE, /text\(body\.body, 5000\)/, "no silent cut at 5,000");
  assert.match(POST_ROUTE, /if \(!onPostingDay\(dueDate, postingDays\)\) return \{ error: notPostingDay\(dueDate, postingDays\) \}/);
  const release = fn(SERVER, "releasePost");
  assert.match(release, /if \(!onPostingDay\(p\.due, rules\.postingDays\)\)/);
  assert.match(release, /status IN \('ready', 'posted'\) AND due_date = \$\{p\.due\}::date\s+UNION ALL SELECT 1 FROM ugc_creator_drafts WHERE creator_id = \$\{owner\} AND due_date = \$\{p\.due\}::date/);
  assert.match(release, /Another post or draft is on/);
});

// ---------------------------------------------------------------- 7. notes and the playbook

test("7. notes Claude adds are never cut: they fit, or they're refused", () => {
  assert.equal(appendNote("From the call: wants product roles.", "Added by Claude: likes short posts.", 100), "From the call: wants product roles.\n\nAdded by Claude: likes short posts.");
  assert.equal(appendNote("", "First note.", 100), "First note.");
  assert.equal(appendNote("x".repeat(95), "Added by Claude: one more.", 100), null, "doesn't fit: refused, not cut");
  const append = fn(SERVER, "appendTeamNotes");
  assert.match(append, /return forFellow\(fellowId/, "under the fellow's lock");
  assert.match(append, /if \(next == null\)/);
  assert.doesNotMatch(append, /\.slice\(0, 20000\)/);
});

test("7. the team's note and lesson saves are version-checked and never cut", () => {
  const notes = fn(SERVER, "setNotes");
  assert.match(notes, /if \(!sameVersion\(b\.teamNotesVersion, textVersion\(f\.teamNotes\)\)\) throw new Refused\(NOTES_CHANGED, 409\)/);
  assert.match(notes, /if \(!sameVersion\(b\.learningsVersion, textVersion\(f\.learnings\)\)\) throw new Refused\(NOTES_CHANGED, 409\)/);
  assert.match(notes, /fitted\(b\.teamNotes, TEAM_NOTES_MAX/);
  const pb = fn(SERVER, "setPlaybook");
  assert.match(pb, /SELECT text FROM ugc_playbook WHERE id = 1 FOR UPDATE/);
  assert.match(pb, /\(!o\.agent \|\| o\.version != null\) && !sameVersion\(o\.version, textVersion/);
  assert.match(CAL_ROUTE, /setPlaybook\(body\.text, by, \{ version: body\.version \}\)/);
  assert.match(CALENDAR, /act\(\{ intent: "notes", id: f\.id, teamNotes: text, teamNotesVersion: version \}/);
  assert.match(CALENDAR, /act\(\{ intent: "playbook", text, version \}/);
});

// ---------------------------------------------------------------- 8. the agent can't blank things

test("8. Claude's playbook and learnings need text, and learnings need a fellow", () => {
  assert.match(fn(SERVER, "setPlaybook"), /if \(o\.agent && \(typeof text !== "string" \|\| !text\.trim\(\)\)\) throw new Refused/);
  assert.match(AGENT_ROUTE, /setPlaybook\(body\.text, "claude", \{ agent: true, version: body\.version \}\)/);
  const learn = fn(SERVER, "setLearnings");
  assert.match(learn, /if \(typeof text !== "string" \|\| !text\.trim\(\)\) throw new Refused/);
  assert.match(learn, /if \(!f \|\| f\.status === "removed"\) throw new Refused\("No fellow with that id\.", 404\)/);
});

// ---------------------------------------------------------------- 9. paused and removed fellows: no revisions

test("9. revisions and the feedback list leave paused and removed fellows alone, as new drafts do", () => {
  const revise = fn(SERVER, "reviseDraft");
  assert.match(revise, /if \(!f \|\| f\.status === "removed"\) throw new Refused\("No fellow with that id\.", 404\)/);
  assert.match(revise, /if \(f\.status === "paused"\) throw new Refused\(`\$\{f\.name\} is paused/);
  assert.match(fn(SERVER, "agentFeedback"), /const writable = back\.filter\(\(d\) => byId\.get\(d\.creatorId\)\?\.status === "active"\)/);
});

// ---------------------------------------------------------------- 10. mark as posted

test("10. marking posted checks inside the update: never blocked, never while their own version waits; unmarking clears the link", () => {
  const rec = fn(SERVER, "recordPost");
  assert.match(rec, /await forFellow\(owner/);
  assert.match(rec, /WHERE id = \$\{postId\} AND \(status = 'posted' OR \(status = 'ready' AND rewrite_body IS NULL\)\) RETURNING id/);
  assert.match(rec, /SET status = 'ready', posted_at = NULL, post_url = NULL, updated_at = NOW\(\)\s+WHERE id = \$\{postId\} AND status = 'posted'/);
  assert.doesNotMatch(rec, /SELECT status FROM ugc_creator_posts/, "no separate check before the update");
  assert.match(CALENDAR, /existing\.status === "ready" && !existing\.fellowVersion \? <button[^>]*>[^]*?Mark as posted/);
  assert.match(POST_ROUTE, /copied_at = CASE WHEN body IS DISTINCT FROM \$\{f!\.body\}::text THEN NULL ELSE copied_at END/);
});

// ---------------------------------------------------------------- 11. applicants

test("11. In the fellowship needs a fellow page; a removed fellow shows as removed and can be made a fellow again", () => {
  const api = src("app/routes/api.ugc-applicants.tsx");
  assert.match(api, /if \(status === "selected"\) return \{ needsPage: true as const \}/);
  assert.match(api, /if \(outcome\.needsPage\)/);
  const page = src("app/routes/ugc-applicants.tsx");
  assert.match(page, /disabled=\{s === "selected" && r\.status !== "selected"\}/);
  assert.match(page, /\{fellow && fellow\.status !== "removed" \? \(/);
  assert.match(page, /status: c\.status \?\? "active"/);
});

// ---------------------------------------------------------------- 12. the weekly run

test("12. a week where every post is on hold ends the run, as on the fellow's page", () => {
  const done = (id, due) => post(id, due, { status: "posted", postedAt: `${due}T05:00:00Z` });
  // Week of 25 Nov complete; week of 2 Dec all on hold; this week (9 Dec) not done.
  const posts = [done(1, "2026-11-25"), done(2, "2026-11-26"), post(3, "2026-12-02", { status: "blocked" }), post(4, "2026-12-03", { status: "blocked" }), post(5, "2026-12-14")];
  const st = standing(posts, TODAY, 5, false, NOW);
  assert.equal(st.run, 0, "the empty week breaks it (it was 1)");
  assert.equal(st.completedWeeks, 1);
  const row = (id, due, status) => ({ id, creator_id: 1, title: "t", body: "b", kind: "personal", due_date: due, status, copied_at: null, own_line: null, posted_at: status === "posted" ? `${due}T05:00:00Z` : null, post_url: null, impressions: null, reactions: null, comments: null, screenshot_url: null, metrics_at: null, created_by: null, created_at: "", updated_at: "" });
  const cs = creatorStats([row(1, "2026-11-25", "posted"), row(3, "2026-12-02", "blocked"), row(5, "2026-12-14", "ready")], new Date(NOW));
  assert.deepEqual([cs.run, cs.completedWeeks], [0, 1], "the /ugc-creators numbers too");
  // A week with posts still on their page and one on hold is complete once those are up.
  assert.equal(standing([done(1, "2026-12-02"), post(2, "2026-12-03", { status: "blocked" })], TODAY, 5, false, NOW).run, 1);
});

// ---------------------------------------------------------------- 13. links in emails

test("13. a link in an email stops before a closing quote, bracket or sentence end", () => {
  const html = emailHtml('Open "https://app.example.com/p/abc" today, or (https://app.example.com/help). Then https://app.example.com/a?b=1&c=2!');
  assert.match(html, /&quot;<a href="https:\/\/app\.example\.com\/p\/abc">https:\/\/app\.example\.com\/p\/abc<\/a>&quot; today/);
  assert.match(html, /\(<a href="https:\/\/app\.example\.com\/help">https:\/\/app\.example\.com\/help<\/a>\)\./);
  assert.match(html, /<a href="https:\/\/app\.example\.com\/a\?b=1&amp;c=2">https:\/\/app\.example\.com\/a\?b=1&amp;c=2<\/a>!/);
  assert.doesNotMatch(html, /href="[^"]*&quot/);
  assert.match(emailHtml("Line one\nline two\n\nNext"), /Line one<br>line two<\/p><p style="margin:0 0 14px">Next/);
  assert.match(emailHtml("<b>hi</b>"), /&lt;b&gt;hi&lt;\/b&gt;/, "the rest stays escaped");
});

// ---------------------------------------------------------------- retired posts (the founder, 12 Dec 2026)

test("retired posts count nowhere: not due, not missed, not a day taken, not in a week", () => {
  const retired = post(9, "2026-12-03", { status: "retired", planned: "2026-11-26", review: { moved: [{ from: "2026-11-26", to: "2026-12-03", at: at("2026-11-26"), why: "missed" }], retired: { at: at("2026-12-08"), why: "backlog" } } });
  assert.deepEqual(missDays(retired, TODAY), []);
  assert.equal(pastDue(retired, TODAY), false);
  const done = post(1, "2026-12-02", { status: "posted", postedAt: "2026-12-02T05:00:00Z" });
  // Last week: one post up and one retired: complete, as the fellow's page (which no longer shows it) has it.
  assert.equal(standing([done, retired], TODAY, 5, false, NOW).completedWeeks, 1);
  const row = (status) => ({ id: 1, creator_id: 1, title: "t", body: "b", kind: "personal", due_date: "2026-12-14", status, copied_at: null, own_line: null, posted_at: null, post_url: null, impressions: null, reactions: null, comments: null, screenshot_url: null, metrics_at: null, created_by: null, created_at: "", updated_at: "" });
  assert.equal(creatorStats([row("retired")], new Date(NOW)).thisWeek.due, 0);
  // Its day is free for a new post; its words still count against repeats.
  const own = checkPosts([{ id: 9, status: "retired", due: "2026-12-21", kind: "personal", title: "Old one", body: "Forty people stopped at our stall in one hour." }]);
  assert.deepEqual(own, [{ id: "p9", title: "Old one", body: "Forty people stopped at our stall in one hour." }]);
  assert.equal(problemWith(X("2026-12-21"), { ...CTX, own }), null);
  assert.match(problemWith(X("2026-12-21"), { ...CTX, own: checkPosts([{ id: 8, status: "ready", due: "2026-12-21", kind: "personal", title: "Live", body: "b" }]) }), /One post a day/);
  // Nothing treats a status it doesn't know as ready.
  assert.deepEqual(missDays(post(10, "2026-12-01", { status: "archived" }), TODAY), []);
  assert.match(SERVER, /const posts = withFiles\.filter\(isLivePost\)/, "the calendar and dashboard work from live posts only");
  assert.match(SERVER, /retired: retiredBy\.get\(f\.id\) \?\? \[\]/, "and list the rest per fellow");
  assert.match(fn(CALENDAR, "postSlot"), /if \(p\.status !== "ready"\) return SLOT\.retired;/);
  assert.match(CALENDAR, /Retired \(backlog\): \{plural\(f\.retired\.length, "post"\)\}/);
});

// ---------------------------------------------------------------- the queue's planned_due on drafts

test("an approved draft carries the day it was first meant for", () => {
  assert.match(SERVER, /to_jsonb\(ugc_creator_drafts\) ->> 'planned_due' AS planned_due/, "read whether or not the column exists yet");
  const approve = fn(SERVER, "approveIn");
  assert.match(approve, /const planned = d\.planned && d\.planned !== d\.due \? d\.planned : null;/);
  assert.match(approve, /INSERT INTO ugc_creator_posts \(creator_id, title, body, kind, due_date, status, created_by, review, photo_idea, planned_due\)/);
  assert.match(approve, /\$\{d\.photoIdea \|\| null\}, \$\{planned\}::date\)/);
  assert.equal(weekOf("2026-12-15"), "2026-12-09", "weeks still run Wednesday to Tuesday");
});
