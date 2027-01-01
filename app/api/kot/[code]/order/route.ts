import { NextResponse } from "next/server";
import { kotBody, kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { KOT_MAX_ORDER_BODY, kotCleanDev, kotCleanOrder, kotPutOrder, kotPutOrderForReq } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Room Service KOT relay (lib/kot-relay.ts): a waiter's phone sends an order.
 *
 * POST /api/kot/<code>/order   header X-Staff-Key
 *        {"cid":"<16-40 of A-Za-z0-9->","outlet":"..","room":".." OR "table":".." (+ "pax":"4"),"waiter":"..","by":"..",
 *         "items":[{"c":"<item code>","q":1..99,"m":"remark"}],"note":".."}
 *   or, to make the bill of a running table:  {"cid":"..","outlet":"..","table":"..","bill":true,"by":".."}
 *   or, to settle the bill made for a table:  {"cid":"..","outlet":"..","table":"..","settle":true,"pm":"1|3|6|7",
 *         "pc":"<mode code from state.pay>","txn":"..","rrn":"..","amt":"<amount due shown>",
 *         "recv":"<amount taken now, when less than amt: a part payment>","by":".."}
 *         Room Credit: "pm":"5","pc":"","croom":"<occupied room whose account takes the bill>"
 *         B.T.C.: "pm":"4","pc":"<account code from state.btc>"
 *         Cheque / DD: "pm":"2","pc":"","chq":"<its number>"
 *         with an allowance: "allow":"<Rs. taken off what is due>" (outlet flag L, up to state.amax)
 *   a bill may carry "disc":"<discount %>" (outlet flag E, up to state.dmax)
 *   a bill (or a direct bill) may carry "rates":[{"c":"<item code>","r":"<rate>"}] for items that have no rate in the outlet
 *   a bill may carry "gphone":"<guest's 10 digit mobile>" and "gname":"<guest's name>" (outlet flag G; flag N = the mobile is compulsory)
 *   a KOT may be complimentary: "compl":true (outlet flag M); a table's also names "croom":"<occupied room it is for>"
 *   a table's KOT may be a House Consumption KOT: "hc":"<code of a name in state.hc>" (outlet flag H)
 *   a table shift: { cid, outlet, table:"<running table>", shift:true, to:"<free table>", by } (outlet flag F)
 *   one KOT of a table to another (free or running) table: the same with "kot":"<KOT no. from state.kots>" (outlet flag K)
 *                                                                     -> {"ok":true,"id":"..."}
 * a table's KOT may answer a guest's request from the table's QR: "req":"<id from GET /requests>" (the first phone gets it)
 * The same cid again answers with the same id and makes no second order.
 */

export async function POST(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-order", 60);
  if (typeof code !== "string") return code;
  const body = await kotBody(req, KOT_MAX_ORDER_BODY);
  if (body instanceof NextResponse) return body;
  const order = kotCleanOrder(body.value);
  if (typeof order === "string") return kotError(422, order);
  // "dev" = the phone's id, when it takes the delay alarm of its KOTs as a notification (lib/kot-push.ts)
  const dev = kotCleanDev((body.value as { dev?: unknown }).dev);
  if (dev) order.dev = dev;
  const reqId = (body.value as { req?: unknown }).req;
  if (reqId !== undefined && (typeof reqId !== "string" || !/^[0-9a-f]{16}$/.test(reqId))) return kotError(422, "Bad order");
  const r = typeof reqId === "string" ? kotPutOrderForReq(code, order, reqId) : kotPutOrder(code, order);
  if ("error" in r) return kotError(r.status, r.error);
  return kotJson({ ok: true, id: r.id });
}
