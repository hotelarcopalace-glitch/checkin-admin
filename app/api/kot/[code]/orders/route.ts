import { kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { KOT_MAX_WAIT_S, kotOrders, kotSetClock, kotWaitForOrder } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The long poll below holds a request for up to 25 seconds (nginx's proxy_read_timeout is 60).
export const maxDuration = 60;

/**
 * Room Service KOT relay (lib/kot-relay.ts): checkin.exe fetches the waiting orders.
 *
 * GET /api/kot/<code>/orders?wait=<0..25>&tm=<HHMMSS>   header X-Hotel-Key   (tm = the hotel computer's clock; optional)
 *        -> {"ok":true,"needState":bool,"orders":[{id,cid,age,outlet,room,waiter,by,
 *            items:[{c,q,m}],note}]}
 * LONG POLL: with nothing waiting, the request is held for up to `wait` seconds and answered
 * the moment a phone posts an order. An order is given again on every poll until its result
 * is posted (POST .../result). needState = the server holds no state for this hotel (after a
 * restart): send PUT .../state again.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "hotel", "kot-hotel", 300);
  if (typeof code !== "string") return code;
  const q = new URL(req.url).searchParams;
  const w = Number(q.get("wait") ?? "0");
  // the hotel's own clock: a phone counts on it how long a KOT has been waiting in the kitchen
  const tm = q.get("tm");
  if (tm) kotSetClock(code, tm);
  const wait = Number.isFinite(w) ? Math.min(KOT_MAX_WAIT_S, Math.max(0, w)) : 0;

  let out = kotOrders(code);
  if (out.orders.length === 0 && wait > 0) {
    await kotWaitForOrder(code, wait * 1000, req.signal);
    out = kotOrders(code);
  }
  return kotJson({ ok: true, needState: out.needState, orders: out.orders });
}
