import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL environment variable is not set");
}

const pool = new Pool({
  connectionString,
});

export const db = drizzle(pool);

/** The pool itself, for the few places that need one connection for a while (an advisory lock). */
export { pool };

export default db;

