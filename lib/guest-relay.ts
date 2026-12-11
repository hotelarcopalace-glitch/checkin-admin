/**
 * Guest self check-in relay: guests (or a tour operator) fill their own details on
 * /g/<code> (or upload a rooming list on /g/<code>/list); checkin.exe at the hotel, which
 * owns the secret key behind <code>, fetches them.
 *
 * Same rule as lib/aadhaar-relay.ts: the details live ONLY in this process's memory, for at
 * most TTL_MS, and are deleted once the hotel PC has confirmed it has them. Nothing is
 * written to Postgres, to disk or to a log, so nothing ends up in a backup. It works because
 * production is a single `next start` process (Linode).
 *
 * Two codes, so that the printed lobby QR cannot be used to read anything:
 *   key  (24 chars)  secret, made by checkin.exe, kept in the hotel's data folder.
 *   code (12 chars)  public, printed in the lobby QR: codeFromKey(key).
 * Posting needs only the code; fetching needs the key (the server derives the code from it,
 * so there is no hotel registry to keep).
 */

import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const GUEST_CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;
export const GUEST_KEY_RE = /^[A-HJ-NP-Z2-9]{24}$/;

/** The public code of a secret key. checkin.exe computes the same (GSTSELF.PRG, GslCode). */
export function codeFromKey(key: string): string {
  const h = createHash("sha256").update("checkin-guest-link:" + key, "latin1").digest();
  let c = "";
  for (let i = 0; i < 12; i++) c += ALPHABET[h[i] & 31];
  return c;
}

const TTL_MS = 3 * 60 * 60 * 1000;
const MAX_PARTIES_PER_HOTEL = 400;
const MAX_GUESTS_PER_HOTEL = 1500;
const MAX_GUESTS_TOTAL = 30_000;
export const MAX_BODY = 60_000;
export const MAX_GUESTS_SELF = 12;
export const MAX_GUESTS_LIST = 60;

/** One guest, as checkin.exe's guest list (EVISIT.PRG, EVGST file) holds it. */
export type Guest = {
  name: string;
  sex: string; // M / F / O / ""
  dob: string; // YYYY-MM-DD or ""
  age: string; // whole years, when the date of birth is not known
  mobile: string;
  email: string;
  nation: string;
  addr: string;
  city: string;
  dist: string;
  state: string;
  pin: string;
  doctp: string;
  docno: string;
  co: string; // father's / husband's name
  room: string; // rooming lists only
};

export type Party = { id: string; at: number; src: "self" | "list"; group: string; guests: Guest[] };

const g = globalThis as unknown as { __guestRelay?: Map<string, Party[]> };
const store: Map<string, Party[]> = g.__guestRelay ?? (g.__guestRelay = new Map());

const LIMITS: Record<keyof Guest, number> = {
  name: 40, sex: 1, dob: 10, age: 3, mobile: 15, email: 60, nation: 15, addr: 150,
  city: 40, dist: 30, state: 40, pin: 6, doctp: 20, docno: 23, co: 40, room: 4,
};

/** Printable ASCII only (checkin.exe is a text-mode program), single spaces, trimmed. */
function clean(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  if (s.length > max) return null;
  if (!/^[\x20-\x7E]*$/.test(s)) return null;
  return s;
}

/** Validates one guest; returns the cleaned record or an error text. */
export function cleanGuest(raw: unknown): Guest | string {
  if (typeof raw !== "object" || raw === null) return "Bad guest";
  const r = raw as Record<string, unknown>;
  const out = {} as Guest;
  for (const k of Object.keys(LIMITS) as (keyof Guest)[]) {
    const v = clean(r[k], LIMITS[k]);
    if (v === null) return `Field "${k}" is too long or has letters other than English`;
    out[k] = v;
  }
  if (out.name.length < 2 || !/[A-Za-z]/.test(out.name)) return "Name is required";
  out.sex = out.sex.toUpperCase();
  if (!["", "M", "F", "O"].includes(out.sex)) return "Bad gender";
  if (out.dob && !/^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(out.dob)) return "Bad date of birth";
  if (out.age && !/^\d{1,3}$/.test(out.age)) return "Bad age";
  if (out.pin && !/^\d{6}$/.test(out.pin)) return "Bad PIN code";
  if (out.mobile && !/^[+0-9 -]{7,15}$/.test(out.mobile)) return "Bad mobile number";
  if (out.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) return "Bad email";
  return out;
}

function sweep(now: number) {
  for (const [code, list] of store) {
    const keep = list.filter((p) => now - p.at <= TTL_MS);
    if (keep.length === 0) store.delete(code);
    else if (keep.length !== list.length) store.set(code, keep);
  }
}

function totalGuests(): number {
  let n = 0;
  for (const list of store.values()) for (const p of list) n += p.guests.length;
  return n;
}

/** Adds one party for this hotel code. Returns its id, or null when the hotel's queue is full. */
export function guestPut(code: string, src: "self" | "list", group: string, guests: Guest[]): string | null {
  const now = Date.now();
  sweep(now);
  const list = store.get(code) ?? [];
  const have = list.reduce((n, p) => n + p.guests.length, 0);
  if (list.length >= MAX_PARTIES_PER_HOTEL || have + guests.length > MAX_GUESTS_PER_HOTEL) return null;
  if (totalGuests() + guests.length > MAX_GUESTS_TOTAL) return null;
  const id = randomBytes(8).toString("hex");
  list.push({ id, at: now, src, group, guests });
  store.set(code, list);
  return id;
}

/**
 * For checkin.exe: first forgets the parties it confirms it has saved (ack), then returns
 * what is still waiting. A party is deleted only by an ack (or by its age), so a download
 * that fails half way loses nothing.
 */
export function guestTake(code: string, ack: string[]): Party[] {
  const now = Date.now();
  sweep(now);
  let list = store.get(code) ?? [];
  if (ack.length > 0) {
    list = list.filter((p) => !ack.includes(p.id));
    if (list.length === 0) store.delete(code);
    else store.set(code, list);
  }
  return list;
}

/** How many parties wait for this hotel (the pages do not show more than a count). */
export function guestWaiting(code: string): number {
  sweep(Date.now());
  return (store.get(code) ?? []).length;
}
