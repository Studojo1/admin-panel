// node --test scripts/b2b-hiring-model.test.mjs
// B2B hiring list (app/lib/b2b-hiring/model.ts): counts, "All roles" labels, the hires-a-year range, the site a
// sign-up came from and the CSV. Made-up companies only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROLES, LEVELS, countBy, hiresRange, hiresWords, pickedLabel, siteOf, summarize, toCsv, istTime,
} from "../app/lib/b2b-hiring/model.ts";

const row = (over) => ({
  id: 1, name: "Test Person", title: "HR Manager", work_email: "hr@acme.test", website: "acme.test",
  company_size: "51-200", roles: ["Design"], levels: ["Interns"], hires_per_year: "6-20",
  locations: ["Pan-India"], other_city: null, next_hire: "Hiring now", consent: true,
  source: "b2b-hiring@studojo.com", created_at: "2026-12-15T09:38:57.000Z", updated_at: "2026-12-15T09:38:57.000Z",
  ...over,
});

test("pickedLabel says All when every option is picked", () => {
  assert.equal(pickedLabel([...ROLES], ROLES, "All roles"), "All roles");
  assert.equal(pickedLabel([...LEVELS], LEVELS, "All levels"), "All levels");
  assert.equal(pickedLabel(["Design", "Product"], ROLES, "All roles"), "Design, Product");
});

test("siteOf reads the site after @", () => {
  assert.equal(siteOf("b2b-hiring@studojo.pro"), "studojo.pro");
  assert.equal(siteOf("b2b-hiring@studojo.com"), "studojo.com");
  assert.equal(siteOf("b2b-hiring"), "");
  assert.equal(siteOf(null), "");
});

test("hires range sums low and high ends; 200+ is open", () => {
  const h = hiresRange([row({ hires_per_year: "1-5" }), row({ hires_per_year: "21-50" })]);
  assert.deepEqual(h, { low: 22, high: 55, open: false });
  assert.equal(hiresWords(h), "22 to 55");
  const o = hiresRange([row({ hires_per_year: "200+" }), row({ hires_per_year: "6-20" })]);
  assert.deepEqual(o, { low: 206, high: 220, open: true });
  assert.equal(hiresWords(o), "206 to 220+");
  assert.equal(hiresWords(hiresRange([])), "0");
});

test("countBy keeps the form's order, counts each pick, adds typed cities", () => {
  const rows = [
    row({ locations: ["Pan-India", "Remote / WFH"] }),
    row({ locations: ["Pune"], other_city: "Indore" }),
    row({ locations: ["Pan-India"] }),
  ];
  const s = summarize(rows, new Date("2026-12-16T00:00:00Z"));
  assert.deepEqual(s.byLocations, [["Pan-India", 2], ["Remote / WFH", 1], ["Pune", 1], ["Indore", 1]]);
  assert.deepEqual(countBy(rows, (r) => r.next_hire, ["Not right now", "Hiring now"]), [["Hiring now", 3]]);
});

test("summarize: totals, hiring now, next 3 months, last 7 days, sites", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const rows = [
    row({ id: 1 }),
    row({ id: 2, next_hire: "In the next 3 months", source: "b2b-hiring@studojo.pro" }),
    row({ id: 3, next_hire: "Not right now", created_at: "2026-12-01T00:00:00.000Z" }),
  ];
  const s = summarize(rows, now);
  assert.equal(s.total, 3);
  assert.equal(s.hiringNow, 1);
  assert.equal(s.next3Months, 1);
  assert.equal(s.last7Days, 2);
  assert.deepEqual(s.bySite, [["studojo.com", 2], ["studojo.pro", 1]]);
  assert.deepEqual(s.byWhen, [["Hiring now", 1], ["In the next 3 months", 1], ["Not right now", 1]]);
});

test("CSV: IST time, All labels, quotes commas", () => {
  const csv = toCsv([row({ roles: [...ROLES], levels: [...LEVELS], company_size: "201-1,000" })]);
  const [head, line] = csv.trim().split("\n");
  assert.match(head, /^Joined \(IST\),Name,Designation,Work email/);
  assert.match(line, /^"15 Dec 2026, 15:08",Test Person,HR Manager,hr@acme\.test,acme\.test,"201-1,000",All roles,All levels,6-20,Pan-India,Hiring now,studojo\.com$/);
  assert.equal(istTime("2026-12-15T09:38:57.000Z"), "15 Dec 2026, 15:08");
});
