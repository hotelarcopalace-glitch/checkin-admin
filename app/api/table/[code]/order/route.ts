import { NextResponse } from "next/server";
import { kotBody, kotError, kotGuestGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotPushAsk } from "@/lib/kot-push";
import { kotTableAsk } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Table QR: the guest at the table asks for an order. It does not go to the kitchen: it waits until a waiter
 * accepts it on the Staff KOT app (then it becomes the table's KOT) or declines it.
 *
 * POST /api/table/<code>/order   header X-Guest-Token
 *        {"cid":"<16-40 of A-Za-z0-9->","items":[{"c":"<item code>","q":1..20}],"note":".."}   -> {"ok":true,"id":".."}
 * The table and the outlet are the token's own; the same cid again answers with the same id.
 */

export async function POST(req: Request, ctx: KotCtx) {
  const g = await kotGuestGate(req, ctx, "table-order", 30);
  if (g instanceof NextResponse) return g;
  const body = await kotBody(req, 4000);
  if (body instanceof NextResponse) return body;
  const r = kotTableAsk(g.code, g.token, body.value);
  if ("error" in r) return kotError(r.status, r.error);
  if (r.fresh) kotPushAsk(g.code, r.table); // waiters whose app is closed get a notification
  return kotJson({ ok: true, id: r.id });
}
