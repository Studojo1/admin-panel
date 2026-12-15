// B2B HIRING LIST (15 Dec 2026, the owner: "add this as a dashboard pane in admin panel, so it can be tracked").
// Companies that joined the hiring list at studojo.com/b2b/hiring or studojo.pro/b2b/hiring; both sites write one
// table in the production database (public.b2b_hiring_waitlist). Pure: the counts, labels and CSV behind
// /b2b-hiring, unit tested in scripts/b2b-hiring-model.test.mjs. The option lists match the form's
// (Studojo1/frontend relaunch/site, app/lib/b2b-hiring.ts).

export const ROLES = [
  "Tech / Engineering", "Product", "Design", "Data / Analytics", "Sales / BD", "Marketing", "Operations",
  "Finance / Accounts", "HR / Recruitment", "Customer Support", "Other",
] as const;
export const LEVELS = ["Interns", "Freshers (0-1 yr)", "1-3 years", "3-5 years", "5+ years"] as const;
export const SIZES = ["1-10", "11-50", "51-200", "201-1,000", "1,000+"] as const;
export const HIRES = ["1-5", "6-20", "21-50", "51-200", "200+"] as const;
export const NEXT = ["Hiring now", "In the next 3 months", "In 3-6 months", "Not right now"] as const;
export const LOCATIONS = [
  "Pan-India", "Remote / WFH", "Bengaluru", "Mumbai", "Delhi NCR", "Hyderabad", "Pune", "Chennai", "Kolkata", "Ahmedabad",
] as const;

// Hires a year per answer, low and high ends; "200+" has no top.
const HIRE_RANGE: Record<string, [number, number | null]> = {
  "1-5": [1, 5], "6-20": [6, 20], "21-50": [21, 50], "51-200": [51, 200], "200+": [200, null],
};

export interface B2bRow {
  id: number;
  name: string;
  title: string;
  work_email: string;
  website: string;
  company_size: string;
  roles: string[];
  levels: string[];
  hires_per_year: string;
  locations: string[];
  other_city: string | null;
  next_hire: string;
  consent: boolean;
  source: string | null;
  created_at: string;
  updated_at: string;
}

export type Count = [label: string, n: number];

export interface B2bSummary {
  total: number;
  hiringNow: number;
  next3Months: number;
  last7Days: number;
  /** Hires a year the companies on the list expect, summed over their answers: low end, high end, open-ended. */
  hires: { low: number; high: number; open: boolean };
  byWhen: Count[];
  bySize: Count[];
  byRoles: Count[];
  byLevels: Count[];
  byLocations: Count[];
  bySite: Count[];
}

/** The site the form was sent from: "studojo.com" or "studojo.pro" (source is "b2b-hiring@<site>"). */
export function siteOf(source: string | null): string {
  const at = (source || "").lastIndexOf("@");
  return at >= 0 ? source!.slice(at + 1) : "";
}

/** "All roles" when every option is picked, else the picks in form order. */
export function pickedLabel(picked: string[], all: readonly string[], allWord: string): string {
  if (all.every((a) => picked.includes(a))) return allWord;
  return picked.join(", ");
}

export function locationLabel(r: Pick<B2bRow, "locations" | "other_city">): string {
  return [...r.locations, ...(r.other_city ? [r.other_city] : [])].join(", ");
}

/** Counts each answer, in the form's order first, then any other answer by count. Multi-pick fields count each pick. */
export function countBy(rows: B2bRow[], pick: (r: B2bRow) => string | string[], order: readonly string[] = []): Count[] {
  const n = new Map<string, number>();
  for (const r of rows) {
    const v = pick(r);
    for (const x of (Array.isArray(v) ? v : [v]).map((s) => (s || "").trim()).filter(Boolean)) n.set(x, (n.get(x) || 0) + 1);
  }
  const known = order.filter((o) => n.has(o)).map((o): Count => [o, n.get(o)!]);
  const rest = [...n.entries()].filter(([k]) => !order.includes(k)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [...known, ...rest];
}

export function hiresRange(rows: B2bRow[]): B2bSummary["hires"] {
  let low = 0;
  let high = 0;
  let open = false;
  for (const r of rows) {
    const range = HIRE_RANGE[r.hires_per_year];
    if (!range) continue;
    low += range[0];
    if (range[1] === null) {
      open = true;
      high += range[0];
    } else {
      high += range[1];
    }
  }
  return { low, high, open };
}

export function summarize(rows: B2bRow[], now: Date = new Date()): B2bSummary {
  const weekAgo = now.getTime() - 7 * 24 * 3600 * 1000;
  return {
    total: rows.length,
    hiringNow: rows.filter((r) => r.next_hire === "Hiring now").length,
    next3Months: rows.filter((r) => r.next_hire === "In the next 3 months").length,
    last7Days: rows.filter((r) => new Date(r.created_at).getTime() >= weekAgo).length,
    hires: hiresRange(rows),
    byWhen: countBy(rows, (r) => r.next_hire, NEXT),
    bySize: countBy(rows, (r) => r.company_size, SIZES),
    byRoles: countBy(rows, (r) => r.roles, ROLES),
    byLevels: countBy(rows, (r) => r.levels, LEVELS),
    byLocations: countBy(rows, (r) => [...r.locations, ...(r.other_city ? [r.other_city] : [])], LOCATIONS),
    bySite: countBy(rows, (r) => siteOf(r.source) || "unknown"),
  };
}

/** "70 to 275" or "70 to 475+" hires a year. */
export function hiresWords(h: B2bSummary["hires"]): string {
  if (!h.low) return "0";
  return `${h.low} to ${h.high}${h.open ? "+" : ""}`;
}

/** The time in IST, like "15 Dec 2026, 15:08". */
export function istTime(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows: B2bRow[]): string {
  const head = [
    "Joined (IST)", "Name", "Designation", "Work email", "Website", "Company size", "Roles", "Experience levels",
    "Hires per year", "Job locations", "When hiring", "Site",
  ];
  const lines = rows.map((r) => [
    istTime(r.created_at), r.name, r.title, r.work_email, r.website, r.company_size,
    pickedLabel(r.roles, ROLES, "All roles"), pickedLabel(r.levels, LEVELS, "All levels"),
    r.hires_per_year, locationLabel(r), r.next_hire, siteOf(r.source),
  ].map(csvCell).join(","));
  return [head.join(","), ...lines].join("\n") + "\n";
}
