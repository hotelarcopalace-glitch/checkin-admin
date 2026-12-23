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

type Hotel = { hid: string; key: string; name: string };
type Row = { head: boolean; label: string; t: number | null; m: number | null; y: number | null };
type Charges = { room: number; fb: number; laundry: number; phone: number; misc: number; paidOut: number; taxes: number; total: number; transfer: number; upto: string; nights: number; balance: number };
type OccRow = { room: string; regd: string; name: string; adults: number; children: number; ref: string; net: number; disc: number; less: boolean; arr: string; plan: string; gst: number | null; gstEst: boolean; adv: number; cat?: string; st?: "O" | "D"; dep?: string; sum?: Charges | null; stay?: number | null; coPlan?: string; billTo?: string; hasFolio?: boolean };
type FolioLine = { date: string; vno: string; text: string; dr: number; cr: number };
type FreeRoom = { room: string; cat: string; st: "V" | "N" | "B" };
type SaleRow = { out: boolean; room: string; regd: string; name: string; pax: string; ref: string; plan: string; inv: string; roomAmt: number; planAmt: number; fb: number; laundry: number; phone: number; misc: number; paidOut: number; taxes: number; round: number; total: number };
type Occ = { rooms: OccRow[]; adults: number; children: number; cats?: string[]; free?: FreeRoom[]; sales?: Record<string, SaleRow[]>; folio?: Record<string, FolioLine[]> };
type Snapshot = { name: string; at: string; asof: string; wdate: string; days: Record<string, Row[]>; occ?: Occ };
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
  for (const line of text.split("\n")) {
    const p = line.split("|");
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
  return { rooms, adults: rooms.reduce((a, r) => a + r.adults, 0), children: rooms.reduce((a, r) => a + r.children, 0), cats, free, sales, folio };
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
    const d = JSON.parse(new TextDecoder().decode(plain)) as { asof: string; wdate: string; days: Record<string, string>; occ?: string };
    const days: Record<string, Row[]> = {};
    for (const [date, text] of Object.entries(d.days ?? {})) if (/^\d{8}$/.test(date)) days[date] = parseRows(String(text));
    return { state: "idle", snap: { name: String(j.name ?? ""), at: String(j.at ?? ""), asof: String(d.asof ?? ""), wdate: String(d.wdate ?? ""), days, occ: parseOcc(d.occ) } };
  } catch {
    // the blob did not open with this key
    return { state: "denied" };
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

  if (!ready) return <main className="min-h-dvh bg-[#f6f2ea]" />;

  if (!hotel) return <Setup onAdd={addHotel} />;

  const removeHotel = (hid: string) => {
    const next = hotels.filter((h) => h.hid !== hid);
    setHotels(next);
    save(LS_HOTELS, next);
    try {
      localStorage.removeItem(LS_DATA + hid);
    } catch {
      /* ignore */
    }
    const a = next[0]?.hid ?? "";
    setActive(a);
    save(LS_ACTIVE, a);
    if (!next.length) setSnap(null);
  };

  const stale = snap ? Date.now() - new Date(snap.at).getTime() > 2 * 60 * 60 * 1000 : false;

  return (
    <main className="min-h-dvh bg-[#f6f2ea] pb-10 text-[#241d12]">
      {/* top: hotel, date, period */}
      <div className="sticky top-0 z-10 bg-[#1c1710] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-white shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => setSheet(true)} className="min-w-0 flex-1 text-left" aria-label="Hotels">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[17px] font-semibold">{hotel.name || snap?.name || "My hotel"}</span>
              <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0 opacity-70" aria-hidden>
                <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="text-[11px] uppercase tracking-[0.14em] text-[#efb04e]">Night Audit Summary</div>
          </button>
          <button
            onClick={() => void refresh(hotel)}
            disabled={state === "loading"}
            aria-label="Refresh"
            className="grid h-10 w-10 place-items-center rounded-full bg-white/10 active:bg-white/20 disabled:opacity-60"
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
            <div className="flex items-center gap-1 rounded-2xl bg-white/[0.06] p-1.5 ring-1 ring-white/10">
              <button
                onClick={() => idx > 0 && setDate(dates[idx - 1])}
                disabled={idx <= 0}
                aria-label="Previous day"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl active:bg-white/10 disabled:opacity-25"
              >
                <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden>
                  <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <div className="min-w-0 flex-1 text-center">
                <div className="truncate text-[15px] font-semibold leading-tight">{niceDate(sel)}</div>
                <div className={`mt-0.5 flex items-center justify-center gap-1.5 text-[11px] ${running ? "text-[#f3c063]" : "text-white/60"}`}>
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${running ? "bg-[#f3c063]" : "bg-[#7fdc9a]"}`} aria-hidden />
                  {running ? "Running day · figures so far" : "Night audit done"}
                </div>
              </div>
              <button
                onClick={() => idx < dates.length - 1 && setDate(dates[idx + 1])}
                disabled={idx >= dates.length - 1}
                aria-label="Next day"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl active:bg-white/10 disabled:opacity-25"
              >
                <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden>
                  <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl bg-white/[0.06] p-1 text-[12.5px] ring-1 ring-white/10">
              {PERIODS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setPeriod(p.id)}
                  className={`rounded-lg py-1.5 font-semibold transition ${period === p.id ? "bg-[#f3c063] text-[#1c1710]" : "text-white/70 active:bg-white/10"}`}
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
/** Each state as a soft tint with its own strong colour for the text: the head of a room card, a room badge. */
const ST_SOFT: Record<RoomSt, string> = {
  O: "bg-[#e6ebff] text-[#1a37b0]",
  D: "bg-[#dcf4f7] text-[#0b7783]",
  V: "bg-[#e6f5ea] text-[#17803a]",
  N: "bg-[#fdeceb] text-[#a11d22]",
  B: "bg-[#ecebe8] text-[#3a352c]",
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
/** The colour of each state as a small mark: on the dark header and on a white card. */
const ST_MARK: Record<RoomSt, { dark: string; light: string }> = {
  O: { dark: "#5b7dff", light: "#2443c2" },
  D: { dark: "#2ccbdc", light: "#12b3c4" },
  V: { dark: "#4fd07a", light: "#178a36" },
  N: { dark: "#f2595f", light: "#c1272d" },
  B: { dark: "#9a927f", light: "#3a352c" },
};

/** The five counts as one strip: a bar split in proportion, then each count with its name. */
function StatusStrip({ count, dark }: { count: Record<RoomSt, number>; dark?: boolean }) {
  const total = ST_KEYS.reduce((a, k) => a + count[k], 0);
  const mark = (k: RoomSt) => (dark ? ST_MARK[k].dark : ST_MARK[k].light);
  return (
    <div>
      <div className={`flex h-1.5 gap-[3px] overflow-hidden rounded-full ${total ? "" : dark ? "bg-white/10" : "bg-black/10"}`} aria-hidden>
        {ST_KEYS.filter((k) => count[k] > 0).map((k) => (
          <span key={k} className="rounded-full" style={{ flex: `${count[k]} 1 0%`, background: mark(k) }} />
        ))}
      </div>
      <div className="mt-3 grid grid-cols-5">
        {ST_KEYS.map((k, i) => (
          <div key={k} className={`min-w-0 px-0.5 text-center ${i ? (dark ? "border-l border-white/10" : "border-l border-black/10") : ""}`}>
            <div className={`text-[21px] font-semibold leading-none tabular-nums ${count[k] ? (dark ? "text-white" : "text-[#241d12]") : dark ? "text-white/35" : "text-[#b9b0a0]"}`}>
              {count[k]}
            </div>
            <div className={`mt-1.5 flex items-center justify-center gap-1 text-[10px] font-medium ${dark ? "text-white/65" : "text-[#6e6350]"}`}>
              <span className="hidden h-1.5 w-1.5 shrink-0 rounded-full min-[360px]:block" style={{ background: mark(k) }} aria-hidden />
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

/** One amount on a room card: short label on the left, the amount on the right. */
function CardLine({ label, amount, always, strong, green }: { label: string; amount: number; always?: boolean; strong?: boolean; green?: boolean }) {
  if (!always && Math.abs(amount) < 0.005) return null;
  return (
    <div className={`flex items-baseline justify-between gap-2 ${strong ? "text-[12.5px] font-semibold text-[#241d12]" : "text-[11.5px]"}`}>
      <span className={`truncate ${strong ? "" : "text-[#7a6f5c]"}`}>{label}</span>
      <span className={`shrink-0 tabular-nums ${green ? "font-medium text-[#1f6d33]" : strong ? "" : "text-[#3a3226]"}`}>{money(amount)}</span>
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
      className={`flex flex-col overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 ring-black/[0.07] active:bg-[#fbf7ee] ${selected ? "outline outline-2 outline-offset-2 outline-[#e39a1b]" : ""}`}
    >
      <div className={`flex items-center justify-between gap-2 px-3 py-2 ${ST_SOFT[tile.st]}`}>
        <span className="text-[19px] font-semibold leading-none tabular-nums">{tile.room || "—"}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.08em]">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
          <span className="truncate">{ST_NAME[tile.st]}</span>
        </span>
      </div>
      {!r && (
        <div className="grid min-h-[48px] flex-1 place-items-center px-3 py-3 text-[11.5px] text-[#8a7f6b]">
          {tile.st === "V" ? "Ready" : tile.st === "N" ? "Housekeeping" : "Not for sale"}
        </div>
      )}
      {r && (
        <>
          <div className="flex flex-1 flex-col px-3 pb-2.5 pt-2.5">
            <div className="line-clamp-2 break-words text-[13px] font-semibold leading-snug text-[#241d12]">{r.name || "—"}</div>
            <div className={`mt-0.5 truncate text-[11.5px] ${r.ref === "Direct" ? "text-[#8a7f6b]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>
            <div className="mt-0.5 truncate text-[11.5px] text-[#8a7f6b]">
              {r.plan ? `${r.plan} · ` : ""}Pax {paxText(r.adults, r.children)}
            </div>
            {r.arr && <div className="mt-0.5 truncate text-[11.5px] tabular-nums text-[#8a7f6b]">Arr. {noYear(r.arr)}</div>}
            {c ? (
              <>
                <div className="mt-2 space-y-0.5 border-t border-black/[0.07] pt-2">
                  <CardLine label="Room" amount={c.room} always />
                  <CardLine label="F & B" amount={c.fb} />
                  <CardLine label="Laundry" amount={c.laundry} />
                  <CardLine label="Tel." amount={c.phone} />
                  <CardLine label="Misc." amount={c.misc} />
                  <CardLine label="Paid out" amount={c.paidOut} />
                  <CardLine label="Taxes" amount={c.taxes} />
                </div>
                <div className="mt-1.5 space-y-0.5 border-t border-black/[0.07] pt-1.5">
                  <CardLine label="Total" amount={c.total} always strong />
                  <CardLine label="Transfer" amount={c.transfer} />
                  <CardLine label="Advance" amount={-r.adv} green />
                </div>
                {c.today && <div className="mt-1.5 text-[10.5px] leading-snug text-[#8a7f6b]">Today&apos;s rent{r.gst !== null ? " + GST" : ""}, not posted yet</div>}
              </>
            ) : (
              <div className="mt-2 border-t border-black/[0.07] pt-2 text-[11px] text-[#8a7f6b]">Bill not sent yet</div>
            )}
          </div>
          {c && (
            <div className="flex items-baseline justify-between gap-2 border-t border-black/[0.07] bg-[#faf6ee] px-3 py-2">
              <span className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[#8a7f6b]">Balance</span>
              <span className={`text-[13.5px] font-semibold tabular-nums ${c.balance > 0.005 ? "text-[#a11d22]" : "text-[#1f6d33]"}`}>{money(c.balance)}</span>
            </div>
          )}
        </>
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
          <div className={`grid h-11 min-w-12 shrink-0 place-items-center rounded-xl px-2 text-[16px] font-semibold tabular-nums ${ST_SOFT[tile.st]}`}>{tile.room || "—"}</div>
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
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-2xl bg-[#f6f2ea] px-3.5 py-3 text-[12.5px]">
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
    <div className="fixed inset-0 z-20 flex flex-col bg-[#f6f2ea] text-[#241d12]">
      <div className="bg-[#1c1710] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-white shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 active:bg-white/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Room status</div>
            <div className="truncate text-[11px] text-white/60">
              {hotel ? `${hotel} · ` : ""}as of {niceAsOf(asof) || "the last sync"}
            </div>
          </div>
        </div>
        <div className="mx-auto mt-3 max-w-xl rounded-2xl bg-white/[0.06] px-3 pb-2.5 pt-3 ring-1 ring-white/10">
          <StatusStrip count={count} dark />
          {anySum && (
            <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-white/10 pt-2.5">
              <div className="min-w-0 text-[11.5px] text-white/60">
                <span className="font-medium text-white/80">Balance payable</span> · all rooms in house
              </div>
              <div className="shrink-0 text-[16px] font-semibold tabular-nums text-[#f3c063]">₹{money(due, 0)}</div>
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

/** The two kinds of room on the day: the mark on the dark header, the mark on the page, and the room badge. */
const SALE_KIND = {
  occ: { dark: "#5b7dff", light: "#2443c2", badge: "bg-[#e6ebff] text-[#1a37b0]" },
  out: { dark: "#f0914a", light: "#c85a11", badge: "bg-[#fdeede] text-[#9c4508]" },
};

/** One room of the Daily Sales report: the guest and what was charged to the room on that day. */
function SaleCard({ r }: { r: SaleRow }) {
  const k = r.out ? "out" : "occ";
  const parts: { label: string; amount: number; always?: boolean }[] = [
    { label: "Room", amount: r.roomAmt, always: !r.out },
    { label: "Plan", amount: r.planAmt },
    { label: "F & B", amount: r.fb },
    { label: "Laundry", amount: r.laundry },
    { label: "Tel.", amount: r.phone },
    { label: "Misc.", amount: r.misc },
    { label: "Paid out", amount: r.paidOut },
    { label: "Taxes", amount: r.taxes },
    { label: "Round off", amount: r.round },
  ].filter((x) => x.always || Math.abs(x.amount) >= 0.005);
  const foot = [r.regd ? `Regd. ${r.regd}` : "", r.plan, r.pax ? `Pax ${r.pax}` : ""].filter(Boolean).join(" · ");
  return (
    <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/[0.07]">
      <div className="flex items-start gap-3 px-3.5 pt-3">
        <div className={`grid h-11 min-w-12 shrink-0 place-items-center rounded-xl px-1.5 text-[15px] font-semibold tabular-nums ${SALE_KIND[k].badge}`}>{r.room || "—"}</div>
        <div className="min-w-0 flex-1">
          <div className="break-words text-[14.5px] font-semibold leading-snug">{r.name || "—"}</div>
          {r.ref ? <div className={`mt-0.5 break-words text-[12px] leading-snug ${r.ref === "Direct" ? "text-[#8a7f6b]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div> : null}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[15px] font-semibold leading-snug tabular-nums">{money(r.total)}</div>
          <div className="mt-0.5 text-[10.5px] text-[#8a7f6b]">sale</div>
        </div>
      </div>
      {parts.length > 0 && (
        <div className="mx-3.5 mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-black/[0.07] py-2.5">
          {parts.map((x) => (
            <OccMeta key={x.label} label={x.label} value={money(x.amount)} />
          ))}
        </div>
      )}
      {(foot || (r.out && r.inv)) && (
        <div className="flex items-baseline justify-between gap-3 bg-[#faf6ee] px-3.5 py-2 text-[12px] text-[#6e6350]">
          <span className="min-w-0 truncate">{foot}</span>
          {r.out && r.inv ? (
            <span className="shrink-0">
              Inv. <span className="font-semibold tabular-nums text-[#241d12]">{r.inv}</span>
            </span>
          ) : null}
        </div>
      )}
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
    <div className="fixed inset-0 z-20 flex flex-col bg-[#f6f2ea] text-[#241d12]">
      <div className="bg-[#1c1710] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-white shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 active:bg-white/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Room sales</div>
            <div className="truncate text-[11px] text-white/60">
              {hotel ? `${hotel} · ` : ""}
              {niceDate(date)}
            </div>
          </div>
        </div>
        {rows && (
          <div className="mx-auto mt-3 grid max-w-xl grid-cols-3 rounded-2xl bg-white/[0.06] py-3 text-center ring-1 ring-white/10">
            {groups.map((g, i) => (
              <div key={g.key} className={`min-w-0 px-1 ${i ? "border-l border-white/10" : ""}`}>
                <div className="whitespace-nowrap font-semibold leading-none tabular-nums" style={figure}>
                  ₹{money(sum(g.list), 0)}
                </div>
                <div className="mt-1.5 flex items-center justify-center gap-1 text-[10px] font-medium text-white/65">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: SALE_KIND[g.key].dark }} aria-hidden />
                  <span className="truncate">
                    {g.key === "occ" ? "Occupied" : "Check out"} · {g.list.length}
                  </span>
                </div>
              </div>
            ))}
            <div className="min-w-0 border-l border-white/10 px-1">
              <div className="whitespace-nowrap font-semibold leading-none tabular-nums text-[#f3c063]" style={figure}>
                ₹{money(all, 0)}
              </div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-white/65">Total · with taxes</div>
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
                    <div className="grid gap-2.5 sm:grid-cols-2">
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
    <div className="fixed inset-0 z-20 flex flex-col bg-[#f6f2ea] text-[#241d12]">
      <div className="bg-[#1c1710] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-white shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 active:bg-white/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold">Occupancy list</div>
            <div className="truncate text-[11px] text-white/60">
              {hotel ? `${hotel} · ` : ""}as of {niceAsOf(asof) || "the last sync"}
            </div>
          </div>
        </div>
        <div className="mx-auto mt-3 max-w-xl overflow-hidden rounded-2xl bg-white/[0.06] ring-1 ring-white/10">
          <div className="grid grid-cols-[1fr_1fr_1.5fr] py-3 text-center">
            <div className="min-w-0 px-1">
              <div className="text-[21px] font-semibold leading-none tabular-nums">{occ.rooms.length}</div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-white/65">{occ.rooms.length === 1 ? "Room in house" : "Rooms in house"}</div>
            </div>
            <div className="min-w-0 border-l border-white/10 px-1">
              <div className="text-[21px] font-semibold leading-none tabular-nums">{occ.adults + occ.children}</div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-white/65">{occ.children ? `Pax · ${occ.children} ch` : "Pax"}</div>
            </div>
            <div className="min-w-0 border-l border-white/10 px-1">
              <div className="text-[21px] font-semibold leading-none tabular-nums text-[#f3c063]">₹{money(total, 0)}</div>
              <div className="mt-1.5 truncate text-[10px] font-medium text-white/65">Net tariff / night</div>
            </div>
          </div>
          {(anyGst || advTotal !== 0) && (
            <div className="grid grid-cols-2 border-t border-white/10 text-[11.5px]">
              <div className="flex items-baseline justify-between gap-2 px-3 py-2">
                <span className="text-white/60">GST / night</span>
                <span className="font-semibold tabular-nums text-white">{anyGst ? `₹${money(gstTotal, 0)}` : "—"}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-l border-white/10 px-3 py-2">
                <span className="text-white/60">Advance</span>
                <span className="font-semibold tabular-nums text-[#7fdc9a]">₹{money(advTotal, 0)}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+24px)]">
        <div className="mx-auto max-w-xl">
          {!occ.rooms.length && <p className="mt-10 text-center text-sm text-[#7a6f5c]">No rooms occupied.</p>}
          <ul className="mt-3 space-y-2.5">
            {occ.rooms.map((r) => (
              <li key={`${r.room}-${r.regd}`}>
                <button
                  type="button"
                  onClick={() => openFolio(r)}
                  aria-label={`Folio of room ${r.room.trim()}`}
                  className="block w-full overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 ring-black/[0.07] active:bg-[#fbf7ee]"
                >
                  <div className="flex items-start gap-3 px-3.5 pt-3">
                    <div className="grid h-11 min-w-12 shrink-0 place-items-center rounded-xl bg-[#1c1710] px-1.5 text-[15px] font-semibold tabular-nums text-[#f3c063]">{r.room.trim() || "—"}</div>
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-[14.5px] font-semibold leading-snug">{r.name || "—"}</div>
                      <div className={`mt-0.5 break-words text-[12px] leading-snug ${r.ref === "Direct" ? "text-[#8a7f6b]" : "font-medium text-[#8a5a0a]"}`}>{r.ref}</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-[15px] font-semibold leading-snug tabular-nums">{money(r.net)}</div>
                      <div className="mt-0.5 text-[10.5px] text-[#8a7f6b]">{r.disc > 0 ? (r.less ? `after ${r.disc}% disc.` : `less ${r.disc}% disc.`) : "per night"}</div>
                    </div>
                  </div>
                  <div className="mx-3.5 mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1.5 border-t border-black/[0.07] py-2.5">
                    <OccMeta label="Regd." value={r.regd || "—"} />
                    <OccMeta label="Pax" value={paxText(r.adults, r.children)} />
                    {r.plan ? <OccMeta label="Plan" value={r.plan} /> : null}
                    {r.arr ? <OccMeta label="Arrival" value={noYear(r.arr)} /> : null}
                    {r.dep ? <OccMeta label="Departure" value={`${noYear(r.dep)}${r.st === "D" ? " · today" : ""}`} mark={r.st === "D"} /> : null}
                  </div>
                  {(r.gst !== null || r.adv !== 0) && (
                    <div className="flex items-baseline justify-between gap-3 bg-[#faf6ee] px-3.5 py-2 text-[12px]">
                      <span className="min-w-0 truncate text-[#6e6350]">
                        {r.gst !== null ? (
                          <>
                            GST <span className="font-semibold tabular-nums text-[#241d12]">{money(r.gst)}</span>
                            {r.gstEst ? " (est.)" : ""}
                          </>
                        ) : (
                          ""
                        )}
                      </span>
                      {r.adv !== 0 && (
                        <span className="shrink-0 text-[#1f6d33]">
                          Advance <span className="font-semibold tabular-nums">{money(r.adv)}</span>
                        </span>
                      )}
                    </div>
                  )}
                </button>
              </li>
            ))}
          </ul>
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

/** "21/12/26 18:20" -> "21/12 18:20": the list has no room for the year (the folio shows it). */
function noYear(s: string) {
  return s.replace(/^(\d\d\/\d\d)\/\d\d(?:\d\d)?/, "$1");
}

/** One small label with its value, on a room of the Occupancy list. */
function OccMeta({ label, value, mark }: { label: string; value: string; mark?: boolean }) {
  return (
    <div className="min-w-0">
      <div className={`text-[9.5px] font-semibold uppercase tracking-[0.08em] ${mark ? "text-[#0e8f9d]" : "text-[#9a8f7b]"}`}>{label}</div>
      <div className={`mt-0.5 whitespace-nowrap text-[12.5px] leading-snug tabular-nums ${mark ? "font-semibold text-[#0b7783]" : "font-medium text-[#3a3226]"}`}>{value}</div>
    </div>
  );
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
    <div className="fixed inset-0 z-30 flex flex-col bg-[#f6f2ea] text-[#241d12]">
      <div className="bg-[#1c1710] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-white shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <button onClick={() => history.back()} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 active:bg-white/20">
            <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden>
              <path d="M8 2L4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="grid h-10 min-w-12 shrink-0 place-items-center rounded-xl bg-[#f3c063] px-2 text-[15px] font-semibold tabular-nums text-[#1c1710]">{r.room.trim() || "—"}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-semibold">{r.name || "—"}</div>
            <div className="truncate text-[11px] text-white/60">Folio · in house · as of {niceAsOf(asof) || "the last sync"}</div>
          </div>
        </div>
        {anyBill && (
          <div className="mx-auto mt-3 grid max-w-xl grid-cols-3 rounded-2xl bg-white/[0.06] py-3 text-center ring-1 ring-white/10">
            <div className="min-w-0 px-1">
              <div className="whitespace-nowrap font-semibold leading-none tabular-nums" style={figure}>{money(totDr)}</div>
              <div className="mt-1.5 text-[10px] font-medium text-white/65">Charges</div>
            </div>
            <div className="min-w-0 border-l border-white/10 px-1">
              <div className="whitespace-nowrap font-semibold leading-none tabular-nums text-[#7fdc9a]" style={figure}>{money(totCr)}</div>
              <div className="mt-1.5 text-[10px] font-medium text-white/65">Credit</div>
            </div>
            <div className="min-w-0 border-l border-white/10 px-1">
              <div className={`whitespace-nowrap font-semibold leading-none tabular-nums ${due > 0.005 ? "text-[#f3c063]" : "text-[#7fdc9a]"}`} style={figure}>{money(due)}</div>
              <div className="mt-1.5 text-[10px] font-medium text-white/65">Balance payable</div>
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
                {nights ? <span className="shrink-0 rounded-full bg-[#1c1710] px-2.5 py-1 text-[11px] font-semibold tabular-nums text-[#f3c063]">{nights}</span> : null}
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
                    <tr className="bg-[#1c1710] font-semibold text-white">
                      <td className="px-3 py-2.5 text-[11px] uppercase tracking-[0.08em] text-white/75">Total</td>
                      <td className="px-1 py-2.5 text-right">{money(totDr)}</td>
                      <td className="px-1 py-2.5 text-right text-[#7fdc9a]">{totCr ? money(totCr) : ""}</td>
                      <td className={`py-2.5 pl-1 pr-3 text-right ${due > 0.005 ? "text-[#f3c063]" : "text-[#7fdc9a]"}`}>{money(due)}</td>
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
              className={`rounded-md px-2.5 py-1 font-semibold ${metric === m.id ? "bg-[#1c1710] text-white" : "text-[#6b604d]"}`}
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
      <button type="submit" disabled={text.trim().length < 20} className="mt-3 h-12 w-full rounded-xl bg-[#ef9f27] text-[15px] font-semibold text-[#1c1710] active:bg-[#dd8f1c] disabled:opacity-50">
        {cta}
      </button>
    </form>
  );
}

function Setup({ onAdd }: { onAdd: (text: string) => string | null }) {
  return (
    <main className="min-h-dvh bg-[#1c1710] px-5 pb-10 pt-[calc(env(safe-area-inset-top)+36px)] text-white">
      <div className="mx-auto max-w-md">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon-192.png" alt="" width={64} height={64} className="rounded-2xl" />
        <h1 className="mt-5 text-[26px] font-semibold leading-tight">CHECKIN Owner</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-white/75">Sold rooms, collection and sales of your hotel, on your phone. The same figures as the Night Audit Summary report.</p>

        <div className="mt-7 rounded-2xl bg-[#f6f2ea] p-5 text-[#241d12]">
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
        <p className="mt-5 text-[12px] leading-relaxed text-white/50">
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
      <div className="max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl bg-[#f6f2ea] px-4 pb-[calc(env(safe-area-inset-bottom)+20px)] pt-4" onClick={(e) => e.stopPropagation()}>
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
        className="mt-6 h-11 w-full rounded-xl bg-[#1c1710] text-[14px] font-medium text-white active:opacity-90"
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
