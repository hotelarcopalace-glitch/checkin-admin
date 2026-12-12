import { kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { KOT_MAX_STATUS_IDS, kotStatus } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Room Service KOT relay (lib/kot-relay.ts): a phone asks what became of its orders.
 *
 * GET /api/kot/<code>/status?ids=a,b,c   header X-Staff-Key (at most 30 ids)
 *        -> {"ok":true,"online":bool,"orders":[{"id":"..","st":"wait"|"done"|"fail"|"lost",
 *            "kot":"..","msg":"..","amt":".."}]}
 * "lost" = an id the server does not know (it was restarted): the phone sends the order again.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-staff", 600);
  if (typeof code !== "string") return code;
  const ids = (new URL(req.url).searchParams.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f]{16}$/.test(s));
  if (ids.length > KOT_MAX_STATUS_IDS) return kotError(422, `At most ${KOT_MAX_STATUS_IDS} ids at a time`);
  const r = kotStatus(code, [...new Set(ids)]);
  return kotJson({ ok: true, online: r.online, orders: r.orders });
}
