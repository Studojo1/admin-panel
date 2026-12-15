import type { Route } from "./+types/api.fellowship-calendar";
import { requireAdmin } from "~/lib/auth-helper.server";
import {
  approveAll,
  approveAllEveryone,
  approveDraft,
  approveVersion,
  blockPost,
  calendarView,
  emailFellow,
  fellowExtras,
  isRefused,
  keepOriginal,
  markNudged,
  recordPost,
  releasePost,
  removeDraft,
  removePhoto,
  saveDraft,
  sendBack,
  setNotes,
  setPhotoIdea,
  setPlaybook,
} from "~/lib/fellowship.server";

// The editorial calendar's data (/fellowship-program/calendar). GET is the whole desk,
// or one fellow's stories and earlier posts with ?fellow=<id>. POST is the
// review flow: approve, save, send back or remove Claude's drafts, approve all
// of a fellow's drafts (or every waiting draft of everyone's, one fellow at a time), block an approved post (and release it), record a post the fellow
// reported directly, approve a fellow's own version of a post or keep the original,
// change what photo fits a post or remove one of its photos,
// the notes and lessons Claude reads, and an email to a fellow (a nudge,
// or a request for stories or a post's numbers). Every POST answers
// with the fresh desk. Adding fellows and hand-written posts go through
// /api/ugc-creators.
//
// Every change to something Claude, the queue or a fellow can change too carries the version the page opened
// (version: a draft's updatedAt, a note's version; seenAt: when the fellow sent their version; seen: the drafts
// "Approve all" showed), and is refused with "changed since you opened it" when it moved on (audit, 12 Dec 2026).

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });
const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null; };

export async function loader({ request }: Route.LoaderArgs) {
  if (!(await requireAdmin(request))) return unauthorized();
  const fellow = idOf(new URL(request.url).searchParams.get("fellow"));
  if (fellow) return Response.json(await fellowExtras(fellow));
  return Response.json(await calendarView());
}

export async function action({ request }: Route.ActionArgs) {
  const admin = await requireAdmin(request);
  if (!admin) return unauthorized();
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "Invalid JSON" }, { status: 400 });
  const by = admin.email;
  const id = idOf(body.id);
  let extra: Record<string, unknown> = {};
  try {
    switch (body.intent) {
      case "save": if (!id) break; await saveDraft(id, body, by); break;
      case "send-back": if (!id) break; await sendBack(id, body, by); break;
      case "approve": if (!id) break; await approveDraft(id, body, by); break;
      case "remove": if (!id) break; await removeDraft(id); break;
      case "approve-all": if (!id) break; extra = await approveAll(id, by, body.seen); break;
      case "approve-all-everyone": extra = { everyone: await approveAllEveryone(by, body.seen) }; break;
      case "block": if (!id) break; await blockPost(id, body.reason, by); break;
      case "release": if (!id) break; await releasePost(id, by); break;
      case "record": if (!id) break; await recordPost(id, body); break;
      case "version-approve": if (!id) break; await approveVersion(id, body.text, by, body.seenAt); break;
      case "version-keep": if (!id) break; await keepOriginal(id, body.reply, by, body.seenAt); break;
      case "photo-idea": if (!id) break; await setPhotoIdea(id, body.photoIdea); break;
      case "photo-remove": if (!id) break; await removePhoto(id, body.ref); break;
      case "notes": if (!id) break; await setNotes(id, body); break;
      case "nudged": if (!id) break; await markNudged(id); break;
      case "email": if (!id) break; extra = await emailFellow(id, body, by); break;
      case "playbook": await setPlaybook(body.text, by, { version: body.version }); break;
      default: return Response.json({ error: "Unknown intent" }, { status: 400 });
    }
    if (!id && body.intent !== "playbook" && body.intent !== "approve-all-everyone") return Response.json({ error: "Invalid id" }, { status: 400 });
  } catch (e) {
    if (isRefused(e)) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
  return Response.json({ ...(await calendarView()), ...extra });
}
