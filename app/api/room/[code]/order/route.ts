import { NextResponse } from "next/server";
import { kotBody, kotError, kotGuestGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotGuestOrder } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Guest room order (lib/kot-relay.ts, "guest side"): the guest of a room sends a food order to that room.
 *
 * POST /api/room/<code>/order   header X-Guest-Token
 *        {"cid":"<16-40 of A-Za-z0-9->","outlet":"..","items":[{"c":"<item code>","q":1..20}],"note":".."}
 *                                                                     -> {"ok":true,"id":"..."}
 * The room is the token's own: the body cannot name one. The hotel's checkin.exe saves it as a KOT of that
 * room and prints it in the kitchen, as it does for a waiter's phone. The same cid again makes no second order.
 */

export async function POST(req: Request, ctx: KotCtx) {
  const g = await kotGuestGate(req, ctx, "room-order", 20);
  if (g instanceof NextResponse) return g;
  const body = await kotBody(req, 4_000);
  if (body instanceof NextResponse) return body;
  const r = kotGuestOrder(g.code, g.token, body.value);
  if ("error" in r) return kotError(r.status, r.error);
  return kotJson({ ok: true, id: r.id });
}
