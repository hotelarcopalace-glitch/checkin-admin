import { NextResponse } from "next/server";
import { kotError, kotGuestGate, type KotCtx } from "@/lib/kot-http";
import { kotTableView } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Table QR (lib/kot-relay.ts, "a table's guest"): the table, the outlet and its menu for the phone that scanned the
 * QR printed for a restaurant table.
 *
 * GET /api/table/<code>/menu?h=<hash the phone has>   header X-Guest-Token (the table's token)
 *        -> {"ok":true,"online":bool,"table":"5","outlet":"RESTAURANT","hotel":"..","hash":".."[,"menu":{outlets,groups,items}]}
 * "menu" is left out when the phone already has the current one.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const g = await kotGuestGate(req, ctx, "table-view", 300);
  if (g instanceof NextResponse) return g;
  const have = (new URL(req.url).searchParams.get("h") ?? "").trim();
  const v = kotTableView(g.code, g.token, /^[0-9a-f]{16}$/.test(have) ? have : "");
  if ("error" in v) return kotError(v.status, v.error);
  const head = JSON.stringify({ ok: true, online: v.online, table: v.table, outlet: v.outlet, hotel: v.hotel, hash: v.hash });
  // the menu is already JSON text: it is put in as it is
  const body = v.menu === null ? head : head.slice(0, -1) + ',"menu":' + v.menu + "}";
  return new NextResponse(body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
