/**
 * Staff KOT: carries the delay alarm's list (the phones' push tokens, and which phone sent which KOT) over a restart of
 * this server. The list lives in memory; a deploy restarts the server, and a phone whose app is closed cannot give its
 * token again by itself, so without this every deploy silenced the alarm until each waiter opened the app.
 *
 * The process that is stopping writes the list to one file (readable by this user only); the process that starts reads
 * it and deletes it at once. So it is on disk only for the seconds of the restart: never in the database, never in a log.
 * A file older than a few minutes (a crash, a reboot) is thrown away unread.
 */

import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_AGE_MS = 15 * 60_000;
const MAX_BYTES = 8 * 1024 * 1024;

/** Where the list is handed over; null = not on this machine (a developer's computer). KOT_PUSH_KEEP names another file. */
function keepFile(): string | null {
  if (process.env.KOT_PUSH_KEEP) return process.env.KOT_PUSH_KEEP;
  return process.env.NODE_ENV === "production" ? join(homedir(), ".checkin-kot-push.json") : null;
}

export function keepOn(): boolean {
  return keepFile() !== null;
}

/** Called while the process stops: synchronous, and it never throws. */
export function keepWrite(data: unknown): boolean {
  const f = keepFile();
  if (!f) return false;
  try {
    const text = JSON.stringify(data);
    if (text.length > MAX_BYTES) return false;
    writeFileSync(f + ".tmp", text, { mode: 0o600 });
    renameSync(f + ".tmp", f);
    return true;
  } catch {
    return false;
  }
}

/** Called once when the process starts: gives the list back and deletes the file. Null = there is none (or it is stale / unreadable). */
export function keepRead(now = Date.now()): unknown | null {
  const f = keepFile();
  if (!f) return null;
  let out: unknown | null = null;
  try {
    const st = statSync(f);
    if (st.isFile() && st.size <= MAX_BYTES && now - st.mtimeMs <= MAX_AGE_MS) out = JSON.parse(readFileSync(f, "utf8")) as unknown;
  } catch {
    out = null; // no file, or not what this program wrote
  }
  for (const x of [f, f + ".tmp"]) {
    try {
      unlinkSync(x);
    } catch {
      /* it was not there */
    }
  }
  return out;
}
