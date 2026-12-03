// node --test scripts/ticket-shots.test.mjs
// TICKET-SHOTS (3 Dec 2026, the owner: "on the ticketing side we need to add a screenshot for the ticket and if its
// repeated"): the Repeated words, the screenshot rows, and the wiring (admin only, read only, private blobs). Invented data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ordinal, repeatedText, shotType, shotViews, shotsContainer } from "../app/lib/ticket-shots.ts";

const read = (p) => readFileSync(new URL(`../app/${p}`, import.meta.url), "utf8");

test("ordinals", () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 112].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st", "112th"]);
});

test("Repeated words: none for a first ticket, the ordinal and the same-category count otherwise", () => {
  assert.equal(repeatedText({ earlier: 0, earlierSameCategory: 0, category: "billing" }), null);
  assert.equal(repeatedText({ earlier: 2, earlierSameCategory: 2, category: "billing" }), "3rd ticket from this person, 2 about billing");
  assert.equal(repeatedText({ earlier: 1, earlierSameCategory: 0, category: "bug" }), "2nd ticket from this person");
  assert.equal(repeatedText({ earlier: 4, earlierSameCategory: 1, category: "weird" }), "5th ticket from this person, 1 about other things");
  assert.equal(repeatedText({ earlier: Number.NaN, earlierSameCategory: 3, category: "bug" }), null);
  assert.equal(repeatedText({ earlier: 1, earlierSameCategory: -4, category: "bug" }), "2nd ticket from this person");
});

test("screenshot rows: image types only, served through the admin route, a name from the id", () => {
  const rows = [
    { id: 7, ticket_id: 41, message_id: null, mime: "image/png", bytes: 1200, source: "whatsapp", created_at: "2026-12-03T10:00:00.000Z" },
    { id: "8", ticket_id: 41, message_id: 99, mime: "image/jpeg", bytes: 900, source: "web", created_at: new Date("2026-12-03T10:05:00Z") },
    { id: 9, ticket_id: 41, message_id: null, mime: "text/html", bytes: 10, source: "web", created_at: "2026-12-03T10:06:00.000Z" },
    { id: 10, ticket_id: 41, message_id: null, mime: "image/svg+xml", bytes: 10, source: "web", created_at: "2026-12-03T10:06:00.000Z" },
  ];
  const v = shotViews(41, rows);
  assert.deepEqual(v.map((x) => x.id), [7, 8]);
  assert.equal(v[0].url, "/api/tickets/41/shots/7");
  assert.equal(v[0].filename, "screenshot-7.png");
  assert.equal(v[1].message_id, 99);
  assert.equal(v[1].created_at, "2026-12-03T10:05:00.000Z");
  assert.equal(shotType("image/svg+xml"), null);
});

test("container: the default, or a valid env name", () => {
  assert.equal(shotsContainer({}), "career-agent-ticket-shots");
  assert.equal(shotsContainer({ TICKET_SHOTS_CONTAINER: "my-shots" }), "my-shots");
  assert.equal(shotsContainer({ TICKET_SHOTS_CONTAINER: "Bad Name/../x" }), "career-agent-ticket-shots");
});

test("wiring: the screenshot route is admin only and checks the ticket; nothing writes the attachments table", () => {
  const route = read("routes/api.tickets.$id.shots.$shotId.tsx");
  assert.match(route, /requireAdmin\(request\)/);
  assert.match(route, /shotBytes\(id, shot\)/);
  const server = read("lib/ticket-shots.server.ts");
  assert.match(server, /AND ticket_id = \$\{ticketId\}/);
  assert.doesNotMatch(server, /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/);
  assert.match(server, /to_regclass\('career_agent\.career_ticket_attachments'\)/);
  assert.match(read("routes.ts"), /api\/tickets\/:id\/shots\/:shotId/);
  const list = read("routes/api.tickets.tsx");
  assert.match(list, /repeatSql/);
  assert.match(list, /shotCounts/);
  const detail = read("routes/api.tickets.$id.tsx");
  assert.match(detail, /earlierTicketsSql/);
  assert.match(detail, /shotsOf\(id\)/);
});

test("the repeat SQL matches on user id or email, earlier only, with no array parameters", () => {
  const sql = read("lib/ticket-repeat.server.ts");
  assert.match(sql, /e\.user_id::text = t\.user_id::text\) OR lower\(e\.user_email\) = lower\(t\.user_email\)/);
  assert.match(sql, /\(e\.created_at, e\.id\) < \(t\.created_at, t\.id\)/);
  assert.doesNotMatch(sql, /ANY\(/);
  assert.doesNotMatch(read("lib/ticket-shots.server.ts"), /ANY\(/);
});
