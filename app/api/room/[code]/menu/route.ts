import { NextResponse } from "next/server";
import { kotError, kotGuestGate, type KotCtx } from "@/lib/kot-http";
import { kotGuestView } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Guest room order (lib/kot-relay.ts, "guest side"): the phone of a guest, from the link the hotel
 * sent at check-in (https://checkin.co.in/r/<CODE><TOKEN>).
 *
 * GET /api/room/<code>/menu?h=<hash>   header X-Guest-Token
 *        -> {"ok":true,"online":bool,"room":"103","hotel":"..","hash":"..",
 *            "menu":{"outlets":[[code,name]],"groups":[[code,name]],"items":[[outlet,code,name,rate,group]]}}
 *           menu only when h is not the current hash ("menu":null when the hotel has opened no menu to guests).
 *        403 = the link is not active (checked out, or the hotel switched it off); 503 = the hotel's state is not here now.
 * Nothing of other rooms and no guest name is ever in the answer. Memory only, never logged.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const g = await kotGuestGate(req, ctx, "room-view", 240);
  if (g instanceof NextResponse) return g;
  const have = new URL(req.url).searchParams.get("h") ?? "";
  const v = kotGuestView(g.code, g.token, have);
  if ("error" in v) return kotError(v.status, v.error);
  const head = JSON.stringify({ ok: true, online: v.online, room: v.room, hotel: v.hotel, hash: v.hash });
  // the menu is kept as JSON text: it goes out as it is
  const body = v.menu === null ? head : head.slice(0, -1) + `,"menu":${v.menu}}`;
  return new NextResponse(body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
