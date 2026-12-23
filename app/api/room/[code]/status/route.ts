import { NextResponse } from "next/server";
import { kotError, kotGuestGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotGuestStatus } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Guest room order (lib/kot-relay.ts, "guest side"): what became of the orders this phone sent.
 *
 * GET /api/room/<code>/status?ids=a,b   header X-Guest-Token (at most 10 ids)
 *        -> {"ok":true,"online":bool,"orders":[{"id":"..","st":"wait"|"done"|"fail"|"lost","kot":"..","warn":bool}]}
 * The hotel's own message is for its staff and is not passed on: warn = the order was saved but the hotel program
 * said something about it (for example the kitchen printer did not print), so the guest is asked to call as well.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const g = await kotGuestGate(req, ctx, "room-view", 240);
  if (g instanceof NextResponse) return g;
  const ids = (new URL(req.url).searchParams.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f]{16}$/.test(s));
  if (ids.length > 10) return kotError(422, "At most 10 ids at a time");
  const r = kotGuestStatus(g.code, g.token, [...new Set(ids)]);
  if ("error" in r) return kotError(r.status, r.error);
  return kotJson({ ok: true, online: r.online, orders: r.orders.map((o) => ({ id: o.id, st: o.st, kot: o.kot, warn: o.st === "done" && o.msg !== "" })) });
}
