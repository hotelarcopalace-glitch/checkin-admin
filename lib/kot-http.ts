/**
 * What the /api/kot/<code>/... routes share: the code / key check, the rate limit and a body
 * reader with a size limit. The relay itself is lib/kot-relay.ts.
 */

import { NextResponse } from "next/server";
import { KOT_CODE_RE, KOT_GTOKEN_RE, KOT_KEY_RE, KOT_SKEY_RE, kotCodeFromKey, kotCodeFromStaffKey } from "@/lib/kot-relay";
import { clientIp, tooMany } from "@/lib/rate-limit";

export type KotCtx = { params: Promise<{ code: string }> };

const NO_STORE = { "Cache-Control": "no-store" };

export function kotJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function kotError(status: number, error: string): NextResponse {
  return kotJson({ ok: false, error }, status);
}

/**
 * The start of every route: a well-formed code, not too many requests from this address
 * (`max` a minute, counted per `bucket`), and the right key for the caller. Returns the code,
 * or the response to send back.
 */
export async function kotGate(
  req: Request,
  ctx: KotCtx,
  who: "hotel" | "staff",
  bucket: string,
  max: number
): Promise<string | NextResponse> {
  const { code } = await ctx.params;
  if (!KOT_CODE_RE.test(code)) return kotError(400, "Bad code");
  if (await tooMany(`${bucket}:${clientIp(req)}`, max, 60)) {
    return kotError(429, "Too many requests. Please wait a minute.");
  }
  if (who === "hotel") {
    const key = (req.headers.get("x-hotel-key") ?? "").trim();
    if (!KOT_KEY_RE.test(key) || kotCodeFromKey(key) !== code) return kotError(403, "Wrong key");
  } else {
    const skey = (req.headers.get("x-staff-key") ?? "").trim();
    if (!KOT_SKEY_RE.test(skey) || kotCodeFromStaffKey(skey) !== code) return kotError(403, "Wrong key");
  }
  return code;
}

/**
 * The start of every /api/room/<code>/... route (a guest's phone, from the link the hotel sent at check-in):
 * a well-formed code and guest token (header X-Guest-Token), and not too many requests from this address.
 * Whether the token is one of the hotel's active ones is checked by the relay. The token never goes into the
 * rate-limit table (that is Postgres): the limit is counted per address only.
 */
export async function kotGuestGate(
  req: Request,
  ctx: KotCtx,
  bucket: string,
  max: number
): Promise<{ code: string; token: string } | NextResponse> {
  const { code } = await ctx.params;
  if (!KOT_CODE_RE.test(code)) return kotError(400, "Bad link");
  if (await tooMany(`${bucket}:${clientIp(req)}`, max, 60)) {
    return kotError(429, "Too many requests. Please wait a minute.");
  }
  const token = (req.headers.get("x-guest-token") ?? "").trim();
  if (!KOT_GTOKEN_RE.test(token)) return kotError(403, "Bad link");
  return { code, token };
}

/** Reads a JSON body of at most `max` bytes. Returns the value, or the response to send back. */
export async function kotBody(req: Request, max: number): Promise<{ value: unknown } | NextResponse> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) return kotError(413, "Too large");
  let raw = "";
  try {
    if (req.body) {
      const reader = req.body.getReader();
      const dec = new TextDecoder();
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel().catch(() => {});
          return kotError(413, "Too large");
        }
        raw += dec.decode(value, { stream: true });
      }
      raw += dec.decode();
    }
    return { value: JSON.parse(raw) };
  } catch {
    return kotError(400, "Bad body");
  }
}
