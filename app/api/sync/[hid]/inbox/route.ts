import { NextResponse } from "next/server";
import { INBOX_MAX_BLOB, REQ_ID_RE, authHotel, authMobile, inboxAdd, inboxList, inboxRemove } from "@/lib/sync-store";
import { tooMany } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ hid: string }> };

const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

async function readJson(req: Request, max: number): Promise<Record<string, unknown> | null> {
  try {
    const raw = await req.text();
    if (raw.length > max) return null;
    const j = JSON.parse(raw) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * POST /api/sync/<hotel id>/inbox   {"id": "<16 hex>", "blob": "<base64>"}
 * From the owner phone app (its own token): a new-booking request, encrypted with the hotel's
 * mobile key. It waits here until the hotel PC collects it. See "a new booking made on the phone"
 * in lib/sync-store.ts. Sending the same id again is harmless.
 */
export async function POST(req: Request, ctx: Ctx) {
  const { hid } = await ctx.params;
  const hotel = await authMobile(hid, req);
  if (!hotel) return bad("Unauthorized", 401);
  if (await tooMany(`syncbook:${hid}`, 30, 3600)) return bad("Too many booking requests. Try again later.", 429);
  const j = await readJson(req, INBOX_MAX_BLOB + 200);
  const id = j?.id;
  const blob = j?.blob;
  if (typeof id !== "string" || !REQ_ID_RE.test(id) || typeof blob !== "string" || blob.length < 40 || blob.length > INBOX_MAX_BLOB || !/^[A-Za-z0-9+/=]+$/.test(blob)) {
    return bad("Bad request");
  }
  const r = await inboxAdd(hid, id, blob);
  if (r === "full") return bad("Too many booking requests are waiting for the hotel computer.", 429);
  return NextResponse.json({ ok: true });
}

/**
 * DELETE /api/sync/<hotel id>/inbox   {"id": "<16 hex>"}   ->   {"ok": true, "removed": 0 | 1}
 * From the owner phone app: withdraw a request the hotel PC has not collected yet
 * (removed 0 = it was already collected, or had expired).
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const { hid } = await ctx.params;
  const hotel = await authMobile(hid, req);
  if (!hotel) return bad("Unauthorized", 401);
  const j = await readJson(req, 200);
  const id = j?.id;
  if (typeof id !== "string" || !REQ_ID_RE.test(id)) return bad("Bad request");
  return NextResponse.json({ ok: true, removed: await inboxRemove(hid, [id]) });
}

/**
 * GET /api/sync/<hotel id>/inbox   ->   {"items": [{"id", "at", "blob"}]}
 * For the hotel PC (push token): the requests that are waiting.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { hid } = await ctx.params;
  const auth = await authHotel(hid, req);
  if (!auth || auth.role !== "write") return bad("Unauthorized", 401);
  return NextResponse.json({ items: await inboxList(hid) }, { headers: { "cache-control": "no-store" } });
}

/**
 * PUT /api/sync/<hotel id>/inbox   {"done": ["<16 hex>", ...]}
 * From the hotel PC (push token): these requests have been dealt with (made or refused).
 */
export async function PUT(req: Request, ctx: Ctx) {
  const { hid } = await ctx.params;
  const auth = await authHotel(hid, req);
  if (!auth || auth.role !== "write") return bad("Unauthorized", 401);
  const j = await readJson(req, 4000);
  const done = j?.done;
  if (!Array.isArray(done) || done.length > 100 || !done.every((x) => typeof x === "string" && REQ_ID_RE.test(x))) return bad("Bad request");
  return NextResponse.json({ ok: true, removed: await inboxRemove(hid, done as string[]) });
}
