import { kotJson } from "@/lib/kot-http";
import { kotPushAck } from "@/lib/kot-push";
import { clientIp, tooMany } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Staff KOT: the phone's service worker says what became of a delay-alarm notification (public/firebase-messaging-sw.js).
 *
 * POST /api/kot-ack   {"id":"<the notification's own random id>","ok":true|false,"err":"<error name>"}   -> {"ok":true}
 * No key: the id is a random one made for that single notification and says nothing about the phone or the hotel.
 * An unknown id is answered the same way. Kept in memory only (lib/kot-push.ts).
 */
export async function POST(req: Request) {
  if (await tooMany(`kot-ack:${clientIp(req)}`, 30, 60)) return kotJson({ ok: false }, 429);
  let v: { id?: unknown; ok?: unknown; err?: unknown } | null = null;
  try {
    const raw = await req.text();
    if (raw.length <= 300) v = JSON.parse(raw);
  } catch {
    v = null;
  }
  if (v && typeof v.id === "string" && /^[A-Za-z0-9_-]{20}$/.test(v.id)) {
    kotPushAck(v.id, v.ok === true, typeof v.err === "string" ? v.err : "");
  }
  return kotJson({ ok: true });
}
