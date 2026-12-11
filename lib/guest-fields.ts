/**
 * What the guest self check-in pages (/g/<code>, /g/<code>/list, /g/<code>/qr) share with each
 * other. Browser-safe: no Node imports (lib/guest-relay.ts, the server side, uses node:crypto
 * and must not be pulled into a page). The limits and patterns here mirror cleanGuest() there;
 * the server is still the judge, this only lets the pages complain before sending.
 *
 * Pure functions, erasable TypeScript only (a Node test can run it).
 */

import type { Guest } from "./guest-relay";

export type { Guest };

export const GUEST_CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;

/** The ID types checkin.exe knows (EVISIT.PRG). Exactly these texts. */
export const DOC_TYPES = ["AADHAAR CARD", "DRIVING LICENCE", "VOTER ID CARD", "PASSPORT", "PAN CARD", "OTHER"] as const;

export const LIMITS: Record<keyof Guest, number> = {
  name: 40, sex: 1, dob: 10, age: 3, mobile: 15, email: 60, nation: 15, addr: 150,
  city: 40, dist: 30, state: 40, pin: 6, doctp: 20, docno: 23, co: 40, room: 4,
};

export const GROUP_MAX = 40;
export const HOTEL_NAME_MAX = 60;

export function blankGuest(): Guest {
  return {
    name: "", sex: "", dob: "", age: "", mobile: "", email: "", nation: "INDIA", addr: "",
    city: "", dist: "", state: "", pin: "", doctp: "", docno: "", co: "", room: "",
  };
}

/**
 * Text for checkin.exe (a text-mode program): printable ASCII only. Accented Latin letters
 * lose their accent (E-acute becomes E), curly quotes and long dashes become plain ones, and
 * anything else that is not ASCII (Devanagari, emoji ...) is dropped.
 */
export function toAscii(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\r\n\t\u00A0]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "");
}

/** As the server's clean(): ASCII, single spaces, trimmed. */
export function tidy(s: string): string {
  return toAscii(s).replace(/ {2,}/g, " ").trim();
}

/** True when the text has something toAscii() would throw away (not merely re-spell). */
export function hasForeignLetters(s: string): boolean {
  return /[^\x20-\x7E]/.test(
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036F\u2018\u2019\u201A\u2032\u201C\u201D\u201E\u2033\u2010-\u2015\u2212\r\n\t\u00A0]/g, "")
  );
}

/** "YYYY-MM-DD" when y-m-d is a real calendar date in 1900..thisYear, else "". */
export function isoDate(y: number, m: number, d: number, now: Date = new Date()): string {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return "";
  if (y < 1900 || y > now.getFullYear() || m < 1 || m > 12 || d < 1 || d > 31) return "";
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return "";
  if (t.getTime() > now.getTime() + 86_400_000) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * The hotel's name from the "?h=" part of the lobby link. It is only ever shown as text
 * (React escapes it); here it just loses control characters and is cut to a sane length.
 */
export function cleanHotelName(h: string | string[] | undefined | null): string {
  const s = Array.isArray(h) ? h[0] : h;
  if (typeof s !== "string") return "";
  const t = s.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/g, " ").replace(/\s{2,}/g, " ").trim();
  return Array.from(t).slice(0, HOTEL_NAME_MAX).join("").trim();
}

/** A guest as it is posted: every field tidy, cut to its limit, defaults filled in. */
export function finishGuest(g: Guest): Guest {
  const out = blankGuest();
  for (const k of Object.keys(LIMITS) as (keyof Guest)[]) {
    let v = tidy(g[k] ?? "");
    if (k !== "email") v = v.toUpperCase();
    out[k] = v.slice(0, LIMITS[k]).trim();
  }
  if (!out.nation) out.nation = "INDIA";
  return out;
}
