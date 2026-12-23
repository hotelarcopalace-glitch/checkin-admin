import { NextResponse } from "next/server";
import { kotError, kotGuestGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotTableStatus } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Table QR: what became of what this phone asked for.
 *
 * GET /api/table/<code>/status?ids=a,b   header X-Guest-Token (at most 10 ids)
 *   -> {"ok":true,"online":bool,"orders":[{"id":"..","st":"ask"|"wait"|"done"|"fail"|"no"|"old"|"lost","kot":"..","warn":bool}]}
 * ask = waiting for a waiter, wait = accepted and going to the hotel computer, done = saved as KOT `kot`,
 * fail = accepted but the hotel computer did not save it, no = the waiter declined, old = nobody answered in time.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const g = await kotGuestGate(req, ctx, "table-status", 900);
  if (g instanceof NextResponse) return g;
  const ids = (new URL(req.url).searchParams.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f]{16}$/.test(s));
  if (ids.length > 10) return kotError(422, "At most 10 ids at a time");
  const r = kotTableStatus(g.code, g.token, [...new Set(ids)]);
  return kotJson({ ok: true, online: r.online, orders: r.orders });
}
