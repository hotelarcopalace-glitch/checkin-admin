import { NextResponse } from "next/server";
import { fcmConfigured, pushCheckToken } from "@/lib/fcm";
import { kotBody, kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { kotPushLast, kotPushStart, kotPushTest } from "@/lib/kot-push";
import { kotCleanDev, kotPushSet, kotPushTokenOk } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Staff KOT: a phone lets the delay alarm reach it as a notification while its app is closed (lib/kot-push.ts).
 *
 * POST /api/kot/<code>/push   header X-Staff-Key
 *        {"dev":"<the phone's id, 16-32 letters / digits>","token":"<its push token>"}   -> {"ok":true}
 *        {"dev":"..","off":true}                                                          -> {"ok":true}   (takes it back)
 *        {"dev":"..","test":true}   -> {"ok":true} : a test notification goes to this phone in 10 seconds
 *                                      409 = no token is held for it (turn the alarm off and on)
 *        {"dev":"..","last":true}   -> {"ok":true,"last":{what,at,r,why,ack,ackAt,err,now}|null} : what became of the
 *                                      last notification sent to this phone (r = Firebase's answer, ack = the phone's)
 * The token is kept in memory only. 503 = notifications are not set up on this server, or Firebase cannot be reached.
 * 422 = Firebase does not know the token.
 */

export async function POST(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-push", 30);
  if (typeof code !== "string") return code;
  const body = await kotBody(req, 1500);
  if (body instanceof NextResponse) return body;
  const v = body.value as { dev?: unknown; token?: unknown; off?: unknown; test?: unknown; last?: unknown } | null;
  const dev = kotCleanDev(v?.dev);
  if (!dev) return kotError(422, "Bad request");
  if (v?.off === true) {
    kotPushSet(code, dev, null);
    return kotJson({ ok: true });
  }
  if (v?.last === true) return kotJson({ ok: true, last: kotPushLast(code, dev) });
  if (!fcmConfigured()) return kotError(503, "Notifications are not available right now.");
  if (v?.test === true) {
    if (!kotPushTest(code, dev)) return kotError(409, "This phone is not registered for notifications now. Turn the alarm off and on again.");
    return kotJson({ ok: true });
  }
  if (typeof v?.token !== "string" || !kotPushTokenOk(v.token)) return kotError(422, "Bad request");
  // Firebase is asked whether the token is a real one (nothing is sent to the phone)
  const chk = await pushCheckToken(v.token);
  // the log line says only how it went: never the phone, the hotel or the token
  if (chk !== "ok") console.log(`[kot-push] register: ${chk === "bad" ? "Firebase does not know the token" : "Firebase could not be asked"}`);
  if (chk === "bad") return kotError(422, "This phone could not be registered for notifications. Try again.");
  if (chk !== "ok") return kotError(503, "Notifications are not available right now.");
  if (!kotPushSet(code, dev, v.token)) return kotError(422, "Too many phones take notifications for this hotel.");
  console.log("[kot-push] register: ok");
  kotPushStart();
  return kotJson({ ok: true });
}
