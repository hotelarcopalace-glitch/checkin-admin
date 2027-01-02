"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * CHECKIN Owner: the hotel's Night Audit Summary (Reports > MIS > Night Audit Summary in the
 * desktop program) on the owner's phone: sold rooms, collection and sales, for each of the last
 * weeks, with month-to-date and year-to-date.
 *
 * Where the figures come from: the hotel PC (UTILITY.exe, Office Sync sender) runs that very
 * report in the background at every sync, encrypts its lines with the hotel's "mobile key" and
 * sends them to /api/sync/<hotel id>/summary. This page fetches the blob and opens it in the
 * browser with the key the owner typed or scanned once (UTILITY > Misc. > Office Sync > 7).
 * The key stays in this phone (localStorage); the server only ever sees a token derived from it
 * and cannot read the figures.
 *
 * Must stay in step with MobSend() / MobileKey() in CKSYNC.PRG and MOBSUM.PRG (desktop suite):
 *   key text   = <hotel id, 8> + base32(secret, 20 bytes)      (shown in groups of 4)
 *   read token = hex(HMAC-SHA256(secret, "cksync-mread-v1"))
 *   blob       = nonce(12) + AES-256-GCM(JSON) + tag(16), key = HMAC-SHA256(secret, "cksync-menc-v1")
 *   JSON       = {"v":1,"asof":"YYYYMMDDHHMMSS","wdate":"YYYYMMDD","days":{"YYYYMMDD":"H|..\nR|..|t|m|y\n.."},
 *                 "occ":"OS|rooms|adults|children\nO|room|regd no|guest|adults|children|ref|net tariff|disc %|net tariff less discount|arrival YYYYMMDDHHMM
 *                        |meal plan|GST for one night|GST kind (P = posted last night, E = estimate, empty = none)|advance balance
 *                        |category|status O or D (leaving today)|departure YYYYMMDD|room|F&B|laundry|phone|misc|paid out|taxes|total
 *                        |transfer|posted up to YYYYMMDD|nights posted|balance payable
 *                        \nO|#C|category 1;category 2\nO|#|room|category|V or N or B\n.."}
 *   Room sales (Reports > Accounts > Front Office > Daily Sales): "O|#SD|date;date;.." lists the days the hotel computer
 *   sent (the running day and the last ten), and each "O|#S|date|O or C|fields" line is one room of that day - O = occupied
 *   room (posted at the Night Audit), C = check-out room (charged on the day of check-out). The fields are separated by TABs:
 *   room, regd no, guest, pax, ref, meal plan, invoice no, room, plan, F&B, laundry, phone, misc, paid out, taxes, round off,
 *   total (empty = 0). It opens from the "Sold rooms" tile, for the day chosen at the top.
 *   Room status (the F2 screen of CHECKIN): the "O|#C|" line gives the categories in order and each "O|#|" line a room
 *   that is not occupied (V vacant, N not ready, B blocked). The charges are what has been posted to the room so far
 *   (up to the last night audit); balance payable = total + transfer - advance.
 *   The list shows the net tariff after the discount (the last field); a hotel computer that does not send
 *   that field yet shows the amount before the discount, with "less n% disc." beside it.
 *   Meal plan, GST and advance are the last four fields; a hotel computer that does not send them yet shows
 *   the list as before (new fields are always added at the END of the line, never in the middle).
 *   "occ" is the Occupancy List (rooms occupied right now, as of "asof"); a hotel with an older CHECKIN.exe
 *   does not send it and the button is then not shown.
 */

const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LS_HOTELS = "ckowner.hotels.v1";
const LS_ACTIVE = "ckowner.active.v1";
const LS_DATA = "ckowner.data.v1.";
/** Booking requests this phone has sent and not yet cleared: only the request id, dates and room count (no guest details). */
const LS_BOOK = "ckowner.book.v1.";
/** The server drops a request the hotel computer has not collected in this time. */
const BOOK_TTL_MS = 12 * 60 * 60 * 1000;

type Hotel = { hid: string; key: string; name: string };
type Row = { head: boolean; label: string; t: number | null; m: number | null; y: number | null };
type Charges = { room: number; fb: number; laundry: number; phone: number; misc: number; paidOut: number; taxes: number; total: number; transfer: number; upto: string; nights: number; balance: number };
type OccRow = { room: string; regd: string; name: string; adults: number; children: number; ref: string; net: number; disc: number; less: boolean; arr: string; plan: string; gst: number | null; gstEst: boolean; adv: number; cat?: string; st?: "O" | "D"; dep?: string; sum?: Charges | null; stay?: number | null; coPlan?: string; billTo?: string; hasFolio?: boolean };
type FolioLine = { date: string; vno: string; text: string; dr: number; cr: number };
type FreeRoom = { room: string; cat: string; st: "V" | "N" | "B" };
type SaleRow = { out: boolean; room: string; regd: string; name: string; pax: string; ref: string; plan: string; inv: string; roomAmt: number; planAmt: number; fb: number; laundry: number; phone: number; misc: number; paidOut: number; taxes: number; round: number; total: number };
type ResRow = { id: string; arr: string; time: string; nights: number; name: string; rooms: number; inRooms: number; detail: string; pax: number; ref: string; plan: string; tariff: number; disc: number; adv: number; waiting: boolean; matured: boolean; voucher: string; booked: string; remark: string; btc: number };
/** A Room Category that can be booked: its code in CHECKIN, its rooms, and the free rooms day by day from `from`. */
type BookCat = { i: number; code: string; name: string; rooms: number; from: string; free: number[] };
/** The hotel computer's answer to a booking request: OK (made), NO (refused), ERR (problem), RUN (being made). */
type BookRes = { id: string; st: string; rid: string; msg: string; at: string };
type BookReq = { id: string; at: number; arr: string; nights: number; rooms: number };
type Occ = { rooms: OccRow[]; adults: number; children: number; cats?: string[]; free?: FreeRoom[]; sales?: Record<string, SaleRow[]>; folio?: Record<string, FolioLine[]>; resv?: ResRow[]; resvAll?: number; bcats?: BookCat[]; plans?: string[]; planDef?: number };
type Snapshot = { name: string; at: string; asof: string; wdate: string; days: Record<string, Row[]>; occ?: Occ; canBook?: boolean; res?: BookRes[] };
type Period = "t" | "m" | "y";
type Metric = "sale" | "coll" | "rooms";
type LoadState = "idle" | "loading" | "empty" | "denied" | "offline";

/* ------------------------------------------------------------------ key and crypto */

function parseKey(text: string): { hid: string; key: string } | null {
  let s = text.trim();
  const i = s.indexOf("#k=");
  if (i >= 0) s = s.slice(i + 3);
  s = s.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (s.length !== 40) return null;
  const hid = s.slice(0, 8).toLowerCase();
  const key = s.slice(8);
  for (const ch of key) if (!B32.includes(ch)) return null;
  return { hid, key };
}

function b32decode(s: string): Uint8Array {
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const ch of s) {
    buf = (buf << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
      buf &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}

async function hmac(key: Uint8Array, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg) as BufferSource));
}

const hex = (u: Uint8Array) => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");

function parseRows(text: string): Row[] {
  const rows: Row[] = [];
  const num = (s: string | undefined) => (s === undefined || s === "" || !isFinite(Number(s)) ? null : Number(s));
  for (const line of text.split("\n")) {
    const p = line.split("|");
    if (p[0] === "H" && p[1]) rows.push({ head: true, label: p[1], t: null, m: null, y: null });
    else if (p[0] === "R" && p[1]) rows.push({ head: false, label: p[1], t: num(p[2]), m: num(p[3]), y: num(p[4]) });
  }
  return rows;
}

/**
 * Collection and Outstanding as two separate blocks. The report's COLLECTION block carries B.T.C. (bills sent to a
 * company's account) and IN HOUSE (O.S.) (what the guests in house owe): neither is money received, so they move to
 * a block of their own with their total, Outstanding = B.T.C. + In house.
 * A CHECKIN.exe from before 05-12-2026 lists B.T.C. above "Total :" and counts it in that total; it is then taken out
 * of the total here, so that Collection means the same on every day (cash + bank + card + e-wallet).
 * Safe to run again on rows that were already shaped.
 */
function shapeRows(rows: Row[]): Row[] {
  const is = (r: Row, k: string) => !r.head && norm(r.label) === k;
  if (rows.some((r) => r.head && norm(r.label) === "OUTSTANDING")) return rows;
  const h = rows.findIndex((r) => r.head && norm(r.label) === "COLLECTION");
  if (h < 0) return rows;
  let end = rows.findIndex((r, i) => i > h && r.head);
  if (end < 0) end = rows.length;
  const block = rows.slice(h + 1, end);
  const bi = block.findIndex((r) => is(r, "BTC"));
  const gi = block.findIndex((r) => is(r, "INHOUSEOS"));
  if (bi < 0 && gi < 0) return rows;
  const ti = block.findIndex((r) => is(r, "TOTAL"));
  const btc = bi >= 0 ? block[bi] : null;
  const inh = gi >= 0 ? block[gi] : null;
  const less = (a: number | null, b: number | null | undefined) => (a === null ? null : Math.round((a - (b ?? 0)) * 100) / 100);
  const plus = (a: number | null | undefined, b: number | null | undefined) => (a == null && b == null ? null : Math.round(((a ?? 0) + (b ?? 0)) * 100) / 100);
  const inTotal = btc !== null && ti >= 0 && bi < ti;
  const coll = block
    .filter((_, i) => i !== bi && i !== gi)
    .map((r) => (inTotal && is(r, "TOTAL") ? { ...r, t: less(r.t, btc.t), m: less(r.m, btc.m), y: less(r.y, btc.y) } : r));
  const out: Row[] = [{ head: true, label: "OUTSTANDING", t: null, m: null, y: null }];
  if (btc) out.push(btc);
  if (inh) out.push(inh);
  out.push({ head: false, label: "TOTAL OUTSTANDING", t: plus(btc?.t, inh?.t), m: plus(btc?.m, inh?.m), y: plus(btc?.y, inh?.y) });
  return [...rows.slice(0, h + 1), ...coll, ...out, ...rows.slice(end)];
}

/** "202611291128" -> "29/11/26 11:28" (as CHECKIN shows it); "" when the hotel computer did not send it. */
function niceArr(s: string | undefined) {
  if (!s || !/^\d{8}/.test(s)) return "";
  const d = `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(2, 4)}`;
  return /^\d{12}$/.test(s) ? `${d} ${s.slice(8, 10)}:${s.slice(10, 12)}` : d;
}

/** Nights of the stay from the arrival and the departure date ("yyyymmdd..."); null when either is missing. */
function stayOf(arr: string | undefined, dep: string | undefined) {
  if (!arr || !dep || !/^\d{8}/.test(arr) || !/^\d{8}/.test(dep)) return null;
  const d = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  const nights = Math.round((d(dep) - d(arr)) / 86400000);
  return nights >= 0 && nights < 3660 ? nights : null;
}

/** The Occupancy List lines; undefined when the hotel did not send the list at all. */
function parseOcc(text: unknown): Occ | undefined {
  if (typeof text !== "string" || !text.startsWith("OS|")) return undefined;
  const n = (s: string | undefined) => (s !== undefined && s !== "" && isFinite(Number(s)) ? Number(s) : 0);
  const rooms: OccRow[] = [];
  let cats: string[] | undefined;
  let free: FreeRoom[] | undefined;
  let sales: Record<string, SaleRow[]> | undefined;
  let folio: Record<string, FolioLine[]> | undefined;
  let resv: ResRow[] | undefined;
  let resvAll: number | undefined;
  let bcats: BookCat[] | undefined;
  let plans: string[] | undefined;
  let planDef: number | undefined;
  for (const line of text.split("\n")) {
    const p = line.split("|");
    if (p[0] === "O" && (p[1] === "#VC" || p[1] === "#VP" || p[1] === "#VA")) {
      // for the New booking form (see MOBRES.PRG): Room Categories, plans, free rooms day by day
      const f = (p[2] ?? "").split("\t");
      if (p[1] === "#VC") {
        if (f.length >= 4 && /^[0-9a-f]{2,16}$/.test(f[1])) (bcats = bcats ?? []).push({ i: n(f[0]), code: f[1], name: f[2].trim(), rooms: n(f[3]), from: "", free: [] });
      } else if (p[1] === "#VP") {
        planDef = n(f[0]);
        plans = f.slice(1, 5).map((x) => x.trim());
      } else {
        const c = bcats?.find((x) => x.i === n(f[0]));
        if (c && /^\d{8}$/.test(f[1] ?? "")) {
          c.from = f[1];
          c.free = (f[2] ?? "").split(",").map((x) => n(x));
        }
      }
      continue;
    }
    if (p[0] === "O" && p[1] === "#VD") {
      // reservations were sent (the list may be empty): how many in all, when the far ones were left out
      resv = resv ?? [];
      resvAll = n(p[3]);
      continue;
    }
    if (p[0] === "O" && p[1] === "#V") {
      // one reservation, tab-separated (see MOBSUM.PRG)
      const f = (p[2] ?? "").split("\t");
      if (f.length >= 16 && /^\d{8}$/.test(f[1]))
        (resv = resv ?? []).push({ id: f[0].trim(), arr: f[1], time: /^\d\d:\d\d$/.test(f[2]) && f[2] !== "00:00" ? f[2] : "", nights: n(f[3]), name: f[4], rooms: n(f[5]), inRooms: n(f[6]), detail: f[7], pax: n(f[8]), ref: f[9] || "Direct", plan: f[10].trim(), tariff: n(f[11]), disc: n(f[12]), adv: n(f[13]), waiting: f[14] === "N", matured: f[15] === "Y", voucher: (f[16] ?? "").trim(), booked: /^\d{8}$/.test(f[17] ?? "") ? f[17] : "", remark: (f[18] ?? "").trim(), btc: n(f[19]) });
      continue;
    }
    if (p[0] === "O" && p[1] === "#F") {
      // one line of a room's folio: date, voucher no., particulars, charges, credit (tab-separated)
      const f = (p[3] ?? "").split("\t");
      if (p[2] && f.length >= 5) ((folio = folio ?? {})[p[2]] = folio[p[2]] ?? []).push({ date: /^\d{8}$/.test(f[0]) ? f[0] : "", vno: f[1].trim(), text: f[2], dr: n(f[3]), cr: n(f[4]) });
    } else if (p[0] === "O" && p[1] === "#SD") {
      sales = sales ?? {};
      for (const d of (p[2] ?? "").split(";")) if (/^\d{8}$/.test(d)) sales[d] = sales[d] ?? [];
    } else if (p[0] === "O" && p[1] === "#S") {
      const f = (p[4] ?? "").split("\t");
      const d = p[2] ?? "";
      if (/^\d{8}$/.test(d) && f.length >= 17) {
        sales = sales ?? {};
        (sales[d] = sales[d] ?? []).push({ out: p[3] === "C", room: f[0], regd: f[1], name: f[2], pax: f[3], ref: f[4], plan: f[5], inv: f[6], roomAmt: n(f[7]), planAmt: n(f[8]), fb: n(f[9]), laundry: n(f[10]), phone: n(f[11]), misc: n(f[12]), paidOut: n(f[13]), taxes: n(f[14]), round: n(f[15]), total: n(f[16]) });
      }
    } else if (p[0] === "O" && p[1] === "#C") {
      cats = (p[2] ?? "").split(";").map((c) => c.trim()).filter(Boolean);
      free = free ?? [];
    } else if (p[0] === "O" && p[1] === "#") {
      if (p[2]) (free = free ?? []).push({ room: p[2], cat: (p[3] ?? "").trim(), st: p[4] === "N" || p[4] === "B" ? p[4] : "V" });
    } else if (p[0] === "O" && p.length >= 8) rooms.push({ room: p[1], regd: p[2], name: p[3], adults: n(p[4]), children: n(p[5]), ref: p[6] || "Direct", net: n(p.length >= 10 ? p[9] : p[7]), disc: n(p[8]), less: p.length >= 10, arr: niceArr(p[10]), plan: (p[11] ?? "").trim(), gst: p[13] === "P" || p[13] === "E" ? n(p[12]) : null, gstEst: p[13] === "E", adv: n(p[14]), cat: (p[15] ?? "").trim(), st: p[16] === "D" ? "D" : "O", dep: niceArr(p[17]), sum: p.length >= 30 && p[25] !== "" ? { room: n(p[18]), fb: n(p[19]), laundry: n(p[20]), phone: n(p[21]), misc: n(p[22]), paidOut: n(p[23]), taxes: n(p[24]), total: n(p[25]), transfer: n(p[26]), upto: niceArr(p[27]), nights: n(p[28]), balance: n(p[29]) } : null, stay: p.length >= 34 && p[30] !== "" ? n(p[30]) : stayOf(p[10], p[17]), coPlan: (p[31] ?? "").trim(), billTo: (p[32] ?? "").trim(), hasFolio: p[33] === "1" });
  }
  return { rooms, adults: rooms.reduce((a, r) => a + r.adults, 0), children: rooms.reduce((a, r) => a + r.children, 0), cats, free, sales, folio, resv, resvAll, bcats, plans, planDef };
}

async function fetchSnapshot(h: Hotel): Promise<{ state: LoadState; snap?: Snapshot }> {
  const secret = b32decode(h.key);
  const token = hex(await hmac(secret, "cksync-mread-v1"));
  let res: Response;
  try {
    res = await fetch(`/api/sync/${h.hid}/summary`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  } catch {
    return { state: "offline" };
  }
  if (res.status === 204) return { state: "empty" };
  if (res.status === 401) return { state: "denied" };
  if (!res.ok) return { state: "offline" };
  try {
    const j = (await res.json()) as { name: string; at: string; blob: string };
    const raw = Uint8Array.from(atob(j.blob), (c) => c.charCodeAt(0));
    const enc = await hmac(secret, "cksync-menc-v1");
    const k = await crypto.subtle.importKey("raw", enc as BufferSource, "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) as BufferSource }, k, raw.slice(12) as BufferSource);
    const d = JSON.parse(new TextDecoder().decode(plain)) as { asof: string; wdate: string; days: Record<string, string>; occ?: string; book?: unknown; res?: unknown };
    const days: Record<string, Row[]> = {};
    for (const [date, text] of Object.entries(d.days ?? {})) if (/^\d{8}$/.test(date)) days[date] = parseRows(String(text));
    const occ = parseOcc(d.occ);
    const answers: BookRes[] = Array.isArray(d.res)
      ? (d.res as Record<string, unknown>[])
          .filter((r) => r && typeof r.id === "string" && typeof r.st === "string")
          .map((r) => ({ id: String(r.id), st: String(r.st), rid: String(r.rid ?? ""), msg: String(r.msg ?? ""), at: String(r.at ?? "") }))
      : [];
    // the hotel has switched on "New booking from the owner's phone" and its CHECKIN can make one
    const canBook = d.book === 1 && !!occ?.bcats?.length;
    return { state: "idle", snap: { name: String(j.name ?? ""), at: String(j.at ?? ""), asof: String(d.asof ?? ""), wdate: String(d.wdate ?? ""), days, occ, canBook, res: answers } };
  } catch {
    // the blob did not open with this key
    return { state: "denied" };
  }
}

/* ------------------------------------------------------------------ new booking: phone -> hotel
 *
 * The one thing this app sends to the hotel. The request is encrypted here with the same key that opens the
 * figures (the server cannot read it) and waits on the server until the hotel computer collects it; CHECKIN
 * itself then makes the reservation, or refuses it, and the answer comes back with the next figures.
 */

async function sealBooking(h: Hotel, req: unknown): Promise<string> {
  const enc = await hmac(b32decode(h.key), "cksync-menc-v1");
  const k = await crypto.subtle.importKey("raw", enc as BufferSource, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, k, new TextEncoder().encode(JSON.stringify(req)) as BufferSource));
  let bin = "";
  for (const b of iv) bin += String.fromCharCode(b);
  for (const b of ct) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** POST = leave a request, DELETE = withdraw one the hotel computer has not collected. status 0 = no connection. */
async function inboxCall(h: Hotel, method: "POST" | "DELETE", body: unknown): Promise<{ status: number; removed: number; error: string }> {
  try {
    const token = hex(await hmac(b32decode(h.key), "cksync-mread-v1"));
    const res = await fetch(`/api/sync/${h.hid}/inbox`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    let j: { removed?: unknown; error?: unknown } = {};
    try {
      j = (await res.json()) as typeof j;
    } catch {
      /* no body */
    }
    return { status: res.status, removed: typeof j.removed === "number" ? j.removed : 0, error: typeof j.error === "string" ? j.error : "" };
  } catch {
    return { status: 0, removed: 0, error: "" };
  }
}

/* ------------------------------------------------------------------ small helpers */

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9%]/g, "");
const find = (rows: Row[] | undefined, label: string) => rows?.find((r) => !r.head && norm(r.label) === norm(label));

const toDate = (d: string) => new Date(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
const niceDate = (d: string) => toDate(d).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const shortDate = (d: string) => toDate(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** "20261129083500" (the hotel computer's own clock) -> "29 Nov, 8:35 am" */
function niceAsOf(s: string) {
  if (!/^\d{14}$/.test(s)) return "";
  const t = new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)), Number(s.slice(8, 10)), Number(s.slice(10, 12)));
  return t.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function niceStamp(iso: string) {
  const t = new Date(iso);
  if (isNaN(t.getTime())) return "";
  return t.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

const isCount = (label: string) => ["NEWARRIVALS", "SOLDROOMS"].includes(norm(label));
const isPercent = (label: string) => norm(label).includes("%");

function money(n: number | null, decimals = 2) {
  if (n === null) return "—";
  return n.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** 1,25,000 -> "1.25 L", 1,20,00,000 -> "1.2 Cr": big figures for the three tiles at the top. */
function compact(n: number | null) {
  if (n === null) return "—";
  const a = Math.abs(n);
  if (a >= 1e7) return `${(n / 1e7).toFixed(2).replace(/\.?0+$/, "")} Cr`;
  if (a >= 1e5) return `${(n / 1e5).toFixed(2).replace(/\.?0+$/, "")} L`;
  return Math.round(n).toLocaleString("en-IN");
}

function cell(r: Row, p: Period) {
  const v = r[p];
  if (v === null) return "—";
  if (isCount(r.label)) return Math.round(v).toLocaleString("en-IN");
  if (isPercent(r.label)) return `${v.toFixed(2)}%`;
  return money(v);
}

const PERIODS: { id: Period; label: string }[] = [
  { id: "t", label: "Day" },
  { id: "m", label: "Month to date" },
  { id: "y", label: "Year to date" },
];

const METRICS: { id: Metric; label: string; row: string }[] = [
  { id: "sale", label: "Sale", row: "TOTAL SALE" },
  { id: "coll", label: "Collection", row: "Total :" },
  { id: "rooms", label: "Sold rooms", row: "SOLD ROOMS" },
];

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the app still works for this visit */
  }
}

/* ------------------------------------------------------------------ page */

export default function OwnerPage() {
  const [ready, setReady] = useState(false);
  const [hotels, setHotels] = useState<Hotel[]>([]);
  const [active, setActive] = useState("");
  const [rawSnap, setSnap] = useState<Snapshot | null>(null);
  const [state, setState] = useState<LoadState>("idle");
  const [date, setDate] = useState("");
  const [period, setPeriod] = useState<Period>("t");
  const [metric, setMetric] = useState<Metric>("sale");
  const [sheet, setSheet] = useState(false);
  const [occOpen, setOccOpen] = useState(false);
  const [rsOpen, setRsOpen] = useState(false);
  const [saleOpen, setSaleOpen] = useState(false);
  const [resvOpen, setResvOpen] = useState(false);
  const [bookOpen, setBookOpen] = useState(false);
  const [reqs, setReqs] = useState<BookReq[]>([]);
  const lastFetch = useRef(0);

  const hotel = hotels.find((h) => h.hid === active) ?? hotels[0];

  const refresh = useCallback(async (h: Hotel) => {
    setState("loading");
    lastFetch.current = Date.now();
    const r = await fetchSnapshot(h);
    if (r.snap) {
      setSnap(r.snap);
      save(LS_DATA + h.hid, r.snap);
      if (r.snap.name && r.snap.name !== h.name) {
        setHotels((list) => {
          const next = list.map((x) => (x.hid === h.hid ? { ...x, name: r.snap!.name } : x));
          save(LS_HOTELS, next);
          return next;
        });
      }
    }
    setState(r.state);
  }, []);

  const addHotel = useCallback((text: string): string | null => {
    const k = parseKey(text);
    if (!k) return "That does not look like a mobile app key. It has the hotel id and 8 groups of 4 letters.";
    setHotels((list) => {
      const next = [...list.filter((x) => x.hid !== k.hid), { hid: k.hid, key: k.key, name: "" }];
      save(LS_HOTELS, next);
      return next;
    });
    setActive(k.hid);
    save(LS_ACTIVE, k.hid);
    return null;
  }, []);

  // first load: saved hotels, and a key that arrived in the link (#k=...), which is then taken out of the address
  useEffect(() => {
    const list = load<Hotel[]>(LS_HOTELS, []).filter((h) => h && typeof h.hid === "string" && typeof h.key === "string");
    setHotels(list);
    setActive(load<string>(LS_ACTIVE, list[0]?.hid ?? ""));
    if (location.hash.startsWith("#k=")) {
      addHotel(location.hash);
      history.replaceState(null, "", location.pathname);
    }
    setReady(true);
  }, [addHotel]);

  // hotel chosen: show what this phone saw last, then fetch the latest
  useEffect(() => {
    if (!ready || !hotel) return;
    setSnap(load<Snapshot | null>(LS_DATA + hotel.hid, null));
    setReqs(load<BookReq[]>(LS_BOOK + hotel.hid, []).filter((r) => r && typeof r.id === "string" && typeof r.at === "number"));
    setBookOpen(false);
    setDate("");
    void refresh(hotel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hotel?.hid, hotel?.key]);

  // coming back to the app after a while: fetch again
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === "visible" && hotel && Date.now() - lastFetch.current > 60_000) void refresh(hotel);
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [hotel, refresh]);

  // Collection and Outstanding apart, on every day (also on what this phone saved before)
  const snap = useMemo(() => (rawSnap ? { ...rawSnap, days: Object.fromEntries(Object.entries(rawSnap.days).map(([d, r]) => [d, shapeRows(r)])) } : null), [rawSnap]);

  const dates = useMemo(() => (snap ? Object.keys(snap.days).sort() : []), [snap]);

  // like the report itself: open on the last audited day (the day before the working date)
  const defaultDate = useMemo(() => {
    if (!snap || !dates.length) return "";
    const audited = dates.filter((d) => d < snap.wdate);
    return audited.length ? audited[audited.length - 1] : dates[dates.length - 1];
  }, [snap, dates]);

  const sel = date && dates.includes(date) ? date : defaultDate;
  const rows = snap && sel ? snap.days[sel] : undefined;
  const idx = dates.indexOf(sel);
  const running = !!snap && sel === snap.wdate;

  if (!ready) return <main className="min-h-dvh bg-[#e4e7ed]" />;

  if (!hotel) return <Setup onAdd={addHotel} />;

  const removeHotel = (hid: string) => {
    const next = hotels.filter((h) => h.hid !== hid);
    setHotels(next);
    save(LS_HOTELS, next);
    try {
      localStorage.removeItem(LS_DATA + hid);
      localStorage.removeItem(LS_BOOK + hid);
    } catch {
      /* ignore */
    }
    const a = next[0]?.hid ?? "";
    setActive(a);
    save(LS_ACTIVE, a);
    if (!next.length) setSnap(null);
  };

  const stale = snap ? Date.now() - new Date(snap.at).getTime() > 2 * 60 * 60 * 1000 : false;

  const putReqs = (next: BookReq[]) => {
    setReqs(next);
    save(LS_BOOK + hotel.hid, next);
  };

  return (
    <main className="min-h-dvh bg-[#e4e7ed] pb-10 text-[#241d12]">
      {/* top: hotel, date, period */}
      <div className="sticky top-0 z-10 bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => setSheet(true)} className="min-w-0 flex-1 text-left" aria-label="Hotels">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[17px] font-semibold">{hotel.name || snap?.name || "My hotel"}</span>
              <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0 opacity-70" aria-hidden>
                <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5f1c24]">Night Audit Summary</div>
          </button>
          <button
            onClick={() => void refresh(hotel)}
            disabled={state === "loading"}
            aria-label="Refresh"
            className="grid h-10 w-10 place-items-center rounded-full bg-black/10 active:bg-black/20 disabled:opacity-60"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" className={state === "loading" ? "animate-spin" : ""} aria-hidden>
              <path
                d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {snap && sel && (
          <div className="mx-auto mt-3 max-w-xl">
            <div className="flex items-center gap-1 rounded-2xl bg-white shadow-sm p-1.5 ring-1 ring-black/5">
              <button
                onClick={() => idx > 0 && setDate(dates[idx - 1])}
                disabled={idx <= 0}
                aria-label="Previous day"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl active:bg-black/5 disabled:opacity-25"
              >
                <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden>
                  <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <div className="min-w-0 flex-1 text-center">
                <div className="truncate text-[15px] font-semibold leading-tight">{niceDate(sel)}</div>
                <div className={`mt-0.5 flex items-center justify-center gap-1.5 text-[11px] ${running ? "font-medium text-[#9c4508]" : "text-[#6e6350]"}`}>
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${running ? "bg-[#c85a11]" : "bg-[#2f8a44]"}`} aria-hidden />
                  {running ? "Running day · figures so far" : "Night audit done"}
                </div>
              </div>
              <button
                onClick={() => idx < dates.length - 1 && setDate(dates[idx + 1])}
                disabled={idx >= dates.length - 1}
                aria-label="Next day"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl active:bg-black/5 disabled:opacity-25"
              >
                <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden>
                  <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl bg-white shadow-sm p-1 text-[12.5px] ring-1 ring-black/5">
              {PERIODS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setPeriod(p.id)}
                  className={`rounded-lg py-1.5 font-semibold transition ${period === p.id ? "bg-[#5f1c24] text-white shadow-sm" : "text-[#5c5242] active:bg-black/5"}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="mx-auto max-w-xl px-4">
        {state === "denied" && (
          <Notice tone="red" title="This key does not open the hotel's figures">
            The key was typed wrongly, or the hotel was set up again since. Remove this hotel (tap its name above) and add it again with the key shown on the
            hotel computer: UTILITY › Misc. › Office Sync › 7. Mobile app key.
          </Notice>
        )}
        {state === "offline" && (
          <Notice tone="amber" title="Could not reach the server">
            Check the internet on this phone and tap refresh.{snap ? " Showing what this phone saw last." : ""}
          </Notice>
        )}
        {state === "empty" && !snap && (
          <Notice tone="amber" title="The hotel has not sent anything yet">
            The hotel computer sends its figures by itself every few minutes while it is on and connected to the internet. It needs the latest CHECKIN and
            UTILITY programs.
          </Notice>
        )}
        {stale && state !== "offline" && snap && (
          <Notice tone="amber" title={`Last received from the hotel: ${niceStamp(snap.at)}`}>
            The hotel computer may be switched off or without internet. These are the figures as of that time.
          </Notice>
        )}

        {!snap && state === "loading" && <p className="mt-10 text-center text-sm text-[#7a6f5c]">Getting the figures…</p>}

        {snap?.occ && (
          <>
            <GroupLabel left="In house now" right={niceAsOf(snap.asof) ? `as of ${niceAsOf(snap.asof)}` : ""} />
            <OccButton occ={snap.occ} onOpen={() => setOccOpen(true)} />
          </>
        )}
        {snap?.occ?.free && <RoomButton occ={snap.occ} onOpen={() => setRsOpen(true)} />}
        {snap?.occ?.resv && (
          <>
            <GroupLabel left="Reservations" right={/^\d{8}$/.test(snap.wdate) ? `arriving from ${shortDate(snap.wdate)}` : ""} />
            <ResvButton list={snap.occ.resv} wdate={snap.wdate} onOpen={() => setResvOpen(true)} />
          </>
        )}
        {snap?.canBook && snap.occ?.bcats && (
          <button
            onClick={() => setBookOpen(true)}
            className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#5f1c24] py-3 text-[14.5px] font-semibold text-white shadow-sm active:bg-[#4a151c]"
          >
            <svg width="15" height="15" viewBox="0 0 12 12" aria-hidden>
              <path d="M6 1.5v9M1.5 6h9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            New booking
          </button>
        )}
        {reqs.length > 0 && (
          <BookRequests
            reqs={reqs}
            results={snap?.res ?? []}
            onDismiss={(id) => putReqs(reqs.filter((r) => r.id !== id))}
            onWithdraw={async (id) => {
              const r = await inboxCall(hotel, "DELETE", { id });
              if (r.status === 200 && r.removed > 0) putReqs(reqs.filter((x) => x.id !== id));
              else if (r.status === 200) void refresh(hotel);
              return r.status === 200 ? (r.removed > 0 ? "gone" : "taken") : "offline";
            }}
          />
        )}

        {snap && rows && (
          <>
            <GroupLabel left={PERIODS.find((p) => p.id === period)?.label ?? ""} right={`${period === "t" ? "" : "up to "}${shortDate(sel)}`} />
            <Tiles rows={rows} period={period} onSold={snap.occ?.sales ? () => setSaleOpen(true) : undefined} />
            {running && (
              <p className="mt-2.5 rounded-xl bg-[#fff6e3] px-3.5 py-2.5 text-[12.5px] leading-snug text-[#7a5410] ring-1 ring-[#f0dcae]">
                This day is still running. Collection and F&amp;B are as of now; sold rooms and room revenue are added when the Night Audit is done.
              </p>
            )}
            <Trend snap={snap} dates={dates} sel={sel} metric={metric} onMetric={setMetric} onPick={setDate} />
            <Sections rows={rows} period={period} />
            <p className="mt-6 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
                Received from the hotel computer: {niceStamp(snap.at)}
              <br />
              Same figures as Reports › MIS › Night Audit Summary in CHECKIN.
            </p>
          </>
        )}
        {snap && !rows && state !== "loading" && <p className="mt-10 text-center text-sm text-[#7a6f5c]">No report days received yet.</p>}

        <InstallHint />
      </div>

      {occOpen && snap?.occ && <OccSheet occ={snap.occ} asof={snap.asof} hotel={hotel.name || snap.name} onClose={() => setOccOpen(false)} />}
      {rsOpen && snap?.occ?.free && <RoomSheet occ={snap.occ} asof={snap.asof} hotel={hotel.name || snap.name} onClose={() => setRsOpen(false)} />}
      {resvOpen && snap?.occ?.resv && (
        <ResvSheet list={snap.occ.resv} all={snap.occ.resvAll ?? snap.occ.resv.length} wdate={snap.wdate} asof={snap.asof} hotel={hotel.name || snap.name} onClose={() => setResvOpen(false)} />
      )}
      {bookOpen && snap?.occ?.bcats && (
        <BookSheet
          hotel={hotel}
          hotelName={hotel.name || snap.name}
          cats={snap.occ.bcats}
          plans={snap.occ.plans ?? []}
          planDef={snap.occ.planDef ?? 1}
          wdate={snap.wdate}
          stale={stale}
          lastSeen={niceStamp(snap.at)}
          results={snap.res ?? []}
          onSent={(r) => putReqs([...reqs.filter((x) => x.id !== r.id), r])}
          onSeen={(id) => putReqs(reqs.filter((x) => x.id !== id))}
          onRefresh={() => void refresh(hotel)}
          onClose={() => setBookOpen(false)}
        />
      )}
      {saleOpen && snap?.occ?.sales && sel && (
        <SaleSheet rows={snap.occ.sales[sel]} date={sel} running={running} hotel={hotel.name || snap.name} onClose={() => setSaleOpen(false)} />
      )}

      {sheet && (
        <HotelSheet
          hotels={hotels}
          active={hotel.hid}
          onClose={() => setSheet(false)}
          onPick={(hid) => {
            setActive(hid);
            save(LS_ACTIVE, hid);
            setSheet(false);
          }}
          onRemove={removeHotel}
          onAdd={addHotel}
        />
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ pieces */

function Notice({ tone, title, children }: { tone: "red" | "amber"; title: string; children: React.ReactNode }) {
  const c = tone === "red" ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <div className={`mt-4 rounded-2xl border px-4 py-3 ${c}`}>
      <div className="text-sm font-semibold">{title}</div>
      <div className="mt-1 text-[13px] leading-snug opacity-90">{children}</div>
    </div>
  );
}

const paxText = (adults: number, children: number) => (children ? `${adults} + ${children} ch` : String(adults));

/** The small heading above a group of cards on the home screen. */
function GroupLabel({ left, right }: { left: string; right?: string }) {
  return (
    <div className="mb-2 mt-5 flex items-baseline justify-between gap-3 px-1">
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5c5242]">{left}</span>
      {right ? <span className="truncate text-[11.5px] text-[#8a7f6b]">{right}</span> : null}
    </div>
  );
}

const CARD_TITLE = "min-w-0 flex-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#b07410]";

/** Rooms occupied right now and the guests in them: opens the Occupancy List. */
function OccButton({ occ, onOpen }: { occ: Occ; onOpen: () => void }) {
  const net = occ.rooms.reduce((a, r) => a + r.net, 0);
  const cells: { value: string; label: string }[] = [
    { value: String(occ.rooms.length), label: occ.rooms.length === 1 ? "Room" : "Rooms" },
    { value: String(occ.adults + occ.children), label: occ.children ? `Pax · ${occ.children} ch` : "Pax" },
    { value: `₹${money(net, 0)}`, label: "Net tariff / night" },
  ];
  return (
    <button onClick={onOpen} className="block w-full rounded-2xl bg-white px-4 py-3.5 text-left shadow-sm ring-1 ring-black/5 active:bg-[#fbf7ef]">
      <div className="mb-3 flex items-center gap-2">
        <div className={CARD_TITLE}>Occupancy list</div>
        <span className="text-[11.5px] text-[#8a7f6b]">Guests &amp; folios</span>
        <svg width="16" height="16" viewBox="0 0 12 12" className="shrink-0 text-[#8a7f6b]" aria-hidden>
          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <div className="grid grid-cols-[1fr_1fr_1.5fr] text-center">
        {cells.map((c, i) => (
          <div key={c.label} className={`min-w-0 px-1 ${i ? "border-l border-black/10" : ""}`}>
            <div className="whitespace-nowrap text-[21px] font-semibold leading-none tabular-nums text-[#241d12]">{c.value}</div>
            <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">{c.label}</div>
          </div>
        ))}
      </div>
    </button>
  );
}

/* ---- Room status: the F2 screen of CHECKIN. Same five states and the same colours. ---- */

type RoomSt = "O" | "D" | "V" | "N" | "B";
const ST_NAME: Record<RoomSt, string> = { O: "Occupied", D: "Departure", V: "Vacant", N: "Not ready", B: "Blocked" };
/** Each state in its own full colour, as on the board in CHECKIN: the head of a room card, a room badge. */
const ST_HEAD: Record<RoomSt, string> = {
  O: "bg-[#2443c2] text-white",
  D: "bg-[#12b3c4] text-white",
  V: "bg-[#e9f6ec] text-[#178a36]",
  N: "bg-[#c1272d] text-white",
  B: "bg-[#161616] text-white",
};
type Tile = { room: string; cat: string; st: RoomSt; row?: OccRow };

/** Every room of the hotel with its state, grouped by category in the order CHECKIN shows them. */
function roomTiles(occ: Occ): { cats: { name: string; tiles: Tile[] }[]; count: Record<RoomSt, number> } {
  const tiles: Tile[] = [
    ...occ.rooms.map((r): Tile => ({ room: r.room.trim(), cat: r.cat || "", st: r.st === "D" ? "D" : "O", row: r })),
    ...(occ.free ?? []).map((f): Tile => ({ room: f.room.trim(), cat: f.cat, st: f.st })),
  ];
  const count: Record<RoomSt, number> = { O: 0, D: 0, V: 0, N: 0, B: 0 };
  for (const t of tiles) count[t.st]++;
  const names = [...(occ.cats ?? [])];
  for (const t of tiles) if (!names.includes(t.cat)) names.push(t.cat);
  const cats = names
    .map((name) => ({ name, tiles: tiles.filter((t) => t.cat === name).sort((a, b) => a.room.localeCompare(b.room, undefined, { numeric: true })) }))
    .filter((c) => c.tiles.length > 0);
  return { cats, count };
}

const ST_KEYS: RoomSt[] = ["O", "D", "V", "N", "B"];
/** The colour of each state as a small mark. */
const ST_MARK: Record<RoomSt, string> = { O: "#2443c2", D: "#12b3c4", V: "#178a36", N: "#c1272d", B: "#3a352c" };

/** The five counts as one strip: a bar split in proportion, then each count with its name. */
function StatusStrip({ count }: { count: Record<RoomSt, number> }) {
  const total = ST_KEYS.reduce((a, k) => a + count[k], 0);
  return (
    <div>
      <div className={`flex h-1.5 gap-[3px] overflow-hidden rounded-full ${total ? "" : "bg-black/10"}`} aria-hidden>
        {ST_KEYS.filter((k) => count[k] > 0).map((k) => (
          <span key={k} className="rounded-full" style={{ flex: `${count[k]} 1 0%`, background: ST_MARK[k] }} />
        ))}
      </div>
      <div className="mt-3 grid grid-cols-5">
        {ST_KEYS.map((k, i) => (
          <div key={k} className={`min-w-0 px-0.5 text-center ${i ? "border-l border-black/10" : ""}`}>
            <div className={`text-[21px] font-semibold leading-none tabular-nums ${count[k] ? "text-[#241d12]" : "text-[#b9b0a0]"}`}>{count[k]}</div>
            <div className="mt-1.5 flex items-center justify-center gap-1 text-[10px] font-medium text-[#6e6350]">
              <span className="hidden h-1.5 w-1.5 shrink-0 rounded-full min-[360px]:block" style={{ background: ST_MARK[k] }} aria-hidden />
              <span className="truncate">{ST_NAME[k]}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The five counts, coloured as in CHECKIN: opens Room status. */
function RoomButton({ occ, onOpen }: { occ: Occ; onOpen: () => void }) {
  const { count } = roomTiles(occ);
  const total = ST_KEYS.reduce((a, k) => a + count[k], 0);
  return (
    <button onClick={onOpen} className="mt-2.5 block w-full rounded-2xl bg-white px-4 py-3.5 text-left shadow-sm ring-1 ring-black/5 active:bg-[#fbf7ef]">
      <div className="mb-3 flex items-center gap-2">
        <div className={CARD_TITLE}>Room status</div>
        <span className="text-[11.5px] tabular-nums text-[#8a7f6b]">{total} rooms</span>
        <svg width="16" height="16" viewBox="0 0 12 12" className="shrink-0 text-[#8a7f6b]" aria-hidden>
          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <StatusStrip count={count} />
    </button>
  );
}

/**
 * The bill of a room in house. CHECKIN posts the room rent at the Night Audit, so a room that arrived today has
 * nothing posted yet: for such a room today's rent (net tariff) and its GST are added here, as they will be posted.
 * A plan whose name ends in "AI" has the tax inside the tariff, so the tax is taken out of the rent, not added to it.
 */
function billOf(r: OccRow): (Charges & { today: boolean }) | null {
  const c = r.sum;
  if (!c) return null;
  if (c.nights > 0 || Math.abs(c.room) >= 0.005 || r.net <= 0) return { ...c, today: false };
  const gst = r.gst ?? 0;
  const inside = /AI$/i.test(r.plan);
  const room = inside ? Math.max(r.net - gst, 0) : r.net;
  return { ...c, room: c.room + room, taxes: c.taxes + gst, total: c.total + room + gst, balance: c.balance + room + gst, today: true };
}

/** One amount on a room card: short label on the left, the amount in its own colour on the right. */
function CardLine({ label, amount, color, always, strong }: { label: string; amount: number; color: string; always?: boolean; strong?: boolean }) {
  if (!always && Math.abs(amount) < 0.005) return null;
  return (
    <div className={`flex items-baseline justify-between gap-2 ${strong ? "text-[12.5px] font-semibold" : "text-[11.5px]"}`}>
      <span className="truncate text-[#5f5544]">{label}</span>
      <span className="shrink-0 tabular-nums" style={{ color }}>
        {money(amount)}
      </span>
    </div>
  );
}

/** One room as a card, like the board in CHECKIN: a room in house shows its guest and bill on the card itself. */
function RoomCard({ tile, selected, onOpen }: { tile: Tile; selected: boolean; onOpen: () => void }) {
  const r = tile.row;
  const c = r ? billOf(r) : null;
  return (
    <button
      onClick={onOpen}
      className={`flex flex-col overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 ring-black/10 active:opacity-90 ${selected ? "outline outline-2 outline-offset-2 outline-[#e39a1b]" : ""}`}
    >
      <div className={`flex items-baseline justify-between gap-2 px-3 py-2 ${ST_HEAD[tile.st]}`}>
        <span className="text-[21px] font-semibold leading-none tabular-nums">{tile.room || "—"}</span>
        <span className="truncate text-[10.5px] font-semibold uppercase tracking-wide opacity-90">{ST_NAME[tile.st]}</span>
      </div>
      {!r && (
        <div className="grid min-h-[52px] flex-1 place-items-center px-3 py-3 text-[12px] text-[#8a7f6b]">
          {tile.st === "V" ? "Ready" : tile.st === "N" ? "Housekeeping" : "Not for sale"}
        </div>
      )}
      {r && (
        <div className="flex flex-1 flex-col px-3 pb-2.5 pt-2">
          <div className="line-clamp-2 break-words text-[13px] font-semibold leading-snug text-[#241d12]">{r.name || "—"}</div>
          <div className={`mt-0.5 truncate text-[11.5px] ${r.ref === "Direct" ? "text-[#7a6f5c]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>
          <div className="mt-0.5 truncate text-[11.5px] text-[#7a6f5c]">
            {r.plan ? `${r.plan} · ` : ""}Pax {paxText(r.adults, r.children)}
          </div>
          {r.arr && <div className="mt-0.5 truncate text-[11.5px] tabular-nums text-[#7a6f5c]">Arr. {noYear(r.arr)}</div>}
          {c ? (
            <>
              <div className="mt-1.5 space-y-0.5 border-t border-black/10 pt-1.5">
                <CardLine label="Room" amount={c.room} color="#2f5fd0" always />
                <CardLine label="F & B" amount={c.fb} color="#c97712" />
                <CardLine label="Laundry" amount={c.laundry} color="#0e8f87" />
                <CardLine label="Tel." amount={c.phone} color="#8a55c9" />
                <CardLine label="Misc." amount={c.misc} color="#c0528a" />
                <CardLine label="Paid out" amount={c.paidOut} color="#7a6f5c" />
                <CardLine label="Taxes" amount={c.taxes} color="#5b6b7d" />
              </div>
              <div className="mt-1 space-y-0.5 border-t border-black/10 pt-1">
                <CardLine label="Total" amount={c.total} color="#241d12" always strong />
                <CardLine label="Transfer" amount={c.transfer} color="#4a4fc4" />
                <CardLine label="Advance" amount={-r.adv} color="#2f8a44" />
              </div>
              <div className={`mt-auto flex flex-wrap items-baseline justify-between gap-x-2 rounded-lg px-2 py-1.5 ${c.balance > 0.005 ? "bg-[#fdeceb] text-[#a11d22]" : "bg-[#e8f5ea] text-[#1f6d33]"}`} style={{ marginTop: 6 }}>
                <span className="text-[10.5px] font-semibold uppercase tracking-wide">Balance</span>
                <span className="ml-auto text-[13.5px] font-semibold tabular-nums">{money(c.balance)}</span>
              </div>
              {c.today && <div className="mt-1 text-[10.5px] leading-snug text-[#8a7f6b]">Today&apos;s rent{r.gst !== null ? " + GST" : ""}, not posted yet</div>}
            </>
          ) : (
            <div className="mt-1.5 border-t border-black/10 pt-1.5 text-[11px] text-[#8a7f6b]">Bill not sent yet</div>
          )}
        </div>
      )}
    </button>
  );
}

/** One line of the room's bill summary; a zero amount is not shown unless `always` is set. */
function ChargeLine({ label, amount, color, always, strong }: { label: string; amount: number; color: string; always?: boolean; strong?: boolean }) {
  if (!always && Math.abs(amount) < 0.005) return null;
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1 ${strong ? "text-[15px] font-semibold" : "text-[13.5px]"}`}>
      <span className="flex items-center gap-2">
        <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} aria-hidden />
        {label}
      </span>
      <span className="font-medium tabular-nums" style={{ color }}>
        {money(amount)}
      </span>
    </div>
  );
}

/** Guest, reference, plan, pax and the bill summary of one room; a short note for a room that is not occupied. */
function RoomDetail({ tile, onClose }: { tile: Tile; onClose: () => void }) {
  const r = tile.row;
  const c = r ? billOf(r) : null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 max-h-[78vh] overflow-y-auto rounded-t-3xl bg-white px-4 pb-[calc(env(safe-area-inset-bottom)+18px)] pt-3 text-[#241d12] shadow-[0_-8px_30px_rgba(0,0,0,0.25)]">
      <div className="mx-auto max-w-xl">
        <div className="flex items-center gap-3">
          <div className={`grid h-11 min-w-12 shrink-0 place-items-center rounded-xl px-2 text-[16px] font-semibold tabular-nums ${ST_HEAD[tile.st]}`}>{tile.room || "—"}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15.5px] font-semibold leading-snug">{r ? r.name || "—" : ST_NAME[tile.st]}</div>
            <div className="truncate text-[12px] text-[#7a6f5c]">
              {tile.cat ? `${tile.cat} · ` : ""}
              {ST_NAME[tile.st]}
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-black/5 active:bg-black/10">
            <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden>
              <path d="M2.5 2.5l7 7m0-7l-7 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {!r && (
          <p className="mt-4 text-[13px] text-[#7a6f5c]">
            {tile.st === "V" ? "This room is vacant and ready." : tile.st === "N" ? "This room is vacant but not ready yet (housekeeping)." : "This room is blocked."}
          </p>
        )}

        {r && (
          <>
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-2xl bg-[#e4e7ed] px-3.5 py-3 text-[12.5px]">
              <div>
                <div className="text-[10.5px] uppercase tracking-wide text-[#8a7f6b]">Reference</div>
                <div className={`break-words leading-snug ${r.ref === "Direct" ? "" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>
              </div>
              <div>
                <div className="text-[10.5px] uppercase tracking-wide text-[#8a7f6b]">Meal plan · Pax</div>
                <div className="leading-snug">
                  {r.plan || "—"} · {paxText(r.adults, r.children)}
                </div>
              </div>
              <div>
                <div className="text-[10.5px] uppercase tracking-wide text-[#8a7f6b]">Arrival</div>
                <div className="leading-snug">{r.arr || "—"}</div>
              </div>
              <div>
                <div className="text-[10.5px] uppercase tracking-wide text-[#8a7f6b]">Departure</div>
                <div className="leading-snug">{r.dep || "—"}</div>
              </div>
              <div>
                <div className="text-[10.5px] uppercase tracking-wide text-[#8a7f6b]">Regd. no.</div>
                <div className="leading-snug">{r.regd || "—"}</div>
              </div>
              <div>
                <div className="text-[10.5px] uppercase tracking-wide text-[#8a7f6b]">Net tariff / night</div>
                <div className="leading-snug tabular-nums">{money(r.net)}</div>
              </div>
            </div>

            {c ? (
              <div className="mt-3">
                <ChargeLine label="Room charges" amount={c.room} color="#2f5fd0" always />
                <ChargeLine label="F & B" amount={c.fb} color="#e08a1a" />
                <ChargeLine label="Laundry" amount={c.laundry} color="#12a39a" />
                <ChargeLine label="Telephone" amount={c.phone} color="#8a55c9" />
                <ChargeLine label="Misc." amount={c.misc} color="#c0528a" />
                <ChargeLine label="Paid out" amount={c.paidOut} color="#7a6f5c" />
                <ChargeLine label="Taxes" amount={c.taxes} color="#5b6b7d" />
                <div className="mt-1 border-t border-black/10 pt-1">
                  <ChargeLine label="Total" amount={c.total} color="#241d12" always strong />
                  <ChargeLine label="Transfer from other bills" amount={c.transfer} color="#4a4fc4" />
                  <ChargeLine label="Advance received" amount={-r.adv} color="#2f8a44" />
                </div>
                <div className={`mt-2 flex items-baseline justify-between gap-3 rounded-xl px-3.5 py-2.5 ${c.balance > 0.005 ? "bg-[#fdeceb] text-[#a11d22]" : "bg-[#e8f5ea] text-[#1f6d33]"}`}>
                  <span className="text-[12.5px] font-semibold uppercase tracking-wide">Balance payable</span>
                  <span className="text-[19px] font-semibold tabular-nums">{money(c.balance)}</span>
                </div>
                <p className="mt-2.5 text-[11.5px] leading-relaxed text-[#8a7f6b]">
                  {c.today
                    ? "Arrived today: nothing is posted yet, so today's room rent and its GST are shown as they will be posted at the Night Audit."
                    : `${c.upto ? `Charges posted up to ${c.upto}${c.nights ? ` (${c.nights} ${c.nights === 1 ? "night" : "nights"})` : ""}.` : "No night has been posted for this room yet."} Today's room rent is added at the Night Audit.`}
                </p>
              </div>
            ) : (
              <p className="mt-3 text-[12.5px] text-[#7a6f5c]">The bill summary is not sent by this hotel computer yet.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Room status: all rooms as coloured tiles, by category. Tap a room for the guest and the bill summary. */
function RoomSheet({ occ, asof, hotel, onClose }: { occ: Occ; asof: string; hotel: string; onClose: () => void }) {
  const { cats, count } = roomTiles(occ);
  const [sel, setSel] = useState<Tile | null>(null);
  const due = occ.rooms.reduce((a, r) => a + (billOf(r)?.balance ?? 0), 0);
  const anySum = occ.rooms.some((r) => r.sum);
  // a room in house opens its folio (as in the Occupancy list); the phone's own Back button closes the folio first
  const [fol, setFol] = useState<OccRow | null>(null);
  const folRef = useRef<OccRow | null>(null);
  folRef.current = fol;
  const openTile = (t: Tile) => {
    if (t.row) {
      history.pushState({ folio: 1 }, "");
      setSel(null);
      setFol(t.row);
    } else setSel(t);
  };
  // the phone's own Back button closes the screen instead of leaving the app
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    history.pushState({ rs: 1 }, "");
    const onPop = () => {
      if (folRef.current) setFol(null);
      else close.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-[#e4e7ed] text-[#241d12]">
      <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/10 active:bg-black/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Room status</div>
            <div className="truncate text-[11px] text-[#2b1d0e]/70">
              {hotel ? `${hotel} · ` : ""}as of {niceAsOf(asof) || "the last sync"}
            </div>
          </div>
        </div>
        <div className="mx-auto mt-3 max-w-xl rounded-2xl bg-white shadow-sm px-3 pb-2.5 pt-3 ring-1 ring-black/5">
          <StatusStrip count={count} />
          {anySum && (
            <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-black/10 pt-2.5">
              <div className="min-w-0 text-[11.5px] text-[#6e6350]">
                <span className="font-medium text-[#241d12]">Balance payable</span> · all rooms in house
              </div>
              <div className="shrink-0 text-[16px] font-semibold tabular-nums text-[#5f1c24]">₹{money(due, 0)}</div>
            </div>
          )}
        </div>
      </div>

      <div className={`flex-1 overflow-y-auto px-4 ${sel ? "pb-[62vh]" : "pb-[calc(env(safe-area-inset-bottom)+24px)]"}`}>
        <div className="mx-auto max-w-3xl">
          {cats.map((c) => (
            <section key={c.name || "-"}>
              <div className="mb-2 mt-5 flex items-baseline justify-between gap-3 px-1">
                <h3 className="truncate text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5c5242]">{c.name || "Other rooms"}</h3>
                <span className="shrink-0 text-[11.5px] tabular-nums text-[#8a7f6b]">
                  {c.tiles.length} {c.tiles.length === 1 ? "room" : "rooms"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {c.tiles.map((t) => (
                  <RoomCard key={t.room} tile={t} selected={sel?.room === t.room} onOpen={() => openTile(t)} />
                ))}
              </div>
            </section>
          ))}
          <p className="mt-5 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
            Bill = charges posted to the room so far; today&apos;s room rent is added at the Night Audit. A room that arrived today shows today&apos;s rent and GST. Tap a room
            in house for its folio.
            <br />
            Same rooms and colours as Room Status (F2) in CHECKIN, as of the time shown above.
          </p>
        </div>
      </div>

      {sel && <RoomDetail tile={sel} onClose={() => setSel(null)} />}
      {fol && <FolioSheet r={fol} lines={occ.folio?.[fol.room.trim()]} asof={asof} />}
    </div>
  );
}

/* ---- Room sales: Reports > Accounts > Front Office > Daily Sales, one card per room. ---- */

/** The two kinds of room on the day: its mark, the head of its card and the box of its sale. */
const SALE_KIND = {
  occ: { light: "#2443c2", head: "bg-[#2443c2] text-white", box: "bg-[#e6ebff] text-[#1a37b0]" },
  out: { light: "#c85a11", head: "bg-[#c85a11] text-white", box: "bg-[#fdeede] text-[#9c4508]" },
};

/** One room of the Daily Sales report: the guest and what was charged to the room on that day. */
function SaleCard({ r }: { r: SaleRow }) {
  const k = r.out ? "out" : "occ";
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/10">
      <div className={`flex items-baseline justify-between gap-2 px-3 py-2 ${SALE_KIND[k].head}`}>
        <span className="text-[21px] font-semibold leading-none tabular-nums">{r.room || "—"}</span>
        <span className="truncate text-[10.5px] font-semibold uppercase tracking-wide opacity-90">{r.out ? "Check out" : "Occupied"}</span>
      </div>
      <div className="flex flex-1 flex-col px-3 pb-2.5 pt-2">
        <div className="line-clamp-2 break-words text-[13px] font-semibold leading-snug text-[#241d12]">{r.name || "—"}</div>
        {r.ref && <div className={`mt-0.5 truncate text-[11.5px] ${r.ref === "Direct" ? "text-[#7a6f5c]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>}
        <div className="mt-0.5 truncate text-[11.5px] text-[#7a6f5c]">
          {r.plan ? `${r.plan} · ` : ""}Pax {r.pax || "—"}
        </div>
        {r.out && r.inv && <div className="mt-0.5 truncate text-[11.5px] text-[#7a6f5c]">Inv. {r.inv}</div>}
        <div className="mt-1.5 space-y-0.5 border-t border-black/10 pt-1.5">
          <CardLine label="Room" amount={r.roomAmt} color="#2f5fd0" always={!r.out} />
          <CardLine label="Plan" amount={r.planAmt} color="#7a5cc0" />
          <CardLine label="F & B" amount={r.fb} color="#c97712" />
          <CardLine label="Laundry" amount={r.laundry} color="#0e8f87" />
          <CardLine label="Tel." amount={r.phone} color="#8a55c9" />
          <CardLine label="Misc." amount={r.misc} color="#c0528a" />
          <CardLine label="Paid out" amount={r.paidOut} color="#7a6f5c" />
          <CardLine label="Taxes" amount={r.taxes} color="#5b6b7d" />
          <CardLine label="Round off" amount={r.round} color="#7a6f5c" />
        </div>
        <div className="mt-auto pt-1.5">
          <div className={`flex flex-wrap items-baseline justify-between gap-x-2 rounded-lg px-2 py-1.5 ${SALE_KIND[k].box}`}>
            <span className="text-[10.5px] font-semibold uppercase tracking-wide">Sale</span>
            <span className="ml-auto text-[13.5px] font-semibold tabular-nums">{money(r.total)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Room sales of one day: occupied rooms and check-out rooms, each in its own colour, with the sale of every room. */
function SaleSheet({ rows, date, running, hotel, onClose }: { rows: SaleRow[] | undefined; date: string; running: boolean; hotel: string; onClose: () => void }) {
  const occ = (rows ?? []).filter((r) => !r.out);
  const out = (rows ?? []).filter((r) => r.out);
  const sum = (a: SaleRow[]) => a.reduce((t, r) => t + r.total, 0);
  // the phone's own Back button closes the screen instead of leaving the app
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    history.pushState({ sale: 1 }, "");
    const onPop = () => close.current();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const groups = [
    { key: "occ" as const, title: "Occupied rooms", list: occ },
    { key: "out" as const, title: "Check-out rooms", list: out },
  ];
  const all = sum(occ) + sum(out);
  // the three figures stay whole on a narrow phone: longer amounts are set smaller
  const longest = money(all, 0).length + 1;
  const figure = { fontSize: longest >= 12 ? "clamp(11.5px,3.7vw,14px)" : longest >= 10 ? "clamp(13px,4.1vw,15.5px)" : "clamp(14px,4.5vw,17px)" };
  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-[#e4e7ed] text-[#241d12]">
      <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/10 active:bg-black/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Room sales</div>
            <div className="truncate text-[11px] text-[#2b1d0e]/70">
              {hotel ? `${hotel} · ` : ""}
              {niceDate(date)}
            </div>
          </div>
        </div>
        {rows && (
          <div className="mx-auto mt-3 grid max-w-xl grid-cols-3 rounded-2xl bg-white shadow-sm py-3 text-center ring-1 ring-black/5">
            {groups.map((g, i) => (
              <div key={g.key} className={`min-w-0 px-1 ${i ? "border-l border-black/10" : ""}`}>
                <div className="whitespace-nowrap font-semibold leading-none tabular-nums" style={figure}>
                  ₹{money(sum(g.list), 0)}
                </div>
                <div className="mt-1.5 flex items-center justify-center gap-1 text-[10px] font-medium text-[#6e6350]">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: SALE_KIND[g.key].light }} aria-hidden />
                  <span className="truncate">
                    {g.key === "occ" ? "Occupied" : "Check out"} · {g.list.length}
                  </span>
                </div>
              </div>
            ))}
            <div className="min-w-0 border-l border-black/10 px-1">
              <div className="whitespace-nowrap font-semibold leading-none tabular-nums text-[#5f1c24]" style={figure}>
                ₹{money(all, 0)}
              </div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">Total · with taxes</div>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+24px)]">
        <div className="mx-auto max-w-3xl">
          {!rows && (
            <p className="mt-10 text-center text-[13px] leading-relaxed text-[#7a6f5c]">
              Room-wise sale is not kept for this date.
              <br />
              The hotel computer sends it for the running day and the ten days before it.
            </p>
          )}
          {rows && rows.length === 0 && (
            <p className="mt-10 text-center text-[13px] leading-relaxed text-[#7a6f5c]">
              {running ? "Nothing posted yet for today. Occupied rooms are added when the Night Audit is done." : "No room sale on this day."}
            </p>
          )}
          {rows &&
            groups.map(
              (g) =>
                g.list.length > 0 && (
                  <section key={g.key}>
                    <div className="mb-2 mt-5 flex items-baseline justify-between gap-3 px-1">
                      <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5c5242]">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: SALE_KIND[g.key].light }} aria-hidden />
                        {g.title}
                      </h3>
                      <span className="shrink-0 text-[11.5px] tabular-nums text-[#8a7f6b]">
                        {g.list.length} {g.list.length === 1 ? "room" : "rooms"} · ₹{money(sum(g.list))}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {g.list.map((r, i) => (
                        <SaleCard key={`${r.room}-${r.regd}-${r.inv}-${i}`} r={r} />
                      ))}
                    </div>
                  </section>
                ),
            )}
          {rows && rows.length > 0 && (
            <p className="mt-5 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
              {running && (
                <>
                  This day is still running: occupied rooms are added when the Night Audit is done.
                  <br />
                </>
              )}
              Occupied rooms = charges posted at the Night Audit. Check-out rooms = what was charged on the day of check-out.
              <br />
              Same figures as Reports › Accounts › Front Office › Daily Sales in CHECKIN (cover charges added to the room, allowances taken off).
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const OCC_BOX: Record<"O" | "D", string> = { O: "bg-[#e6ebff] text-[#1a37b0]", D: "bg-[#dcf4f7] text-[#0b7783]" };

/** One room of the Occupancy list, as a card in the look of the Room status cards: the guest, the stay and the tariff. */
function OccCard({ r, onOpen }: { r: OccRow; onOpen: () => void }) {
  const st = r.st === "D" ? "D" : "O";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Folio of room ${r.room.trim()}`}
      className="flex flex-col overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 ring-black/10 active:opacity-90"
    >
      <div className={`flex items-baseline justify-between gap-2 px-3 py-2 ${ST_HEAD[st]}`}>
        <span className="text-[21px] font-semibold leading-none tabular-nums">{r.room.trim() || "—"}</span>
        <span className="truncate text-[10.5px] font-semibold uppercase tracking-wide opacity-90">{ST_NAME[st]}</span>
      </div>
      <div className="flex flex-1 flex-col px-3 pb-2.5 pt-2">
        <div className="line-clamp-2 break-words text-[13px] font-semibold leading-snug text-[#241d12]">{r.name || "—"}</div>
        <div className={`mt-0.5 truncate text-[11.5px] ${r.ref === "Direct" ? "text-[#7a6f5c]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>
        <div className="mt-0.5 truncate text-[11.5px] text-[#7a6f5c]">
          {r.plan ? `${r.plan} · ` : ""}Pax {paxText(r.adults, r.children)}
        </div>
        <div className="mt-0.5 truncate text-[11.5px] tabular-nums text-[#7a6f5c]">Regd. {r.regd || "—"}</div>
        {r.arr && <div className="mt-0.5 truncate text-[11.5px] tabular-nums text-[#7a6f5c]">Arr. {noYear(r.arr)}</div>}
        {r.dep && (
          <div className={`mt-0.5 truncate text-[11.5px] tabular-nums ${st === "D" ? "font-semibold text-[#0b7783]" : "text-[#7a6f5c]"}`}>
            Dep. {noYear(r.dep)}
            {st === "D" ? " · today" : ""}
          </div>
        )}
        {(r.gst !== null || r.adv !== 0) && (
          <div className="mt-1.5 space-y-0.5 border-t border-black/10 pt-1.5">
            {r.gst !== null && <CardLine label={r.gstEst ? "GST (est.)" : "GST"} amount={r.gst} color="#5b6b7d" always />}
            <CardLine label="Advance" amount={r.adv} color="#2f8a44" />
          </div>
        )}
        <div className="mt-auto pt-1.5">
          <div className={`flex flex-wrap items-baseline justify-between gap-x-2 rounded-lg px-2 py-1.5 ${OCC_BOX[st]}`}>
            <span className="text-[10.5px] font-semibold uppercase tracking-wide">Tariff</span>
            <span className="ml-auto text-[13.5px] font-semibold tabular-nums">{money(r.net)}</span>
          </div>
          <div className="mt-1 text-[10.5px] leading-snug text-[#8a7f6b]">{r.disc > 0 ? (r.less ? `after ${r.disc}% disc.` : `less ${r.disc}% disc.`) : "per night"}</div>
        </div>
      </div>
    </button>
  );
}

/** The Occupancy List: room, regd. no., guest, pax, reference (Direct or the company) and net tariff. */
function OccSheet({ occ, asof, hotel, onClose }: { occ: Occ; asof: string; hotel: string; onClose: () => void }) {
  const total = occ.rooms.reduce((a, r) => a + r.net, 0);
  const anyGst = occ.rooms.some((r) => r.gst !== null);
  const gstTotal = occ.rooms.reduce((a, r) => a + (r.gst ?? 0), 0);
  const advTotal = occ.rooms.reduce((a, r) => a + r.adv, 0);
  // a room that is tapped opens its folio; the phone's own Back button closes the folio first, then the list
  const [sel, setSel] = useState<OccRow | null>(null);
  const selRef = useRef<OccRow | null>(null);
  selRef.current = sel;
  const openFolio = (r: OccRow) => {
    history.pushState({ folio: 1 }, "");
    setSel(r);
  };
  // the phone's own Back button closes the list instead of leaving the app
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    history.pushState({ occ: 1 }, "");
    const onPop = () => {
      if (selRef.current) setSel(null);
      else close.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-[#e4e7ed] text-[#241d12]">
      <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/10 active:bg-black/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Occupancy list</div>
            <div className="truncate text-[11px] text-[#2b1d0e]/70">
              {hotel ? `${hotel} · ` : ""}as of {niceAsOf(asof) || "the last sync"}
            </div>
          </div>
        </div>
        <div className="mx-auto mt-3 max-w-xl overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
          <div className="grid grid-cols-[1fr_1fr_1.5fr] py-3 text-center">
            <div className="min-w-0 px-1">
              <div className="text-[21px] font-semibold leading-none tabular-nums">{occ.rooms.length}</div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">{occ.rooms.length === 1 ? "Room in house" : "Rooms in house"}</div>
            </div>
            <div className="min-w-0 border-l border-black/10 px-1">
              <div className="text-[21px] font-semibold leading-none tabular-nums">{occ.adults + occ.children}</div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">{occ.children ? `Pax · ${occ.children} ch` : "Pax"}</div>
            </div>
            <div className="min-w-0 border-l border-black/10 px-1">
              <div className="text-[21px] font-semibold leading-none tabular-nums text-[#5f1c24]">₹{money(total, 0)}</div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">Net tariff / night</div>
            </div>
          </div>
          {(anyGst || advTotal !== 0) && (
            <div className="grid grid-cols-2 border-t border-black/10 text-[11.5px]">
              <div className="flex items-baseline justify-between gap-2 px-3 py-2">
                <span className="text-[#6e6350]">GST / night</span>
                <span className="font-semibold tabular-nums text-[#241d12]">{anyGst ? `₹${money(gstTotal, 0)}` : "—"}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-l border-black/10 px-3 py-2">
                <span className="text-[#6e6350]">Advance</span>
                <span className="font-semibold tabular-nums text-[#1f6d33]">₹{money(advTotal, 0)}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+24px)]">
        <div className="mx-auto max-w-3xl">
          {!occ.rooms.length && <p className="mt-10 text-center text-sm text-[#7a6f5c]">No rooms occupied.</p>}
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {occ.rooms.map((r) => (
              <OccCard key={`${r.room}-${r.regd}`} r={r} onOpen={() => openFolio(r)} />
            ))}
          </div>
          {occ.rooms.length > 0 && (
            <p className="mt-5 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
              {occ.rooms.every((r) => r.less)
                ? "Net tariff = tariff less discount + extra bed + plan charges, per night, before taxes."
                : "Net tariff = tariff + extra bed + plan charges, per night, before taxes."}
              {anyGst && (
                <>
                  <br />
                  GST = for one night, as posted at the last night audit; &quot;est.&quot; = worked out from the GST slab for a room that arrived today.
                </>
              )}
              {advTotal !== 0 && (
                <>
                  <br />
                  Advance = room advance received and not yet adjusted in a bill.
                </>
              )}
              <br />
              Same rooms as the Occupancy List in CHECKIN, as of the time shown above. Tap a room for its folio.
            </p>
          )}
        </div>
      </div>
      {sel && <FolioSheet r={sel} lines={occ.folio?.[sel.room.trim()]} asof={asof} />}
    </div>
  );
}

/* ---- Reservations: the bookings still to arrive (Front Office > Reservation in CHECKIN), nearest arrival first. ---- */

/** "20270102" + 3 -> "20270105" */
function plusDays(d: string, n: number) {
  const t = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)) + n));
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, "0")}${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** Rooms of a booking that have not checked in yet. */
const resvDue = (r: ResRow) => (r.matured ? 0 : Math.max(r.rooms - r.inRooms, 0));

type ResKind = "ok" | "wait" | "in";
const resvKind = (r: ResRow): ResKind => (r.matured ? "in" : r.waiting ? "wait" : "ok");
const RES_KIND: Record<ResKind, { name: string; head: string; box: string }> = {
  ok: { name: "Confirmed", head: "bg-[#2443c2] text-white", box: "bg-[#e6ebff] text-[#1a37b0]" },
  wait: { name: "Waiting", head: "bg-[#c85a11] text-white", box: "bg-[#fdeede] text-[#9c4508]" },
  in: { name: "Checked in", head: "bg-[#178a36] text-white", box: "bg-[#e9f6ec] text-[#176a2d]" },
};

/** Rooms to arrive today, in the next seven days, and the bookings in all: opens the reservation list. */
function ResvButton({ list, wdate, onOpen }: { list: ResRow[]; wdate: string; onOpen: () => void }) {
  const ok = /^\d{8}$/.test(wdate);
  const week = ok ? plusDays(wdate, 7) : "";
  const today = list.filter((r) => r.arr === wdate).reduce((a, r) => a + resvDue(r), 0);
  const next = list.filter((r) => ok && r.arr > wdate && r.arr <= week).reduce((a, r) => a + resvDue(r), 0);
  const cells: { value: string; label: string }[] = [
    { value: String(today), label: "Rooms today" },
    { value: String(next), label: "Rooms · next 7 days" },
    { value: String(list.filter((r) => !r.matured).length), label: "Bookings to arrive" },
  ];
  return (
    <button onClick={onOpen} className="block w-full rounded-2xl bg-white px-4 py-3.5 text-left shadow-sm ring-1 ring-black/5 active:bg-[#fbf7ef]">
      <div className="mb-3 flex items-center gap-2">
        <div className={CARD_TITLE}>Reservation list</div>
        <span className="text-[11.5px] text-[#8a7f6b]">Arrivals</span>
        <svg width="16" height="16" viewBox="0 0 12 12" className="shrink-0 text-[#8a7f6b]" aria-hidden>
          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <div className="grid grid-cols-3 text-center">
        {cells.map((c, i) => (
          <div key={c.label} className={`min-w-0 px-1 ${i ? "border-l border-black/10" : ""}`}>
            <div className="whitespace-nowrap text-[21px] font-semibold leading-none tabular-nums text-[#241d12]">{c.value}</div>
            <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">{c.label}</div>
          </div>
        ))}
      </div>
    </button>
  );
}

/** One booking as a card, in the look of the room cards: who, which rooms, how long, and the money. */
function ResvCard({ r }: { r: ResRow }) {
  const k = RES_KIND[resvKind(r)];
  const dep = r.nights > 0 ? plusDays(r.arr, r.nights) : "";
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/10">
      <div className={`flex items-baseline justify-between gap-2 px-3 py-2 ${k.head}`}>
        <span className="shrink-0 whitespace-nowrap text-[19px] font-semibold leading-none tabular-nums">
          {r.rooms} <span className="text-[11px] font-medium opacity-90 max-[345px]:hidden">{r.rooms === 1 ? "room" : "rooms"}</span>
        </span>
        <span className="truncate text-[10.5px] font-semibold uppercase tracking-wide opacity-90">{k.name}</span>
      </div>
      <div className="flex flex-1 flex-col px-3 pb-2.5 pt-2">
        <div className="line-clamp-2 break-words text-[13px] font-semibold leading-snug text-[#241d12]">{r.name || "—"}</div>
        <div className={`mt-0.5 truncate text-[11.5px] ${r.ref === "Direct" ? "text-[#7a6f5c]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>
        <div className="mt-0.5 line-clamp-2 break-words text-[11.5px] text-[#4f463a]">{r.detail}</div>
        <div className="mt-0.5 truncate text-[11.5px] text-[#7a6f5c]">
          {[r.plan, r.pax > 0 ? `Pax ${r.pax}` : "", r.time ? `Arr. ${r.time}` : ""].filter(Boolean).join(" · ") || "—"}
        </div>
        <div className="mt-0.5 truncate text-[11.5px] tabular-nums text-[#7a6f5c]">
          {r.nights > 0 ? `${r.nights} ${r.nights === 1 ? "night" : "nights"} · Dep. ${shortDate(dep)}` : "Day use"}
        </div>
        <div className="mt-0.5 truncate text-[11.5px] tabular-nums text-[#7a6f5c]">
          Res. {r.id || "—"}
          {r.voucher ? ` · Vch. ${r.voucher}` : ""}
        </div>
        {r.inRooms > 0 && !r.matured && (
          <div className="mt-0.5 truncate text-[11.5px] font-medium text-[#176a2d]">
            {r.inRooms} of {r.rooms} checked in
          </div>
        )}
        {r.remark && <div className="mt-1 line-clamp-2 break-words text-[11px] italic leading-snug text-[#8a7f6b]">{r.remark}</div>}
        {(r.adv !== 0 || r.btc !== 0) && (
          <div className="mt-1.5 space-y-0.5 border-t border-black/10 pt-1.5">
            <CardLine label="Advance" amount={r.adv} color="#2f8a44" />
            <CardLine label="B.T.C." amount={r.btc} color="#8a5a0a" />
          </div>
        )}
        <div className="mt-auto pt-1.5">
          <div className={`flex flex-wrap items-baseline justify-between gap-x-2 rounded-lg px-2 py-1.5 ${k.box}`}>
            <span className="text-[10.5px] font-semibold uppercase tracking-wide">Tariff</span>
            <span className="ml-auto text-[13.5px] font-semibold tabular-nums">{r.tariff ? money(r.tariff) : "—"}</span>
          </div>
          <div className="mt-1 text-[10.5px] leading-snug text-[#8a7f6b]">{r.disc > 0 ? `per night · less ${r.disc}% disc.` : "per night"}</div>
        </div>
      </div>
    </div>
  );
}

/** The reservation list: every booking still to arrive, grouped by the day of arrival. */
function ResvSheet({ list, all, wdate, asof, hotel, onClose }: { list: ResRow[]; all: number; wdate: string; asof: string; hotel: string; onClose: () => void }) {
  const rooms = list.reduce((a, r) => a + resvDue(r), 0);
  const adv = list.reduce((a, r) => a + r.adv, 0);
  const days = useMemo(() => {
    const m = new Map<string, ResRow[]>();
    for (const r of list) m.set(r.arr, [...(m.get(r.arr) ?? []), r]);
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }, [list]);
  const dayName = (d: string) => (d === wdate ? "Today · " : /^\d{8}$/.test(wdate) && d === plusDays(wdate, 1) ? "Tomorrow · " : "") + niceDate(d);
  // the phone's own Back button closes the list instead of leaving the app
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    history.pushState({ resv: 1 }, "");
    const onPop = () => close.current();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-[#e4e7ed] text-[#241d12]">
      <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/10 active:bg-black/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Reservation list</div>
            <div className="truncate text-[11px] text-[#2b1d0e]/70">
              {hotel ? `${hotel} · ` : ""}as of {niceAsOf(asof) || "the last sync"}
            </div>
          </div>
        </div>
        <div className="mx-auto mt-3 grid max-w-xl grid-cols-[1fr_1fr_1.5fr] rounded-2xl bg-white py-3 text-center shadow-sm ring-1 ring-black/5">
          <div className="min-w-0 px-1">
            <div className="text-[21px] font-semibold leading-none tabular-nums">{list.length}</div>
            <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">{list.length === 1 ? "Booking" : "Bookings"}</div>
          </div>
          <div className="min-w-0 border-l border-black/10 px-1">
            <div className="text-[21px] font-semibold leading-none tabular-nums">{rooms}</div>
            <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">Rooms to arrive</div>
          </div>
          <div className="min-w-0 border-l border-black/10 px-1">
            <div className="text-[21px] font-semibold leading-none tabular-nums text-[#1f6d33]">₹{money(adv, 0)}</div>
            <div className="mt-1.5 truncate text-[10px] font-medium text-[#6e6350]">Advance received</div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+24px)]">
        <div className="mx-auto max-w-3xl">
          {!list.length && <p className="mt-10 text-center text-sm text-[#7a6f5c]">No reservation is waiting to arrive.</p>}
          {days.map(([d, rows]) => (
            <div key={d}>
              <div className="mb-2 mt-4 flex items-baseline justify-between gap-3 px-1">
                <span className={`truncate text-[12.5px] font-semibold ${d === wdate ? "text-[#5f1c24]" : "text-[#3d3427]"}`}>{dayName(d)}</span>
                <span className="shrink-0 text-[11.5px] tabular-nums text-[#8a7f6b]">
                  {rows.length} {rows.length === 1 ? "booking" : "bookings"} · {rows.reduce((a, r) => a + r.rooms, 0)} {rows.reduce((a, r) => a + r.rooms, 0) === 1 ? "room" : "rooms"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {rows.map((r) => (
                  <ResvCard key={`${r.arr}-${r.id}`} r={r} />
                ))}
              </div>
            </div>
          ))}
          {list.length > 0 && (
            <p className="mt-5 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
              {all > list.length && (
                <>
                  The nearest {list.length} of {all} bookings are shown.
                  <br />
                </>
              )}
              Bookings in CHECKIN that arrive today or later; cancelled ones are left out. &quot;Waiting&quot; = on the waiting list.
              <br />
              Tariff = rooms × tariff for one night, before discount and taxes. Advance = received against the booking and not yet adjusted.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---- New booking: a reservation made from this phone. The hotel computer makes it in CHECKIN and answers. ---- */

const dayDiff = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);

/** Free rooms of a category on every night of the stay (the lowest night counts); null = not known for these dates. */
function freeFor(c: BookCat, arr: string, nights: number): number | null {
  if (!/^\d{8}$/.test(c.from) || !/^\d{8}$/.test(arr) || !c.free.length) return null;
  const s = dayDiff(c.from, arr);
  if (s < 0 || s + nights > c.free.length) return null;
  let m = Infinity;
  for (let i = s; i < s + nights; i++) m = Math.min(m, c.free[i]);
  return Math.max(m, 0);
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
const reqLine = (r: BookReq) =>
  `${r.rooms} ${r.rooms === 1 ? "room" : "rooms"} · arr. ${/^\d{8}$/.test(r.arr) ? shortDate(r.arr) : "—"} · ${r.nights} ${r.nights === 1 ? "night" : "nights"}`;

/** What became of a request: the hotel's answer if it has come, else waiting or (after 12 hours) lapsed. */
function reqState(r: BookReq, results: BookRes[]): { kind: "ok" | "no" | "wait" | "lapsed"; title: string; text: string } {
  const a = results.find((x) => x.id === r.id && x.st !== "RUN");
  if (a?.st === "OK") return { kind: "ok", title: `Booking made · Res. ${a.rid || "—"}`, text: a.msg };
  if (a) return { kind: "no", title: a.st === "NO" ? "Booking not made" : "Booking not made · problem on the hotel computer", text: a.msg };
  if (Date.now() - r.at > BOOK_TTL_MS + 10 * 60_000)
    return { kind: "lapsed", title: "Booking not made", text: "The hotel computer did not collect this request in 12 hours (it was off or without internet), so it was dropped." };
  return { kind: "wait", title: "Waiting for the hotel computer", text: `Sent ${hhmm(r.at)}. The booking is made when the hotel computer is on and connected.` };
}

const REQ_TONE = {
  ok: "bg-[#e9f6ec] text-[#176a2d] ring-[#bfe3c8]",
  no: "bg-[#fdecec] text-[#9b1c1c] ring-[#f3c6c6]",
  lapsed: "bg-[#fdecec] text-[#9b1c1c] ring-[#f3c6c6]",
  wait: "bg-[#fff6e3] text-[#7a5410] ring-[#f0dcae]",
};

/** On the home screen: the booking requests sent from this phone that have not been cleared yet. */
function BookRequests({ reqs, results, onDismiss, onWithdraw }: { reqs: BookReq[]; results: BookRes[]; onDismiss: (id: string) => void; onWithdraw: (id: string) => Promise<"gone" | "taken" | "offline"> }) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<Record<string, string>>({});
  return (
    <div className="mt-2.5 space-y-2">
      {[...reqs]
        .sort((a, b) => b.at - a.at)
        .map((r) => {
          const st = reqState(r, results);
          return (
            <div key={r.id} className={`rounded-2xl px-3.5 py-2.5 text-[12.5px] leading-snug ring-1 ${REQ_TONE[st.kind]}`}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold">{st.title}</div>
                  <div className="mt-0.5 tabular-nums opacity-90">{reqLine(r)}</div>
                  {st.text && <div className="mt-0.5 break-words opacity-90">{st.text}</div>}
                  {note[r.id] && <div className="mt-1 font-medium">{note[r.id]}</div>}
                </div>
                {st.kind === "wait" ? (
                  <button
                    disabled={busy === r.id}
                    onClick={async () => {
                      setBusy(r.id);
                      const x = await onWithdraw(r.id);
                      setBusy("");
                      if (x !== "gone")
                        setNote((n) => ({ ...n, [r.id]: x === "taken" ? "The hotel computer has already taken it. Its answer will come here." : "Could not reach the server. Try again." }));
                    }}
                    className="shrink-0 rounded-lg bg-white/70 px-2.5 py-1.5 text-[12px] font-semibold ring-1 ring-black/10 active:bg-white disabled:opacity-60"
                  >
                    {busy === r.id ? "…" : "Withdraw"}
                  </button>
                ) : (
                  <button onClick={() => onDismiss(r.id)} className="shrink-0 rounded-lg bg-white/70 px-3 py-1.5 text-[12px] font-semibold ring-1 ring-black/10 active:bg-white">
                    OK
                  </button>
                )}
              </div>
            </div>
          );
        })}
    </div>
  );
}

const FIELD = "w-full rounded-xl bg-white px-3 py-2.5 text-[15px] text-[#241d12] outline-none ring-1 ring-black/10 placeholder:text-[#a59b89] focus:ring-2 focus:ring-[#ef9f27]";
const LABEL = "mb-1 block text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6e6350]";

function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string }) {
  const btn = "grid h-10 w-10 place-items-center rounded-xl bg-white text-[20px] font-semibold leading-none text-[#5f1c24] ring-1 ring-black/10 active:bg-[#fbf7ef] disabled:opacity-30";
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" aria-label={`Fewer ${label}`} disabled={value <= min} onClick={() => onChange(value - 1)} className={btn}>
        −
      </button>
      <span className="w-8 text-center text-[17px] font-semibold tabular-nums">{value}</span>
      <button type="button" aria-label={`More ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)} className={btn}>
        +
      </button>
    </div>
  );
}

function Choice<T extends string | number | boolean>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          onClick={() => onChange(o.id)}
          className={`min-w-[3.25rem] flex-1 rounded-xl px-3 py-2 text-[13.5px] font-semibold ring-1 transition ${value === o.id ? "bg-[#5f1c24] text-white ring-[#5f1c24]" : "bg-white text-[#4f463a] ring-black/10 active:bg-[#fbf7ef]"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The New booking form, and after sending: waiting for the hotel computer, then its answer. */
function BookSheet({
  hotel,
  hotelName,
  cats,
  plans,
  planDef,
  wdate,
  stale,
  lastSeen,
  results,
  onSent,
  onSeen,
  onRefresh,
  onClose,
}: {
  hotel: Hotel;
  hotelName: string;
  cats: BookCat[];
  plans: string[];
  planDef: number;
  wdate: string;
  stale: boolean;
  lastSeen: string;
  results: BookRes[];
  onSent: (r: BookReq) => void;
  onSeen: (id: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const okDate = /^\d{8}$/.test(wdate);
  const [arr, setArr] = useState(okDate ? wdate : "");
  const [nights, setNights] = useState(1);
  const [name, setName] = useState("");
  const [mob, setMob] = useState("");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [trf, setTrf] = useState<Record<string, string>>({});
  const [pax, setPax] = useState(2);
  const [plan, setPlan] = useState(planDef >= 1 && planDef <= 8 ? planDef : 1);
  const [wait, setWait] = useState(false);
  const [rmk, setRmk] = useState("");
  const [err, setErr] = useState("");
  const [phase, setPhase] = useState<"form" | "sending" | "wait">("form");
  const [sent, setSent] = useState<BookReq | null>(null);
  const [secs, setSecs] = useState(0);

  // the phone's own Back button closes the form instead of leaving the app
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    history.pushState({ book: 1 }, "");
    const onPop = () => close.current();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // after sending: look for the hotel's answer every few seconds, for three minutes
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const tick = useRef(0);
  const answer = sent ? results.find((x) => x.id === sent.id && x.st !== "RUN") : undefined;
  useEffect(() => {
    if (phase !== "wait" || answer) return;
    const t = setInterval(() => {
      tick.current += 1;
      setSecs(tick.current);
      if (tick.current <= 180 && tick.current % 8 === 0) refresh.current();
    }, 1000);
    return () => clearInterval(t);
  }, [phase, answer]);

  const planOpts = [1, 2, 3, 4].filter((i) => plans[i - 1]).map((i) => ({ id: i, label: plans[i - 1] }));
  if (planDef > 4 && planDef <= 8 && plans[planDef - 5]) planOpts.push({ id: planDef, label: `${plans[planDef - 5]} AI` });
  const total = cats.reduce((a, c) => a + (qty[c.code] ?? 0), 0);
  const perNight = cats.reduce((a, c) => a + (qty[c.code] ?? 0) * (Number(trf[c.code]) || 0), 0);
  const short = !wait && cats.some((c) => {
    const f = freeFor(c, arr, nights);
    return f !== null && (qty[c.code] ?? 0) > f;
  });
  const dep = /^\d{8}$/.test(arr) ? plusDays(arr, nights) : "";
  const toInput = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "");

  const send = async () => {
    const nm = name.replace(/\s+/g, " ").trim();
    const mb = mob.replace(/\D/g, "");
    if (!/^\d{8}$/.test(arr) || (okDate && arr < wdate)) return setErr("Choose the arrival date (today or later).");
    if (!/[A-Za-z]{2}/.test(nm)) return setErr("Type the guest's name in English letters.");
    if (mb && !/^[6-9]\d{9}$/.test(mb)) return setErr("The mobile number must have 10 digits (or leave it empty).");
    if (total < 1) return setErr("Choose at least one room.");
    if (cats.some((c) => (qty[c.code] ?? 0) > 0 && !((Number(trf[c.code]) || 0) >= 0 && (Number(trf[c.code]) || 0) < 100000))) return setErr("The tariff is not valid.");
    if (short) return setErr("Not enough free rooms for these dates. Book fewer rooms, or book as Waiting.");
    setErr("");
    setPhase("sending");
    const id = hex(crypto.getRandomValues(new Uint8Array(8)));
    const rooms = cats.filter((c) => (qty[c.code] ?? 0) > 0).map((c) => ({ c: c.code, q: qty[c.code], t: Math.round((Number(trf[c.code]) || 0) * 100) / 100 }));
    let status = 0;
    let msg = "";
    try {
      const blob = await sealBooking(hotel, { t: "book", v: 1, id, arv: arr, nights, name: nm, mob: mb, pax, plan, wait, rmk: rmk.replace(/\s+/g, " ").trim(), rooms });
      const r = await inboxCall(hotel, "POST", { id, blob });
      status = r.status;
      msg = r.error;
    } catch {
      status = -1;
    }
    if (status !== 200) {
      setPhase("form");
      return setErr(
        status === 0
          ? "Could not reach the server. Check the internet on this phone and send again."
          : status === 401
            ? "The hotel did not accept this phone's key. Remove the hotel and add it again."
            : msg || "The request could not be sent. Try again."
      );
    }
    const req: BookReq = { id, at: Date.now(), arr, nights, rooms: total };
    onSent(req);
    setSent(req);
    tick.current = 0;
    setSecs(0);
    setPhase("wait");
  };

  const again = (keep: boolean) => {
    if (sent) onSeen(sent.id);
    setSent(null);
    setPhase("form");
    setErr("");
    if (!keep) {
      setName("");
      setMob("");
      setQty({});
      setTrf({});
      setRmk("");
      setWait(false);
    }
  };

  const done = () => {
    if (sent && answer) onSeen(sent.id);
    history.back();
  };

  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-[#e4e7ed] text-[#241d12]">
      <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={done} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/10 active:bg-black/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">New booking</div>
            <div className="truncate text-[11px] text-[#2b1d0e]/70">{hotelName || "Reservation"}</div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+28px)]">
        <div className="mx-auto max-w-xl">
          {phase === "wait" && sent ? (
            <div className="mt-6 rounded-2xl bg-white px-5 py-6 text-center shadow-sm ring-1 ring-black/5">
              {answer?.st === "OK" ? (
                <>
                  <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#e9f6ec] text-[#178a36]">
                    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden>
                      <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <div className="mt-3 text-[18px] font-semibold text-[#176a2d]">Booking made</div>
                  <div className="mt-1 text-[26px] font-semibold tabular-nums">Res. {answer.rid || "—"}</div>
                  <div className="mt-1 text-[13px] tabular-nums text-[#6e6350]">{reqLine(sent)}</div>
                  {wait && <div className="mt-1 text-[12.5px] font-medium text-[#9c4508]">On the waiting list</div>}
                  <p className="mt-3 text-[12px] leading-relaxed text-[#8a7f6b]">It is in CHECKIN now (Front Office › Reservation) and in the Reservation list of this app.</p>
                </>
              ) : answer ? (
                <>
                  <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#fdecec] text-[#b42318]">
                    <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden>
                      <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    </svg>
                  </div>
                  <div className="mt-3 text-[18px] font-semibold text-[#9b1c1c]">Booking not made</div>
                  <p className="mt-2 break-words text-[13.5px] leading-relaxed text-[#4f463a]">{answer.msg || "The hotel computer could not make this booking."}</p>
                </>
              ) : (
                <>
                  <svg width="34" height="34" viewBox="0 0 24 24" className="mx-auto animate-spin text-[#b07410]" aria-hidden>
                    <path d="M20 12a8 8 0 1 1-2.6-5.9" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                  </svg>
                  <div className="mt-3 text-[17px] font-semibold">Sent to the hotel</div>
                  <div className="mt-1 text-[13px] tabular-nums text-[#6e6350]">{reqLine(sent)}</div>
                  {secs < 180 ? (
                    <p className="mt-3 text-[12.5px] leading-relaxed text-[#6e6350]">Waiting for the hotel computer to make the booking. This takes up to a minute.</p>
                  ) : (
                    <p className="mt-3 text-[12.5px] leading-relaxed text-[#9c4508]">
                      The hotel computer has not answered yet; it may be off or without internet. The booking is made when it comes on, within 12 hours. You can
                      close this: the answer will show on the first screen, where the request can also be withdrawn.
                    </p>
                  )}
                </>
              )}
              <div className="mt-5 flex gap-2">
                {answer && answer.st !== "OK" && (
                  <button onClick={() => again(true)} className="flex-1 rounded-xl bg-white py-2.5 text-[14px] font-semibold text-[#5f1c24] ring-1 ring-[#5f1c24]/40 active:bg-[#fbf7ef]">
                    Change and send again
                  </button>
                )}
                {answer?.st === "OK" && (
                  <button onClick={() => again(false)} className="flex-1 rounded-xl bg-white py-2.5 text-[14px] font-semibold text-[#5f1c24] ring-1 ring-[#5f1c24]/40 active:bg-[#fbf7ef]">
                    Another booking
                  </button>
                )}
                <button onClick={done} className="flex-1 rounded-xl bg-[#5f1c24] py-2.5 text-[14px] font-semibold text-white active:bg-[#4a151c]">
                  {answer ? "Done" : "Close"}
                </button>
              </div>
            </div>
          ) : (
            <>
              {stale && (
                <Notice tone="amber" title={`Hotel computer last seen: ${lastSeen}`}>
                  It may be off or without internet. A booking sent now is made only when it comes on (within 12 hours), and the free rooms shown here are as of that time.
                </Notice>
              )}

              <div className="mt-4 grid grid-cols-[1fr_auto] items-end gap-3">
                <label className="block min-w-0">
                  <span className={LABEL}>Arrival</span>
                  <input type="date" className={FIELD} value={toInput(arr)} min={toInput(wdate)} onChange={(e) => setArr(e.target.value.replace(/-/g, ""))} />
                </label>
                <div>
                  <span className={LABEL}>Nights</span>
                  <Stepper value={nights} min={1} max={90} onChange={setNights} label="nights" />
                </div>
              </div>
              {dep && (
                <div className="mt-1.5 px-1 text-[12px] tabular-nums text-[#6e6350]">
                  {niceDate(arr)} → {niceDate(dep)}
                </div>
              )}

              <label className="mt-4 block">
                <span className={LABEL}>Guest name</span>
                <input className={FIELD} value={name} maxLength={40} autoCapitalize="characters" autoComplete="off" placeholder="Name of the guest" onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="mt-3 block">
                <span className={LABEL}>Mobile no. (optional)</span>
                <input className={FIELD} value={mob} maxLength={14} inputMode="tel" autoComplete="off" placeholder="10 digits" onChange={(e) => setMob(e.target.value)} />
              </label>

              <div className="mt-5">
                <span className={LABEL}>Rooms</span>
                <div className="space-y-2">
                  {cats.map((c) => {
                    const f = freeFor(c, arr, nights);
                    const q = qty[c.code] ?? 0;
                    const over = !wait && f !== null && q > f;
                    return (
                      <div key={c.code} className={`rounded-2xl bg-white px-3.5 py-2.5 shadow-sm ring-1 ${over ? "ring-[#e5a3a3]" : "ring-black/5"}`}>
                        <div className="flex items-center gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[14.5px] font-semibold">{c.name || "Room"}</div>
                            <div className={`mt-0.5 text-[12px] tabular-nums ${f === null ? "text-[#8a7f6b]" : f === 0 || over ? "font-medium text-[#b42318]" : "text-[#1f6d33]"}`}>
                              {f === null ? `${c.rooms} ${c.rooms === 1 ? "room" : "rooms"} · free not known for these dates` : f === 0 ? `No room free (of ${c.rooms})` : `${f} free of ${c.rooms}`}
                            </div>
                          </div>
                          <Stepper value={q} min={0} max={99} onChange={(v) => setQty((m) => ({ ...m, [c.code]: v }))} label={`${c.name} rooms`} />
                        </div>
                        {q > 0 && (
                          <label className="mt-2 flex items-center gap-2 border-t border-black/10 pt-2">
                            <span className="flex-1 text-[12px] text-[#6e6350]">Tariff per room, per night (₹)</span>
                            <input
                              className="w-28 rounded-lg bg-[#faf7f0] px-2.5 py-1.5 text-right text-[15px] tabular-nums outline-none ring-1 ring-black/10 focus:ring-2 focus:ring-[#ef9f27]"
                              value={trf[c.code] ?? ""}
                              inputMode="decimal"
                              maxLength={8}
                              placeholder="0"
                              onChange={(e) => setTrf((m) => ({ ...m, [c.code]: e.target.value.replace(/[^0-9.]/g, "") }))}
                            />
                          </label>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4">
                <span className={LABEL}>Persons in a room</span>
                <Choice value={pax} options={[1, 2, 3].map((i) => ({ id: i, label: String(i) }))} onChange={setPax} />
              </div>
              {planOpts.length > 1 && (
                <div className="mt-4">
                  <span className={LABEL}>Plan</span>
                  <Choice value={plan} options={planOpts} onChange={setPlan} />
                </div>
              )}
              <div className="mt-4">
                <span className={LABEL}>Booking is</span>
                <Choice
                  value={wait}
                  options={[
                    { id: false, label: "Confirmed" },
                    { id: true, label: "Waiting" },
                  ]}
                  onChange={setWait}
                />
                <div className="mt-1.5 px-1 text-[11.5px] leading-snug text-[#8a7f6b]">
                  {wait ? "Waiting: entered in CHECKIN without holding rooms." : "Confirmed: the rooms are held for these nights."}
                </div>
              </div>
              <label className="mt-4 block">
                <span className={LABEL}>Remark (optional)</span>
                <input className={FIELD} value={rmk} maxLength={70} autoComplete="off" placeholder="Anything the reception should know" onChange={(e) => setRmk(e.target.value)} />
              </label>

              <div className="mt-5 rounded-2xl bg-white px-4 py-3 text-[13px] shadow-sm ring-1 ring-black/5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[#6e6350]">
                    {total} {total === 1 ? "room" : "rooms"} · {nights} {nights === 1 ? "night" : "nights"}
                  </span>
                  <span className="text-[15px] font-semibold tabular-nums">{perNight ? `₹${money(perNight, 0)} a night` : "Tariff not given"}</span>
                </div>
              </div>

              {err && <div className="mt-3 rounded-xl bg-[#fdecec] px-3.5 py-2.5 text-[13px] font-medium leading-snug text-[#9b1c1c] ring-1 ring-[#f3c6c6]">{err}</div>}

              <button
                onClick={() => void send()}
                disabled={phase === "sending"}
                className="mt-4 w-full rounded-2xl bg-[#5f1c24] py-3.5 text-[15px] font-semibold text-white shadow-sm active:bg-[#4a151c] disabled:opacity-60"
              >
                {phase === "sending" ? "Sending…" : "Send booking to the hotel"}
              </button>
              <p className="mt-3 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
                The hotel computer enters this in CHECKIN as a Direct booking and answers here with the Reservation ID. No message is sent to the guest. Advance,
                company / agent bookings and changes are done in CHECKIN at the hotel.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** "21/12/26 18:20" -> "21/12 18:20": the list has no room for the year (the folio shows it). */
function noYear(s: string) {
  return s.replace(/^(\d\d\/\d\d)\/\d\d(?:\d\d)?/, "$1");
}

/** One fact in the folio's stay box. */
function FolioFact({ label, value, wide, gold }: { label: string; value: string; wide?: boolean; gold?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-3" : ""}`}>
      <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#9a8f7b]">{label}</div>
      <div className={`mt-0.5 break-words text-[12.5px] leading-snug ${gold ? "font-semibold text-[#8a5a0a]" : "font-medium text-[#3a3226]"}`}>{value || "—"}</div>
    </div>
  );
}

const FOLIO_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "20261221" -> "21 Dec 2026". */
function folioDay(d: string) {
  return /^\d{8}$/.test(d) ? `${Number(d.slice(6, 8))} ${FOLIO_MONTHS[Number(d.slice(4, 6)) - 1] ?? ""} ${d.slice(0, 4)}` : "";
}

/**
 * The folio of a room in house, like the detail of a bill in CHECKIN: every posting with its charge or credit and the
 * running balance. There is no bill number yet (the room is still occupied); the nights are those given at check-in.
 */
function FolioSheet({ r, lines, asof }: { r: OccRow; lines: FolioLine[] | undefined; asof: string }) {
  const c = billOf(r);
  // a room that arrived today has nothing posted: today's rent and its GST are shown as they will be posted
  const rows: (FolioLine & { est?: boolean })[] = [...(lines ?? [])];
  if (r.hasFolio && c?.today && r.sum) {
    const room = c.room - r.sum.room;
    const tax = c.taxes - r.sum.taxes;
    const extra: (FolioLine & { est?: boolean })[] = [];
    if (Math.abs(room) >= 0.005) extra.push({ date: "", vno: "", text: "Room Charges", dr: room, cr: 0, est: true });
    if (Math.abs(tax) >= 0.005) extra.push({ date: "", vno: "", text: "GST", dr: tax, cr: 0, est: true });
    rows.unshift(...extra);
  }
  let bal = 0;
  const shown = rows.map((l) => ({ ...l, bal: (bal += l.dr - l.cr) }));
  // the postings day by day: one heading for each date
  const groups: { head: string; note: string; lines: typeof shown }[] = [];
  for (const l of shown) {
    const head = l.est ? "Today" : folioDay(l.date) || "Other bills";
    const last = groups[groups.length - 1];
    if (last && last.head === head) last.lines.push(l);
    else groups.push({ head, note: l.est ? "not posted yet" : "", lines: [l] });
  }
  // the three figures on top: from the lines, or from the summary of an older CHECKIN
  const totDr = r.hasFolio ? rows.reduce((a, l) => a + l.dr, 0) : c ? c.balance + r.adv : 0;
  const totCr = r.hasFolio ? rows.reduce((a, l) => a + l.cr, 0) : c ? r.adv : 0;
  const due = totDr - totCr;
  const anyBill = r.hasFolio || !!c;
  // the three figures stay whole on a narrow phone: longer amounts are set smaller
  const longest = Math.max(money(totDr).length, money(totCr).length, money(due).length);
  const figure = { fontSize: longest >= 12 ? "clamp(11.5px,3.7vw,14px)" : longest >= 11 ? "clamp(13px,4.1vw,15.5px)" : "clamp(14px,4.5vw,17px)" };
  // expected check-out: the date from the nights given at check-in; on the 24-hour plan the time is the arrival time
  const [arrDate, arrTime = ""] = r.arr.split(" ");
  const co = r.coPlan ?? "";
  const outTime = /^\d\d:\d\d/.test(co) ? co.slice(0, 5) : /24/.test(co) ? arrTime : "";
  const nights = r.stay === null || r.stay === undefined ? "" : `${r.stay} ${r.stay === 1 ? "night" : "nights"}`;
  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-[#e4e7ed] text-[#241d12]">
      <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/10 active:bg-black/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className={`grid h-10 min-w-12 shrink-0 place-items-center rounded-xl px-2 text-[15px] font-semibold tabular-nums ${ST_HEAD[r.st === "D" ? "D" : "O"]}`}>{r.room.trim() || "—"}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-semibold">{r.name || "—"}</div>
            <div className="truncate text-[11px] text-[#2b1d0e]/70">Folio · in house · as of {niceAsOf(asof) || "the last sync"}</div>
          </div>
        </div>
        {anyBill && (
          <div className="mx-auto mt-3 grid max-w-xl grid-cols-3 rounded-2xl bg-white shadow-sm py-3 text-center ring-1 ring-black/5">
            <div className="min-w-0 px-1">
              <div className="whitespace-nowrap font-semibold leading-none tabular-nums" style={figure}>{money(totDr)}</div>
              <div className="mt-1.5 text-[10px] font-medium text-[#6e6350]">Charges</div>
            </div>
            <div className="min-w-0 border-l border-black/10 px-1">
              <div className="whitespace-nowrap font-semibold leading-none tabular-nums text-[#1f6d33]" style={figure}>{money(totCr)}</div>
              <div className="mt-1.5 text-[10px] font-medium text-[#6e6350]">Credit</div>
            </div>
            <div className="min-w-0 border-l border-black/10 px-1">
              <div className={`whitespace-nowrap font-semibold leading-none tabular-nums ${due > 0.005 ? "text-[#5f1c24]" : "text-[#1f6d33]"}`} style={figure}>{money(due)}</div>
              <div className="mt-1.5 text-[10px] font-medium text-[#6e6350]">Balance payable</div>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-[calc(env(safe-area-inset-bottom)+24px)]">
        <div className="mx-auto max-w-xl">
          <div className="mt-3 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/[0.07]">
            <div className="flex items-center gap-2 px-3.5 py-3">
              <div className="shrink-0">
                <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#9a8f7b]">Check in</div>
                <div className="mt-0.5 text-[15px] font-semibold leading-snug tabular-nums">{arrDate || "—"}</div>
                <div className="text-[11.5px] tabular-nums text-[#7a6f5c]">{arrTime || " "}</div>
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-1.5" aria-hidden={!nights}>
                <span className="h-px flex-1 bg-black/15" />
                {nights ? <span className="shrink-0 rounded-full bg-[#5f1c24] px-2.5 py-1 text-[11px] font-semibold tabular-nums text-[#ffd98a]">{nights}</span> : null}
                <span className="h-px flex-1 bg-black/15" />
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#9a8f7b]">Expected check out</div>
                <div className="mt-0.5 text-[15px] font-semibold leading-snug tabular-nums">{r.dep || "—"}</div>
                <div className="text-[11.5px] tabular-nums text-[#7a6f5c]">{outTime || " "}</div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-x-3 gap-y-2.5 border-t border-black/[0.07] bg-[#fdfbf6] px-3.5 py-3">
              {r.billTo ? <FolioFact label="Bill to" value={r.billTo} wide /> : null}
              <FolioFact label="Ref." value={r.ref} gold={r.ref !== "Direct"} wide={r.ref !== "Direct"} />
              <FolioFact label="Regd. no." value={r.regd} />
              <FolioFact label="Pax" value={paxText(r.adults, r.children)} />
              <FolioFact label="Plan" value={r.plan} />
              <FolioFact label="C.O. plan" value={/^\d\d:\d\d/.test(co) ? `${co.slice(0, 5)} check out` : co} />
              <FolioFact label="Tariff / night" value={money(r.net)} />
              {r.cat ? <FolioFact label="Room type" value={r.cat} /> : null}
            </div>
          </div>

          {r.hasFolio ? (
            <div className="mt-3 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/[0.07]">
              <table className={`w-full table-fixed border-collapse tabular-nums ${longest >= 12 ? "text-[11px]" : "text-[12px]"}`}>
                <colgroup>
                  <col />
                  <col className={longest >= 12 ? "w-[76px]" : "w-[68px]"} />
                  <col className={longest >= 12 ? "w-[64px]" : "w-[62px]"} />
                  <col className={longest >= 12 ? "w-[84px]" : "w-[76px]"} />
                </colgroup>
                <thead>
                  <tr className="text-[9.5px] uppercase tracking-[0.08em] text-[#9a8f7b]">
                    <th className="px-3 pb-2 pt-2.5 text-left font-semibold">Particulars</th>
                    <th className="px-1 pb-2 pt-2.5 text-right font-semibold">Charges</th>
                    <th className="px-1 pb-2 pt-2.5 text-right font-semibold">Credit</th>
                    <th className="pb-2 pl-1 pr-3 pt-2.5 text-right font-semibold">Balance</th>
                  </tr>
                </thead>
                {groups.map((g, gi) => (
                  <tbody key={gi}>
                    <tr className="border-y border-black/[0.07] bg-[#f7f2e7]">
                      <th colSpan={4} scope="colgroup" className="px-3 py-1.5 text-left text-[11px] font-semibold text-[#5c5242]">
                        {g.head}
                        {g.note ? <span className="ml-1.5 font-normal text-[#8a7f6b]">· {g.note}</span> : null}
                      </th>
                    </tr>
                    {g.lines.map((l, i) => (
                      <tr key={i} className={`align-top ${i ? "border-t border-black/[0.05]" : ""}`}>
                        <td className="px-3 py-2">
                          <div className="break-words text-[12.5px] leading-snug text-[#241d12]">{l.text}</div>
                          {l.vno ? <div className="mt-0.5 text-[10.5px] leading-snug text-[#8a7f6b]">No. {l.vno}</div> : null}
                        </td>
                        <td className="px-1 py-2 text-right text-[#3a3226]">{l.dr ? money(l.dr) : ""}</td>
                        <td className="px-1 py-2 text-right font-medium text-[#1f6d33]">{l.cr ? money(l.cr) : ""}</td>
                        <td className="py-2 pl-1 pr-3 text-right font-semibold text-[#241d12]">{money(l.bal)}</td>
                      </tr>
                    ))}
                  </tbody>
                ))}
                {!shown.length && (
                  <tbody>
                    <tr className="border-t border-black/[0.07]">
                      <td colSpan={4} className="px-3 py-5 text-center text-[12.5px] text-[#7a6f5c]">
                        Nothing is posted to this room yet.
                      </td>
                    </tr>
                  </tbody>
                )}
                {shown.length > 0 && (
                  <tfoot>
                    <tr className="bg-[#5f1c24] font-semibold text-white">
                      <td className="px-3 py-2.5 text-[11px] uppercase tracking-[0.08em] text-white/75">Total</td>
                      <td className="px-1 py-2.5 text-right">{money(totDr)}</td>
                      <td className="px-1 py-2.5 text-right text-[#a6ecb9]">{totCr ? money(totCr) : ""}</td>
                      <td className={`py-2.5 pl-1 pr-3 text-right ${due > 0.005 ? "text-[#ffd98a]" : "text-[#a6ecb9]"}`}>{money(due)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : c ? (
            <div className="mt-3 rounded-2xl bg-white px-3.5 py-3 shadow-sm ring-1 ring-black/[0.07]">
              <ChargeLine label="Room charges" amount={c.room} color="#2f5fd0" always />
              <ChargeLine label="F & B" amount={c.fb} color="#e08a1a" />
              <ChargeLine label="Laundry" amount={c.laundry} color="#12a39a" />
              <ChargeLine label="Telephone" amount={c.phone} color="#8a55c9" />
              <ChargeLine label="Misc." amount={c.misc} color="#c0528a" />
              <ChargeLine label="Paid out" amount={c.paidOut} color="#7a6f5c" />
              <ChargeLine label="Taxes" amount={c.taxes} color="#5b6b7d" />
              <div className="mt-1 border-t border-black/10 pt-1">
                <ChargeLine label="Total" amount={c.total} color="#241d12" always strong />
                <ChargeLine label="Transfer from other bills" amount={c.transfer} color="#4a4fc4" />
                <ChargeLine label="Advance received" amount={-r.adv} color="#2f8a44" />
              </div>
              <div className="mt-1 border-t border-black/10 pt-1">
                <ChargeLine label="Balance payable" amount={c.balance} color={c.balance > 0.005 ? "#a11d22" : "#1f6d33"} always strong />
              </div>
            </div>
          ) : null}

          <p className="mt-3 text-center text-[11.5px] leading-relaxed text-[#8a7f6b]">
            {!r.hasFolio
              ? "The line-by-line folio and the check-out plan are sent by the newer CHECKIN on the hotel computer; until it is updated the summary is shown."
              : c?.today
                ? "Arrived today: today's room rent and its GST are shown as they will be posted at the Night Audit."
                : "Room rent is posted at the Night Audit, so today's rent is not in this folio yet."}
            <br />
            Credit = room advance received and not yet adjusted in a bill.
          </p>
        </div>
      </div>
    </div>
  );
}

function Tiles({ rows, period, onSold }: { rows: Row[]; period: Period; onSold?: () => void }) {
  const sold = find(rows, "SOLD ROOMS");
  const occ = find(rows, "% of OCCUPANCY");
  const coll = find(rows, "Total :");
  const sale = find(rows, "TOTAL SALE");
  const label = "text-[10px] font-semibold uppercase tracking-[0.08em] text-[#8a7f6b]";
  const figure = "mt-2 whitespace-nowrap text-[21px] font-semibold leading-none tabular-nums text-[#241d12]";
  const note = "mt-1.5 truncate text-[10.5px] text-[#8a7f6b]";
  return (
    <div className="grid grid-cols-3 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
      <button onClick={onSold} disabled={!onSold} className={`min-w-0 px-2.5 py-3 text-left ${onSold ? "active:bg-[#fbf7ef]" : ""}`}>
        <div className={`${label} whitespace-nowrap`}>Sold rooms</div>
        <div className="flex items-end justify-between gap-1">
          <span className={figure}>{sold && sold[period] !== null ? Math.round(sold[period]!).toLocaleString("en-IN") : "—"}</span>
          {onSold && (
            <svg width="14" height="14" viewBox="0 0 12 12" className="mb-0.5 shrink-0 text-[#b07410]" aria-hidden>
              <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </div>
        <div className={note}>{occ && occ[period] !== null ? `${occ[period]!.toFixed(1)}% occupied` : " "}</div>
      </button>
      <div className="min-w-0 border-l border-black/[0.08] px-2.5 py-3">
        <div className={label}>Collection</div>
        <div className={figure}>{compact(coll ? coll[period] : null)}</div>
        <div className={note}>₹ received</div>
      </div>
      <div className="min-w-0 border-l border-black/[0.08] px-2.5 py-3">
        <div className={label}>Sale</div>
        <div className={figure}>{compact(sale ? sale[period] : null)}</div>
        <div className={note}>₹ before taxes</div>
      </div>
    </div>
  );
}

function Trend({
  snap,
  dates,
  sel,
  metric,
  onMetric,
  onPick,
}: {
  snap: Snapshot;
  dates: string[];
  sel: string;
  metric: Metric;
  onMetric: (m: Metric) => void;
  onPick: (d: string) => void;
}) {
  const row = METRICS.find((m) => m.id === metric)!.row;
  const shown = dates.slice(-31);
  const vals = shown.map((d) => find(snap.days[d], row)?.t ?? 0);
  const max = Math.max(1, ...vals);
  if (shown.length < 2) return null;
  const W = 320;
  const H = 96;
  const step = W / shown.length;
  const bar = Math.max(2, step - 2.5);
  const selVal = find(snap.days[sel], row)?.t ?? null;
  return (
    <section className="mt-2.5 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#b07410]">Day by day</h2>
        <div className="flex gap-0.5 rounded-lg bg-[#f1ebdf] p-0.5 text-[11.5px]">
          {METRICS.map((m) => (
            <button
              key={m.id}
              onClick={() => onMetric(m.id)}
              className={`rounded-md px-2.5 py-1 font-semibold ${metric === m.id ? "bg-[#5f1c24] text-white" : "text-[#6b604d]"}`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full" role="img" aria-label="Day by day chart">
        {shown.map((d, i) => {
          const h = Math.max(1.5, (Math.max(0, vals[i]) / max) * (H - 6));
          const on = d === sel;
          return (
            <g key={d} onClick={() => onPick(d)} className="cursor-pointer">
              <rect x={i * step} y={0} width={step} height={H} fill="transparent" />
              <rect x={i * step + (step - bar) / 2} y={H - h} width={bar} height={h} rx={1.5} fill={on ? "#ef9f27" : d === snap.wdate ? "#e9dcc3" : "#cdbf9f"} />
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex justify-between text-[11px] text-[#8a7f6b]">
        <span>{shortDate(shown[0])}</span>
        <span className="font-medium text-[#241d12]">
          {shortDate(sel)}: {metric === "rooms" ? (selVal === null ? "—" : Math.round(selVal)) : `₹ ${money(selVal, 0)}`}
        </span>
        <span>{shortDate(shown[shown.length - 1])}</span>
      </div>
      <p className="mt-1 text-center text-[11px] text-[#a79c88]">Tap a bar to open that day</p>
    </section>
  );
}

/** The report's own sections, in its own order: TOTAL SUMMARY, COLLECTION, OUTSTANDING (see shapeRows), OCCUPANCY ANALYSIS. */
function Sections({ rows, period }: { rows: Row[]; period: Period }) {
  const sections: { title: string; rows: Row[] }[] = [];
  for (const r of rows) {
    if (r.head || !sections.length) sections.push({ title: r.head ? r.label : "Summary", rows: [] });
    if (!r.head) sections[sections.length - 1].rows.push(r);
  }
  const titles: Record<string, string> = { TOTALSUMMARY: "Sales", COLLECTION: "Collection", OUTSTANDING: "Outstanding", OCCUPANCYANALYSIS: "Rooms" };
  // the line that totals the lines above it, per section
  const totals: Record<string, string> = { TOTALSUMMARY: "TOTALSALE", COLLECTION: "TOTAL", OUTSTANDING: "TOTALOUTSTANDING" };
  return (
    <>
      {sections.map((s) => {
        const key = norm(s.title);
        const ti = s.rows.findIndex((r) => norm(r.label) === totals[key]);
        const total = ti >= 0 ? s.rows[ti][period] : null;
        return (
          <section key={s.title} className="mt-2.5 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
            <h2 className="border-b border-[#f0e9dc] px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#b07410]">{titles[key] ?? s.title}</h2>
            <ul>
              {s.rows.map((r, i) => {
                const isTotal = i === ti;
                const part = ti >= 0 && i < ti && total && r[period] !== null ? Math.max(0, Math.min(1, r[period]! / total)) : null;
                return (
                  <li key={r.label} className={`px-4 py-2.5 ${isTotal ? "border-t border-black/10 bg-[#faf6ee]" : i ? "border-t border-[#f5efe4]" : ""}`}>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className={`text-[13.5px] ${isTotal ? "font-semibold" : "text-[#4a4133]"}`}>{pretty(r.label)}</span>
                      <span className={`tabular-nums ${isTotal ? "text-[16px] font-semibold" : "text-[14px] font-medium"}`}>{cell(r, period)}</span>
                    </div>
                    {part !== null && (
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[#f1ebdf]">
                        <div className="h-full rounded-full bg-[#ef9f27]" style={{ width: `${part * 100}%` }} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {key === "OUTSTANDING" && (
              <p className="border-t border-[#f5efe4] px-4 py-2.5 text-[11.5px] leading-snug text-[#8a7f6b]">
                Not received yet, so not part of the collection. B.T.C. = bills put on a company&apos;s account in this period. In house = what the guests staying in the
                hotel owed at the end of this day (the In-House Guest Ledger).
              </p>
            )}
          </section>
        );
      })}
    </>
  );
}

/** "ROOM REVENUE" -> "Room revenue"; a few of the report's short names spelt out. */
function pretty(label: string) {
  const fixed: Record<string, string> = {
    FB: "F & B",
    BTC: "B.T.C. (credit)",
    EWALLET: "e-Wallet",
    "TOTAL": "Total collection",
    "ROOMRENTAVRG": "Average room rent",
    "%OFOCCUPANCY": "Occupancy",
    "INHOUSEOS": "In house (guests' balance)",
    "MISCSERVICES": "Misc. services",
  };
  const k = norm(label);
  if (fixed[k]) return fixed[k];
  const s = label.toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function KeyForm({ onAdd, cta }: { onAdd: (text: string) => string | null; cta: string }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const r = onAdd(text);
        setErr(r);
        if (!r) setText("");
      }}
    >
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        placeholder="ABCD2345-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
        className="w-full rounded-xl border border-[#d9cfbc] bg-white px-3.5 py-3 font-mono text-[15px] uppercase outline-none focus:border-[#ef9f27] focus:ring-2 focus:ring-[#ef9f27]/30"
      />
      {err && <p className="mt-2 text-[13px] text-red-700">{err}</p>}
      <button type="submit" disabled={text.trim().length < 20} className="mt-3 h-12 w-full rounded-xl bg-[#ef9f27] text-[15px] font-semibold text-[#2b1d0e] active:bg-[#dd8f1c] disabled:opacity-50">
        {cta}
      </button>
    </form>
  );
}

function Setup({ onAdd }: { onAdd: (text: string) => string | null }) {
  return (
    <main className="min-h-dvh bg-[#ef9f27] px-5 pb-10 pt-[calc(env(safe-area-inset-top)+36px)] text-[#2b1d0e]">
      <div className="mx-auto max-w-md">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon-192.png" alt="" width={64} height={64} className="rounded-2xl" />
        <h1 className="mt-5 text-[26px] font-semibold leading-tight">CHECKIN Owner</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-[#2b1d0e]/80">Sold rooms, collection and sales of your hotel, on your phone. The same figures as the Night Audit Summary report.</p>

        <div className="mt-7 rounded-2xl bg-white p-5 text-[#241d12] shadow-md">
          <h2 className="text-[15px] font-semibold">Add your hotel</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13.5px] leading-snug text-[#5c5242]">
            <li>
              On the hotel computer open <b>UTILITY › Misc. › Office Sync › 7. Mobile app key</b>.
            </li>
            <li>Scan the QR code shown there with this phone&apos;s camera, or type the key below.</li>
          </ol>
          <div className="mt-4">
            <KeyForm onAdd={onAdd} cta="Add hotel" />
          </div>
        </div>
        <p className="mt-5 text-[12px] leading-relaxed text-[#2b1d0e]/70">
          The key stays in this phone. The figures are locked on the hotel computer before they are sent, and only this key opens them.
        </p>
      </div>
    </main>
  );
}

function HotelSheet({
  hotels,
  active,
  onClose,
  onPick,
  onRemove,
  onAdd,
}: {
  hotels: Hotel[];
  active: string;
  onClose: () => void;
  onPick: (hid: string) => void;
  onRemove: (hid: string) => void;
  onAdd: (text: string) => string | null;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="fixed inset-0 z-20 flex items-end bg-black/50" onClick={onClose}>
      <div className="max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl bg-[#e4e7ed] px-4 pb-[calc(env(safe-area-inset-bottom)+20px)] pt-4" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto max-w-xl">
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-black/15" />
          <h2 className="text-[15px] font-semibold">Hotels on this phone</h2>
          <ul className="mt-3 space-y-2">
            {hotels.map((h) => (
              <li key={h.hid} className={`flex items-center gap-2 rounded-xl bg-white px-3.5 py-3 ring-1 ${h.hid === active ? "ring-[#ef9f27]" : "ring-black/5"}`}>
                <button onClick={() => onPick(h.hid)} className="min-w-0 flex-1 text-left">
                  <div className="truncate text-[14.5px] font-medium">{h.name || "Hotel"}</div>
                  <div className="font-mono text-[11px] uppercase text-[#8a7f6b]">{h.hid}</div>
                </button>
                <button
                  onClick={() => {
                    if (window.confirm(`Remove ${h.name || "this hotel"} from this phone?`)) onRemove(h.hid);
                  }}
                  className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-red-700 active:bg-red-50"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {adding ? (
            <div className="mt-4">
              <p className="mb-2 text-[13px] text-[#5c5242]">Key from the other hotel&apos;s computer (UTILITY › Misc. › Office Sync › 7):</p>
              <KeyForm
                onAdd={(t) => {
                  const r = onAdd(t);
                  if (!r) onClose();
                  return r;
                }}
                cta="Add hotel"
              />
            </div>
          ) : (
            <button onClick={() => setAdding(true)} className="mt-4 h-11 w-full rounded-xl border border-[#d9cfbc] bg-white text-[14px] font-medium active:bg-[#f1ebdf]">
              + Add another hotel
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

type InstallEvent = Event & { prompt: () => Promise<void> };

/** "Install" on Android (the browser offers it); on an iPhone, how to put it on the home screen. */
function InstallHint() {
  const [evt, setEvt] = useState<InstallEvent | null>(null);
  const [ios, setIos] = useState(false);
  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
    if (standalone) return;
    setIos(/iPhone|iPad|iPod/.test(navigator.userAgent));
    const on = (e: Event) => {
      e.preventDefault();
      setEvt(e as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", on);
    return () => window.removeEventListener("beforeinstallprompt", on);
  }, []);
  if (evt) {
    return (
      <button
        onClick={() => {
          void evt.prompt();
          setEvt(null);
        }}
        className="mt-6 h-11 w-full rounded-xl bg-[#5f1c24] text-[14px] font-medium text-white active:opacity-90"
      >
        Install as an app on this phone
      </button>
    );
  }
  if (ios) {
    return (
      <p className="mt-6 rounded-xl bg-white px-4 py-3 text-[12.5px] leading-snug text-[#5c5242] ring-1 ring-black/5">
        To keep this as an app on your iPhone: tap <b>Share</b> and then <b>Add to Home Screen</b>. The app on the home screen asks for the hotel&apos;s key once more.
      </p>
    );
  }
  return null;
}
