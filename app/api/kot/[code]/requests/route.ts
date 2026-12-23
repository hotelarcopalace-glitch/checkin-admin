import { NextResponse } from "next/server";
import { kotBody, kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotReqDecline, kotReqList } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Table QR, the waiter's side: the orders guests asked for from a table's QR and nobody has answered yet.
 *
 * GET  /api/kot/<code>/requests   header X-Staff-Key
 *        -> {"ok":true,"reqs":[{"id":"..","outlet":"..","table":"5","items":[{"c":"..","q":2,"m":""}],"note":"..","age":<seconds>}]}
 * POST /api/kot/<code>/requests   {"id":"..","no":true}   -> {"ok":true,"gone":bool}   (declines it; gone = it was not waiting any more)
 * Accepting is the usual POST /order of that table with "req":"<id>" added.
 */

export async function GET(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-req", 600);
  if (typeof code !== "string") return code;
  return kotJson({ ok: true, reqs: kotReqList(code) });
}

export async function POST(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-req-no", 60);
  if (typeof code !== "string") return code;
  const body = await kotBody(req, 500);
  if (body instanceof NextResponse) return body;
  const v = body.value as { id?: unknown; no?: unknown } | null;
  if (typeof v !== "object" || v === null || typeof v.id !== "string" || !/^[0-9a-f]{16}$/.test(v.id) || v.no !== true) return kotError(422, "Bad request");
  return kotJson({ ok: true, gone: !kotReqDecline(code, v.id) });
}
