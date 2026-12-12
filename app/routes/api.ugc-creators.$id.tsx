import type { Route } from "./+types/api.ugc-creators.$id";
import { requireAdmin } from "~/lib/auth-helper.server";
import db from "~/lib/db.server";
import { sql } from "drizzle-orm";
import { POST_MAX, notPostingDay, onPostingDay, postVersion, sameVersion } from "~/lib/fellowship-desk";
import { programmeRules } from "~/lib/fellowship.server";
import {
  MILESTONES,
  creatorStats,
  ensureCreatorTables,
  studentLink,
  type PostRow,
} from "~/lib/ugc-creators.server";

// One creator (/ugc-creators/:id): their details, posts, stories and
// connections. POST is how the team writes their posts: add, edit or delete
// a post that hasn't gone out yet. Posted posts are the creator's record and
// are never changed here. A post goes on a posting day (rules.postingDays) and
// is at most LinkedIn's 3,000 characters; an edit carries the version the
// editor opened and is refused when the post changed since (audit, 12 Dec 2026).

const KINDS = ["personal", "studojo"] as const;
const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");

function parseId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

function validDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v ? null : v;
}

/** The post fields the team writes, validated. Text over LinkedIn's limit is refused, never cut. */
function postFields(body: Record<string, unknown>, postingDays: unknown) {
  const title = text(body.title, 200);
  const postBody = typeof body.body === "string" ? body.body.replace(/\r\n?/g, "\n").trim() : "";
  const kind = (KINDS as readonly string[]).includes(String(body.kind)) ? String(body.kind) : null;
  const dueDate = validDate(body.dueDate);
  if (title.length < 2) return { error: "Give the post a short title." };
  if (postBody.length < 20) return { error: "The post text is too short." };
  if (postBody.length > POST_MAX) return { error: `The post is ${postBody.length.toLocaleString("en-US")} characters. LinkedIn allows ${POST_MAX.toLocaleString("en-US")}.` };
  if (!kind) return { error: "Pick whether it's their story or a Studojo post." };
  if (!dueDate) return { error: "Pick a due date." };
  if (!onPostingDay(dueDate, postingDays)) return { error: notPostingDay(dueDate, postingDays) };
  // The partnership line on Studojo posts is optional (the team's decision, 4 Nov 2026).
  return { title, body: postBody, kind, dueDate };
}

async function detail(id: number) {
  const creator = (await db.execute(sql`
    SELECT id, application_id, token, slug, full_name, email, whatsapp, linkedin_url, college, field, cohort,
           status, connections_at_join, joined_at, created_by, learnings
    FROM ugc_creators WHERE id = ${id}
  `)).rows[0] as Record<string, unknown> | undefined;
  if (!creator) return null;
  const posts = (await db.execute(sql`
    SELECT * FROM ugc_creator_posts WHERE creator_id = ${id} ORDER BY due_date DESC, id DESC
  `)).rows as unknown as PostRow[];
  const stories = (await db.execute(sql`
    SELECT id, prompt, text, spoken, created_at FROM ugc_creator_stories WHERE creator_id = ${id} ORDER BY created_at DESC
  `)).rows;
  const connections = (await db.execute(sql`
    SELECT connections, recorded_at FROM ugc_creator_connections WHERE creator_id = ${id} ORDER BY recorded_at
  `)).rows;
  const stats = creatorStats(posts);
  return {
    creator: { ...creator, link: studentLink(creator.slug as string | null) },
    posts,
    stories,
    connections,
    stats,
    // The 12-week milestone is the hiring opportunity (4 Nov 2026), so no separate hiring step is listed.
    milestones: MILESTONES.map((m) => ({ ...m, reached: stats.completedWeeks >= m.weeks })),
  };
}

export async function loader({ request, params }: Route.LoaderArgs) {
  if (!(await requireAdmin(request))) return unauthorized();
  await ensureCreatorTables();
  const id = parseId(params.id);
  if (!id) return Response.json({ error: "Invalid id" }, { status: 400 });
  const data = await detail(id);
  if (!data) return Response.json({ error: "Creator not found" }, { status: 404 });
  return Response.json(data);
}

export async function action({ request, params }: Route.ActionArgs) {
  const admin = await requireAdmin(request);
  if (!admin) return unauthorized();
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  await ensureCreatorTables();
  const id = parseId(params.id);
  if (!id) return Response.json({ error: "Invalid id" }, { status: 400 });
  const who = (await db.execute(sql`SELECT full_name, friend FROM ugc_creators WHERE id = ${id}`)).rows[0] as { full_name: string; friend: unknown } | undefined;
  if (!who) return Response.json({ error: "Creator not found" }, { status: 404 });
  // A friend of the team, not a fellow, gets personal posts only.
  const friend = who.friend === true || who.friend === "t";
  const friendOnly = () => Response.json({ error: `${who.full_name} is a friend, not a fellow: personal posts only.` }, { status: 400 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const postingDays = (await programmeRules()).postingDays;
  if (body.intent === "add-post") {
    const f = postFields(body, postingDays);
    if ("error" in f) return Response.json({ error: f.error }, { status: 400 });
    if (friend && f.kind === "studojo") return friendOnly();
    await db.execute(sql`
      INSERT INTO ugc_creator_posts (creator_id, title, body, kind, due_date, created_by)
      VALUES (${id}, ${f.title}, ${f.body}, ${f.kind}, ${f.dueDate}::date, ${admin.email})
    `);
  } else if (body.intent === "update-post" || body.intent === "delete-post") {
    const postId = parseId(body.postId);
    if (!postId) return Response.json({ error: "Invalid post" }, { status: 400 });
    const f = body.intent === "update-post" ? postFields(body, postingDays) : null;
    if (f && "error" in f) return Response.json({ error: f.error }, { status: 400 });
    if (f && friend && f.kind === "studojo") return friendOnly();
    // Under the fellow's lock, the one every change to their posts takes (the queue, the review flow), so the check
    // and the change can't be split by another write.
    const refused = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM ugc_creators WHERE id = ${id} FOR UPDATE`);
      const post = (await tx.execute(sql`
        SELECT status, title, body, kind, to_char(due_date, 'YYYY-MM-DD') AS due FROM ugc_creator_posts WHERE id = ${postId} AND creator_id = ${id}
      `)).rows[0] as { status: string; title: string; body: string; kind: string; due: string } | undefined;
      if (!post) return { error: "Post not found", status: 404 };
      if (post.status === "posted") return { error: "This post is already live on LinkedIn, so it can't be changed here.", status: 409 };
      if (body.intent === "delete-post") {
        await tx.execute(sql`DELETE FROM ugc_creator_posts WHERE id = ${postId} AND creator_id = ${id} AND status <> 'posted'`);
        return null;
      }
      // Only a post on the fellow's page is edited here: never a retired one (or any other status) as if it were ready.
      if (post.status !== "ready" && post.status !== "blocked") return { error: "This post was retired from the backlog, so it isn't on their page and can't be changed here.", status: 409 };
      if (!sameVersion(body.version, postVersion(post))) {
        return { error: "This post changed since you opened it (the queue moved it, or someone else saved it). Reload the page to see it, then make your change again.", status: 409 };
      }
      // New text means "copied" no longer describes what's on their page.
      await tx.execute(sql`
        UPDATE ugc_creator_posts
        SET title = ${f!.title}, body = ${f!.body}, kind = ${f!.kind}, due_date = ${f!.dueDate}::date,
            copied_at = CASE WHEN body IS DISTINCT FROM ${f!.body}::text THEN NULL ELSE copied_at END, updated_at = NOW()
        WHERE id = ${postId} AND creator_id = ${id} AND status IN ('ready', 'blocked')
      `);
      return null;
    });
    if (refused) return Response.json({ error: refused.error }, { status: refused.status });
  } else {
    return Response.json({ error: "Unknown intent" }, { status: 400 });
  }

  return Response.json(await detail(id));
}
