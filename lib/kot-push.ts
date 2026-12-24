/**
 * Staff KOT: the delay alarm for a phone whose app is closed, as a notification (Firebase Cloud Messaging, lib/fcm.ts).
 * What is due is decided by the relay (lib/kot-relay.ts, "the delay alarm while the app is closed"); this file only
 * looks every few seconds and sends. The message carries the table / room number, the KOT number and the minutes:
 * no guest name. Tokens stay in the relay's memory; nothing is logged or written to the database. Over a restart of
 * the server the list is handed to the next process (lib/kot-push-keep.ts), so a deploy does not silence the alarm.
 */

import { randomBytes } from "crypto";
import { pushToTokenInfo } from "@/lib/fcm";
import { keepOn, keepRead, keepWrite } from "@/lib/kot-push-keep";
import { kotPushDue, kotPushDump, kotPushForAsk, kotPushRestore, kotPushSet, kotPushToken, type KotPush } from "@/lib/kot-relay";

const EVERY_MS = 15_000;
/**
 * What became of each notification, so that "why did the alarm not sound" has an answer: r = what Firebase said,
 * ack = what the phone said (true = it showed it, false = it could not, null = the phone was not heard of).
 * In memory only, for two hours; the app shows the last one of its own phone (the Status tab).
 */
type Sent = { code: string; dev: string; what: string; at: number; r: string; why: string; ack: boolean | null; ackAt: number; err: string };
export type KotPushLast = Omit<Sent, "code" | "dev"> & { now: number };

const g = globalThis as unknown as {
  __kotPushTimer?: ReturnType<typeof setInterval>;
  __kotPushBoot?: boolean;
  __kotPushSent?: Map<string, Sent>;
};
const sent = (g.__kotPushSent ??= new Map<string, Sent>());
const SENT_KEEP_MS = 2 * 3600_000;
const SENT_MAX = 400;

// what = "delay alarm" / "guest request" / "test": the log line says what became of it, never to whom it went
async function send(list: KotPush[], what: string) {
  for (const p of list) {
    const now = Date.now();
    for (const [id, s] of sent) if (now - s.at > SENT_KEEP_MS || sent.size > SENT_MAX) sent.delete(id);
    const pid = randomBytes(15).toString("base64url"); // 20 letters: the notification's own id, for the phone's answer
    const rec: Sent = { code: p.code, dev: p.dev, what, at: now, r: "", why: "", ack: null, ackAt: 0, err: "" };
    sent.set(pid, rec); // before sending: the phone may answer before Firebase does
    const { r, why } = await pushToTokenInfo(p.token, p.title, p.body, { url: `/kot/${p.code}`, tag: p.tag, icon: "/kot-192.png", alarm: "1", pid });
    rec.r = r;
    rec.why = why;
    console.log(`[kot-push] ${what}: ${r}${why ? " (" + why + ")" : ""}`);
    if (r === "gone") kotPushSet(p.code, p.dev, null);
  }
}

/** The phone's service worker: "I showed that notification" / "I could not" (app/api/kot-ack). */
export function kotPushAck(pid: string, ok: boolean, err: string) {
  const rec = sent.get(pid);
  if (!rec || rec.ack !== null) return;
  rec.ack = ok;
  rec.ackAt = Date.now();
  rec.err = ok ? "" : err.replace(/[^A-Za-z0-9 .:_-]/g, "").slice(0, 60);
  console.log(`[kot-push] phone: ${ok ? "shown" : "could not show it (" + (rec.err || "no reason given") + ")"}`);
}

/** The last notification sent to this phone in the last two hours, or null. */
export function kotPushLast(code: string, dev: string): KotPushLast | null {
  let last: Sent | null = null;
  for (const s of sent.values()) if (s.code === code && s.dev === dev && (!last || s.at >= last.at)) last = s;
  if (!last) return null;
  const { what, at, r, why, ack, ackAt, err } = last;
  return { what, at, r, why, ack, ackAt, err, now: Date.now() };
}

/**
 * "Send a test notification" in the app: the same kind of notification as the delay alarm, a few seconds from now, so
 * the waiter can close the app and see (and hear) whether it reaches the phone. False = no token is held for this phone.
 */
export function kotPushTest(code: string, dev: string): boolean {
  if (!kotPushToken(code, dev)) return false;
  const t = setTimeout(() => {
    const token = kotPushToken(code, dev); // as it is then
    if (!token) return;
    void send([{ code, dev, token, title: "Test alarm", body: "Notifications of Staff KOT reach this phone.", tag: "kot-test" }], "test");
  }, 10_000);
  t.unref?.();
  return true;
}

/** Starts the look-out (once). Called when a phone registers: before that there is nobody to tell. */
export function kotPushStart() {
  if (g.__kotPushTimer) return;
  g.__kotPushTimer = setInterval(() => {
    const due = kotPushDue();
    if (due.length > 0) void send(due, "delay alarm");
  }, EVERY_MS);
  g.__kotPushTimer.unref?.();
}

/** A guest asked for an order from a table's QR: the phones whose app is closed are told. */
export function kotPushAsk(code: string, table: string) {
  const list = kotPushForAsk(code, table);
  if (list.length > 0) void send(list, "guest request");
}

/**
 * Once, when the server process starts (instrumentation.ts): takes over the phone list the stopping process left, and
 * leaves this process's own list for the next one when it stops. The log line carries counts only.
 */
export function kotPushBoot() {
  if (g.__kotPushBoot || !keepOn()) return;
  g.__kotPushBoot = true;
  const raw = keepRead();
  if (raw !== null) {
    const n = kotPushRestore(raw);
    if (n.phones > 0) kotPushStart();
    console.log(`[kot-push] kept over the restart: ${n.phones} phone(s), ${n.kots} KOT(s)`);
  }
  const save = () => {
    const d = kotPushDump();
    if (d) keepWrite(d);
  };
  // SIGTERM is what a deploy sends; "exit" writes it once more, with what came in while the server was closing
  process.once("SIGTERM", () => {
    save();
    if (process.listenerCount("SIGTERM") === 0) process.exit(0); // nobody else ends the process: do not leave it hanging
  });
  process.on("exit", save);
}
