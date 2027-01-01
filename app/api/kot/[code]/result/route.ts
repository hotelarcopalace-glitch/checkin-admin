import { NextResponse } from "next/server";
import { kotBody, kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { KOT_MAX_RESULT_BODY, kotCleanResults, kotPutResults } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Room Service KOT relay (lib/kot-relay.ts): checkin.exe says what became of orders.
 *
 * POST /api/kot/<code>/result   header X-Hotel-Key
 *        {"results":[{"id":"..","ok":true|false,"kot":"<KOT no(s). or bill no., up to 40>","msg":"<up to 120>",
 *                     "amt":"<a bill's net amount, optional>",
 *                     "rate":[{"c":"<item code>","n":"<name>","q":"<qty>"}]  (optional: a bill refused for items without a rate)}]}
 *                                                                     -> {"ok":true}
 * Each order moves from pending to finished (kept 12 hours for the phone to read).
 */

export async function POST(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "hotel", "kot-hotel", 300);
  if (typeof code !== "string") return code;
  const body = await kotBody(req, KOT_MAX_RESULT_BODY);
  if (body instanceof NextResponse) return body;
  const results = kotCleanResults(body.value);
  if (typeof results === "string") return kotError(422, results);
  kotPutResults(code, results);
  return kotJson({ ok: true });
}
