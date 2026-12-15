import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { sql } from "drizzle-orm";
import defaultDb from "~/lib/db.server";
import type { B2bRow } from "./model";

// B2B HIRING LIST (15 Dec 2026): one table, public.b2b_hiring_waitlist in the PRODUCTION database, written by
// studojo.com and studojo.pro. Production's admin reads it through DATABASE_URL. Staging's admin (admin.studojo.pro)
// gets B2B_HIRING_DATABASE_URL (app-secrets b2b-hiring-database-url, deploy-staging.yml), a production login limited
// to this one table, so both admins show the same list.
const ownUrl = process.env.B2B_HIRING_DATABASE_URL;
const db = ownUrl ? drizzle(new Pool({ connectionString: ownUrl, max: 2 })) : defaultDb;

export async function readB2bHiring(): Promise<{ rows: B2bRow[]; missing: boolean }> {
  const found = await db.execute(sql`SELECT to_regclass('public.b2b_hiring_waitlist') AS t`);
  if (!found.rows[0]?.t) return { rows: [], missing: true };
  const res = await db.execute(sql`
    SELECT id, name, title, work_email, website, company_size, roles, levels, hires_per_year, locations, other_city,
           next_hire, consent, source, created_at, updated_at
    FROM b2b_hiring_waitlist
    ORDER BY created_at DESC
    LIMIT 5000
  `);
  const rows = (res.rows as any[]).map((r) => ({
    ...r,
    created_at: new Date(r.created_at).toISOString(),
    updated_at: new Date(r.updated_at).toISOString(),
  })) as B2bRow[];
  return { rows, missing: false };
}
