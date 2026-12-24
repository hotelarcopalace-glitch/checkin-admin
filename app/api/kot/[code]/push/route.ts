import { NextResponse } from "next/server";
import { fcmConfigured, pushCheckToken } from "@/lib/fcm";
import { kotBody, kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotPushStart } from "@/lib/kot-push";
import { kotCleanDev, kotPushSet, kotPushTokenOk } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Staff KOT: a phone lets the delay alarm reach it as a notification while its app is closed (lib/kot-push.ts).
 *
 * POST /api/kot/<code>/push   header X-Staff-Key
 *        {"dev":"<the phone's id, 16-32 letters / digits>","token":"<its push token>"}   -> {"ok":true}
 *        {"dev":"..","off":true}                                                          -> {"ok":true}   (takes it back)
 * The token is kept in memory only. 503 = notifications are not set up on this server, or Firebase cannot be reached.
 * 422 = Firebase does not know the token.
 */

export async function POST(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-push", 30);
  if (typeof code !== "string") return code;
  const body = await kotBody(req, 1500);
  if (body instanceof NextResponse) return body;
  const v = body.value as { dev?: unknown; token?: unknown; off?: unknown } | null;
  const dev = kotCleanDev(v?.dev);
  if (!dev) return kotError(422, "Bad request");
  if (v?.off === true) {
    kotPushSet(code, dev, null);
    return kotJson({ ok: true });
  }
  if (!fcmConfigured()) return kotError(503, "Notifications are not available right now.");
  if (typeof v?.token !== "string" || !kotPushTokenOk(v.token)) return kotError(422, "Bad request");
  // Firebase is asked whether the token is a real one (nothing is sent to the phone)
  const chk = await pushCheckToken(v.token);
  if (chk === "bad") return kotError(422, "This phone could not be registered for notifications. Try again.");
  if (chk !== "ok") return kotError(503, "Notifications are not available right now.");
  if (!kotPushSet(code, dev, v.token)) return kotError(422, "Too many phones take notifications for this hotel.");
  kotPushStart();
  return kotJson({ ok: true });
}
