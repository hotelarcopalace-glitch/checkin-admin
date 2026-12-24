import { NextResponse } from "next/server";
import { kotBody, kotError, kotGate, kotJson, type KotCtx } from "@/lib/kot-http";
import { KOT_MAX_STATE_BODY, kotGetState, kotPutState, kotCleanDev, kotPushSeen } from "@/lib/kot-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Room Service KOT relay (lib/kot-relay.ts): the hotel's menu and occupied rooms.
 *
 * PUT /api/kot/<code>/state   from checkin.exe, header X-Hotel-Key. Body (at most 1 MB, ASCII):
 *        {"v":1,"hotel":"..","wdate":"YYYYMMDD","outlets":[[code,name]],"groups":[[code,name]],
 *         "items":[[outlet,code,name,rate,group]],"rooms":[[room,guest,pax]],"waiters":[[code,name,outlet]],
 *         "tables":[[outlet,table,0|1|2]]}   (outlets may carry a third value: flags R T P Q)
 *                                                                     -> {"ok":true}
 * GET /api/kot/<code>/state?h=<hash>   from a phone, header X-Staff-Key
 *        -> {"ok":true,"online":bool,"hash":"..","clk":n,"state":{...}}   state only when h is not the
 *           current hash; "state":null when the server holds none. clk = the hotel computer's clock now,
 *           in seconds of its day (-1 = not known).
 *
 * The state has guest names: memory only, never logged.
 */

export async function PUT(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "hotel", "kot-state", 60);
  if (typeof code !== "string") return code;
  const body = await kotBody(req, KOT_MAX_STATE_BODY);
  if (body instanceof NextResponse) return body;
  const err = kotPutState(code, body.value);
  if (err) return kotError(422, err);
  return kotJson({ ok: true });
}

export async function GET(req: Request, ctx: KotCtx) {
  const code = await kotGate(req, ctx, "staff", "kot-staff", 600);
  if (typeof code !== "string") return code;
  const have = new URL(req.url).searchParams.get("h") ?? "";
  const s = kotGetState(code);
  // X-Dev = the phone's id, when it takes the delay alarm as a notification: "push" says whether its token is held here
  // (false after a restart of this server: the app then gives it again)
  const dev = kotCleanDev(req.headers.get("x-dev"));
  const push = dev ? `,"push":${kotPushSeen(code, dev) ? "true" : "false"}` : "";
  const head = `{"ok":true,"online":${s.online ? "true" : "false"},"hash":${JSON.stringify(s.hash)},"clk":${s.clk}${push}`;
  // the state is kept as JSON text: it goes out as it is, without being parsed again
  const tail = s.state === null ? `,"state":null}` : have === s.hash ? "}" : `,"state":${s.state}}`;
  return new NextResponse(head + tail, {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
