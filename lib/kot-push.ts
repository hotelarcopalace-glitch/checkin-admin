/**
 * Staff KOT: the delay alarm for a phone whose app is closed, as a notification (Firebase Cloud Messaging, lib/fcm.ts).
 * What is due is decided by the relay (lib/kot-relay.ts, "the delay alarm while the app is closed"); this file only
 * looks every few seconds and sends. The message carries the table / room number, the KOT number and the minutes:
 * no guest name. Tokens stay in the relay's memory; nothing is logged or written to the database.
 */

import { pushToToken } from "@/lib/fcm";
import { kotPushDue, kotPushForAsk, kotPushSet, type KotPush } from "@/lib/kot-relay";

const EVERY_MS = 15_000;
const g = globalThis as unknown as { __kotPushTimer?: ReturnType<typeof setInterval> };

async function send(list: KotPush[]) {
  for (const p of list) {
    const r = await pushToToken(p.token, p.title, p.body, { url: `/kot/${p.code}`, tag: p.tag, icon: "/kot-192.png", alarm: "1" });
    if (r === "gone") kotPushSet(p.code, p.dev, null);
  }
}

/** Starts the look-out (once). Called when a phone registers: before that there is nobody to tell. */
export function kotPushStart() {
  if (g.__kotPushTimer) return;
  g.__kotPushTimer = setInterval(() => {
    const due = kotPushDue();
    if (due.length > 0) void send(due);
  }, EVERY_MS);
  g.__kotPushTimer.unref?.();
}

/** A guest asked for an order from a table's QR: the phones whose app is closed are told. */
export function kotPushAsk(code: string, table: string) {
  const list = kotPushForAsk(code, table);
  if (list.length > 0) void send(list);
}
