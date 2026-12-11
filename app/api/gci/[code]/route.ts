import { NextResponse } from "next/server";
import {
  GUEST_CODE_RE,
  GUEST_KEY_RE,
  MAX_BODY,
  MAX_GUESTS_LIST,
  MAX_GUESTS_SELF,
  cleanGuest,
  codeFromKey,
  guestPut,
  guestTake,
  type Guest,
} from "@/lib/guest-relay";
import { clientIp, tooMany } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Guest self check-in relay between a guest's phone (or a rooming-list upload) and
 * checkin.exe. See lib/guest-relay.ts.
 *
 * POST /api/gci/<code>   from /g/<code> (src "self") or /g/<code>/list (src "list"):
 *        {"src":"self"|"list","group":"...","guests":[{name,sex,dob,age,mobile,email,nation,
 *          addr,city,dist,state,pin,doctp,docno,co,room}, ...]}      -> {"ok":true,"id":"..."}
 * GET  /api/gci/<code>   from checkin.exe, header X-Guest-Key: <the hotel's secret key>,
 *        optional header X-Ack: id,id,...  (parties it has saved; they are deleted first)
 *                                                                    -> {"ok":true,"parties":[...]}
 *
 * <code> is public (it is printed in the lobby QR), so posting needs no key but is rate
 * limited and strictly validated; reading needs the key. Nothing here is logged or stored
 * outside memory.
 */

type Ctx = { params: Promise<{ code: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { code } = await ctx.params;
  if (!GUEST_CODE_RE.test(code)) return NextResponse.json({ ok: false, error: "Bad code" }, { status: 400 });
  if (await tooMany(`gci-post:${clientIp(req)}`, 60, 60)) {
    return NextResponse.json({ ok: false, error: "Too many requests. Please wait a minute." }, { status: 429 });
  }

  let body: { src?: unknown; group?: unknown; guests?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return NextResponse.json({ ok: false, error: "Too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, error: "Bad body" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ ok: false, error: "Bad body" }, { status: 400 });
  }

  const src = body.src === "list" ? "list" : "self";
  const max = src === "list" ? MAX_GUESTS_LIST : MAX_GUESTS_SELF;
  if (!Array.isArray(body.guests) || body.guests.length < 1 || body.guests.length > max) {
    return NextResponse.json({ ok: false, error: `Between 1 and ${max} guests at a time` }, { status: 422 });
  }
  const group =
    typeof body.group === "string" && /^[\x20-\x7E]{0,40}$/.test(body.group.trim()) ? body.group.trim() : "";

  const guests: Guest[] = [];
  for (let i = 0; i < body.guests.length; i++) {
    const g = cleanGuest(body.guests[i]);
    if (typeof g === "string") {
      return NextResponse.json({ ok: false, error: `Guest ${i + 1}: ${g}`, guest: i + 1 }, { status: 422 });
    }
    guests.push(g);
  }

  const id = guestPut(code, src, group, guests);
  if (id === null) {
    return NextResponse.json(
      { ok: false, error: "The hotel's list is full. Please give your details at the reception." },
      { status: 507 }
    );
  }
  return NextResponse.json({ ok: true, id });
}

export async function GET(req: Request, ctx: Ctx) {
  const { code } = await ctx.params;
  if (!GUEST_CODE_RE.test(code)) return NextResponse.json({ ok: false, error: "Bad code" }, { status: 400 });
  if (await tooMany(`gci-get:${clientIp(req)}`, 300, 60)) {
    return NextResponse.json({ ok: false, error: "Too many requests" }, { status: 429 });
  }
  const key = (req.headers.get("x-guest-key") ?? "").trim();
  if (!GUEST_KEY_RE.test(key) || codeFromKey(key) !== code) {
    return NextResponse.json({ ok: false, error: "Wrong key" }, { status: 403 });
  }
  const ack = (req.headers.get("x-ack") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f]{16}$/.test(s));

  const parties = guestTake(code, ack).map((p) => ({
    id: p.id,
    at: new Date(p.at).toISOString(),
    src: p.src,
    group: p.group,
    guests: p.guests,
  }));
  return NextResponse.json({ ok: true, parties }, { headers: { "Cache-Control": "no-store" } });
}
