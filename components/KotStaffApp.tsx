"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import KotAppStart, { KOT_LAST, KotInstallHint } from "@/components/KotAppStart";

/**
 * Mobile KOT (room and table orders) from the staff's phone: the page behind https://checkin.co.in/kot/<CODE>#s=<staff key>.
 * A waiter picks an occupied room, picks food items and sends the order; the hotel's checkin.exe
 * takes it from the relay (lib/kot-relay.ts), saves it as a KOT, prints it in the kitchen and
 * answers with the KOT number, which is shown here.
 *
 * What the phone keeps (localStorage, per hotel code): the staff key, who the waiter is, the last
 * outlet, the last 30 orders sent from this phone (room number, number of items, KOT number), the KOT numbers sent in the last
 * 24 hours (to show how they stand in the kitchen) and whether the delay tone is on.
 * The hotel's state (menu, occupied rooms WITH guest names) is held in memory only and is gone
 * when the page is closed.
 */

const SKEY_RE = /^[A-HJ-NP-Z2-9]{16}$/;
const ID_RE = /^[A-Za-z0-9]{1,8}$/;
const MAX_ITEM_ROWS = 150; // rows drawn at one time; the menu can have thousands
const MAX_ROOM_TILES = 240;
const MAX_BTC_ROWS = 40; // accounts shown at once in the B.T.C. picker; the search finds the rest
const MAX_LINES = 40;
const RECENT_MAX = 30;
const RECENT_MS = 12 * 60 * 60 * 1000;
const STATE_EVERY_MS = 20_000;
const STATUS_EVERY_MS = 2_000;
const REQ_EVERY_MS = 5_000; // guests' orders from a table's QR, waiting for a waiter
const TICK_MS = 10_000; // how often "how long has it been waiting" is counted again
const MINE_MAX = 300; // KOTs remembered as sent from this phone
const MINE_MS = 24 * 60 * 60 * 1000;

type Named = { c: string; n: string };
type Item = { o: string; c: string; n: string; r: number; g: string; s: string };
/** amt / kots: the room's running order (KOTs not billed yet) as the hotel sends it; 0 when none or when its program is older. */
type Room = { no: string; name: string; pax: string; amt: number; kots: number };
/**
 * f = what the outlet's KOT screen allows: R room, T table, P asks persons at a table, Q persons compulsory, B table bill from the phone,
 * S bill settlement from the phone, X transaction id + RRN compulsory in a settlement, A a settlement may be a part payment,
 * C a settlement may be Room Credit (the bill goes to an occupied room's account),
 * D a settlement may be B.T.C. (the bill goes to a company's / client's account from state.btc),
 * E a bill made from the phone may carry a discount % (up to state.dmax), L a settlement may give an allowance (up to state.amax),
 * G a bill made from the phone may carry the guest's mobile number and name, N that mobile number is compulsory on a bill,
 * U guests may ask for an order from the QR printed for a table: the phone lists those requests and a waiter accepts or declines them,
 * J a direct bill outlet (a counter that bills without tables; with B): items can be sent with no table and the hotel computer
 *   takes a free table itself, saves the KOT and makes the bill at once.
 */
type Outlet = Named & { f: string };
/** A table of one outlet (o). st: 0 free, 1 a KOT is running, 2 bill made and not settled (no KOT till then). amt: its KOTs / bill so far. */
type Tbl = { o: string; no: string; st: number; amt: number };
type Kot = { o: string; t: string; no: string; amt: number; tm: string; it: string };
/**
 * A KOT the kitchen has not released yet, as the hotel's kitchen display (KOTHNK) lists it. k: "T" table / "R" room, p: its number,
 * tm: the KOT's time "HH:MM" on the hotel computer's clock, it: its lines ("2 TEA", "1 TOAST (butter)").
 * ids: the hotel's id of each line, dn: that line was delivered already - both empty where the hotel's program does not take
 * "delivered" from a phone.
 */
type Pend = { o: string; k: string; p: string; no: string; tm: string; it: string[]; ids: string[]; dn: boolean[] };
/** A KOT sent from this phone: "<outlet>\n<KOT no>", and when. */
type Mine = { k: string; at: number };
/** A steward of one outlet (o). The hotel lists them only for outlets where a steward is compulsory. */
type Waiter = Named & { o: string };
/** A payment mode a bill can be settled in from the phone. k: "1" cash, "3" card, "6" bank transfer (or the hotel's own mode), "7" e-wallet. */
type Pay = { k: string; c: string; n: string };
/** An account a bill can be billed to (B.T.C.): its code as the hotel sent it, and its name. */
type Btc = { c: string; n: string };
type Menu = {
  hotel: string; outlets: Outlet[]; groups: Named[]; items: Item[]; rooms: Room[]; waiters: Waiter[]; tables: Tbl[]; pay: Pay[]; btc: Btc[]; hc: Btc[]; kots: Kot[];
  dmax: number; // highest discount % a phone may put on a bill (0 = none)
  amax: number; // highest allowance (Rs.) a phone may give in a settlement (0 = none)
  pend: Pend[] | null; // the KOTs waiting in the kitchen; null = this hotel's program does not send them
  dly: [number, number]; // minutes after which a KOT is "delayed", and minutes after that for "repeat delay" (0 = no delay time set)
};

/** A guest's order from a table's QR that no waiter has answered yet. at = when it was asked, on this phone's clock. */
type GReq = { id: string; o: string; t: string; items: { c: string; q: number }[]; note: string; at: number };

type OrderBody = {
  cid: string;
  outlet: string;
  room?: string; // a room order
  table?: string; // or a table order
  pax?: string; // persons at the table
  bill?: boolean; // true = make the table's bill (no items)
  direct?: boolean; // true = a direct bill: the items with no room and no table; the hotel computer makes the KOT and the bill at once
  settle?: boolean; // true = take the payment of the table's bill (no items)
  pm?: string; // settle: the payment mode's kind and code, as the hotel listed them
  pc?: string;
  txn?: string; // settle: transaction id / RRN no. of a card, bank or wallet payment
  rrn?: string;
  amt?: string; // settle: the amount due as this phone showed it
  recv?: string; // settle: the amount taken now, when it is a part payment ("" = all of it)
  croom?: string; // settle by Room Credit (pm "5"): the room whose account takes the bill; a table's complimentary KOT: the room it is for
  compl?: boolean; // a KOT: true = complimentary (not billed)
  hc?: string; // a table's KOT: House Consumption (staff / owner food, not billed) in this name's code
  shift?: boolean; // not a KOT: move this running table to the free table "to"
  to?: string;
  kot?: string; // with shift: only this KOT of the table goes (to a free or a running table). With deliver: the KOT delivered
  deliver?: boolean; // not a KOT: the food of the waiting KOT "kot" was delivered (order clearance)
  lines?: string[]; // deliver: the ids of the lines delivered; none = all that is left of the KOT
  chq?: string; // settle by Cheque / DD (pm "2"): its number
  disc?: string; // bill: the discount % to put on it ("" = none)
  gphone?: string; // bill: the guest's mobile number (10 digits; "" = none). Never kept on the phone
  gname?: string; // bill: the guest's name ("" = none)
  rates?: { c: string; r: string }[]; // bill / direct bill: the rates typed here for items that have no rate in the outlet
  allow?: string; // settle: the allowance (Rs.) given in this settlement ("" = none)
  req?: string; // a table's KOT that answers a guest's request from the table's QR: the request's id
  waiter: string;
  by: string;
  items: { c: string; q: number; m: string }[];
  note: string;
};

/** send = being posted, wait = with the server, neterr = the post did not get through. */
type RecSt = "send" | "wait" | "done" | "fail" | "lost" | "neterr";
type Rec = {
  cid: string; id: string; at: number; room: string; tbl?: string; n: number; st: RecSt; kot: string; msg: string;
  bill?: boolean; amt?: string; body?: OrderBody;
  dir?: boolean; // a direct bill (items + bill in one, no table chosen)
  dtb?: string; // a direct bill: the table the hotel computer put it on, while its bill is to be settled (or its KOT is left without a bill)
  o?: string; // the outlet it was sent to
  stl?: boolean; pmn?: string; // a settlement, and the payment mode's name
  bal?: string; // a part payment: what stays due on the bill after it
  cmp?: string; // a complimentary KOT: "Room 101" it is for (a table's), or "yes" (a room's own)
  hcn?: string; // a House Consumption KOT: the name it was made in
  sft?: string; // a table shift: the table it went to
  sk?: string; // a shift of one KOT: its number. A delivery: the KOT delivered
  dlv?: string; // a delivery (order clearance): "all" = the whole KOT, or how many of its lines ("2")
  rt?: NoRate[]; // a bill the hotel computer refused for items that have no rate: those items, to type their rates
};

/** An item of a bill that has no rate in the outlet: its code, name and quantity. */
type NoRate = { c: string; n: string; q: string };

/** "Cash", "Card VISA", "e-Wallet Paytm" ... */
/** A room with KOTs that are not billed yet. */
function roomRuns(r: Room): boolean {
  return r.amt > 0 || r.kots > 0;
}

function payLabel(p: Pay): string {
  return p.k === "3" ? `Card ${p.n}` : p.k === "7" ? `e-Wallet ${p.n}` : p.k === "2" ? "Cheque / DD" : p.n;
}

/** "Room 101" or "Table 5" of a sent order. */
function whereOf(r: { room: string; tbl?: string; dir?: boolean }): string {
  return r.dir ? "Direct bill" : r.tbl ? `Table ${r.tbl}` : `Room ${r.room}`;
}

/** What stands in for the table of a direct bill: the hotel computer chooses the real one. */
const DIR_TBL = { o: "", no: "", st: 0, amt: 0 };

type Line = { q: number; m: string };
type View = "room" | "items" | "review" | "bill" | "shift" | "settle" | "sent" | "recent" | "status" | "who" | "reqs";

/* ------------------------------------------------------------------ helpers */

function lsGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function lsSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode: it then lives for this visit only */
  }
}
function lsDel(k: string) {
  try {
    localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}
function lsJson<T>(k: string): T | null {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

function rowsOf(v: unknown): unknown[][] {
  return Array.isArray(v) ? (v.filter((e) => Array.isArray(e)) as unknown[][]) : [];
}

/** The state as the hotel sends it (lists of lists) -> what the page works with. */
function toMenu(raw: unknown): Menu {
  const s = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const named = (k: string): Named[] =>
    rowsOf(s[k])
      .map((e) => ({ c: str(e[0]), n: str(e[1]) }))
      .filter((x) => x.c);
  return {
    hotel: str(s.hotel),
    outlets: rowsOf(s.outlets)
      .map((e) => ({ c: str(e[0]), n: str(e[1]), f: str(e[2]).toUpperCase() || "R" }))
      .filter((x) => x.c),
    tables: rowsOf(s.tables)
      .map((e) => ({ o: str(e[0]), no: str(e[1]).toUpperCase(), st: Number(e[2]) || 0, amt: Number(e[3]) || 0 }))
      .filter((x) => x.o && x.no),
    // the running KOTs of tables: one of them may be shifted to another table
    kots: rowsOf(s.kots)
      .map((e) => ({ o: str(e[0]), t: str(e[1]).toUpperCase(), no: str(e[2]).toUpperCase(), amt: Number(e[3]) || 0, tm: str(e[4]), it: str(e[5]) }))
      .filter((x) => x.o && x.t && x.no),
    pay: rowsOf(s.pay)
      .map((e) => ({ k: str(e[0]), c: str(e[1]).toUpperCase(), n: str(e[2]) }))
      .filter((x) => /^[12367]$/.test(x.k) && x.n),
    dmax: typeof s.dmax === "number" && s.dmax > 0 ? s.dmax : 0,
    amax: typeof s.amax === "number" && s.amax > 0 ? s.amax : 0,
    // the KOTs waiting in the kitchen (the list is there, even empty, only when the hotel's program sends it)
    pend: Array.isArray(s.pend)
      ? rowsOf(s.pend)
          .map((e) => {
            const it = str(e[5]).split("|").map((x) => x.trim()).filter(Boolean);
            // the id of each line, "d" after it once it was delivered: used only when it fits the lines one to one
            const raw = str(e[6]).split("|").map((x) => x.trim());
            const fits = raw.length === it.length && raw.every((x) => /^[1-9][0-9]{0,8}d?$/.test(x));
            return {
              o: str(e[0]), k: str(e[1]).toUpperCase() === "R" ? "R" : "T", p: str(e[2]).toUpperCase(), no: kotNo(str(e[3])), tm: str(e[4]), it,
              ids: fits ? raw.map((x) => x.replace("d", "")) : [], dn: fits ? raw.map((x) => x.endsWith("d")) : [],
            };
          })
          .filter((x) => x.o && x.p && x.no)
      : null,
    dly: Array.isArray(s.dly) ? [Math.max(0, Number(s.dly[0]) || 0), Math.max(0, Number(s.dly[1]) || 0)] : [0, 0],
    btc: rowsOf(s.btc)
      .map((e) => ({ c: str(e[0]).toUpperCase(), n: str(e[1]) }))
      .filter((x) => /^[0-9A-F]{4}$/.test(x.c) && x.n),
    // the names (staff / owner) a House Consumption KOT may be made in
    hc: rowsOf(s.hc)
      .map((e) => ({ c: str(e[0]).toUpperCase(), n: str(e[1]) }))
      .filter((x) => /^[0-9A-F]{4}$/.test(x.c) && x.n),
    groups: named("groups"),
    waiters: rowsOf(s.waiters)
      .map((e) => ({ c: str(e[0]), n: str(e[1]), o: str(e[2]) }))
      .filter((x) => x.c && x.n),
    items: rowsOf(s.items)
      .map((e) => {
        const n = str(e[2]);
        return { o: str(e[0]), c: str(e[1]), n, r: Number(e[3]) || 0, g: str(e[4]), s: n.toLowerCase() };
      })
      .filter((x) => x.o && x.c),
    rooms: rowsOf(s.rooms)
      .map((e) => ({ no: str(e[0]), name: str(e[1]), pax: str(e[2]), amt: Math.max(0, Number(e[3]) || 0), kots: Math.max(0, Number(e[4]) || 0) }))
      .filter((x) => x.no),
  };
}

/** A KOT number as both sides write it: trimmed, capitals, a plain number without leading zeros. */
function kotNo(v: string): string {
  const s = v.trim().toUpperCase();
  return /^[0-9]+$/.test(s) ? String(Number(s)) : s;
}

/** Minutes -> "0:07", "1:25" (as the kitchen display writes it). */
function hhmm(min: number): string {
  const m = Math.max(0, Math.floor(min));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * How a waiting KOT stands, as the hotel's kitchen display colours it: 0 fresh, 1 getting on, 2 "Order Delay", 3 "Repeat Delay".
 * d = the hotel's "Delay order in Minute", r = its "Repeat Delay order"; d = 0 means no delay time is set.
 */
function bandOf(min: number, d: number, r: number): number {
  if (d <= 0) return 1;
  if (min > d + r) return 3;
  if (min > d) return 2;
  return min <= d * 0.5 ? 0 : 1;
}

type Tone = { ctx: AudioContext | null; wait: number };

/**
 * The alarm's service worker belongs to /kot, not to the whole site: Android's Chrome gives a notification to the
 * installed app that opens the worker's address. The Staff KOT app opens only /kot, so with "/" the alarm went to
 * Chrome (or to an installed "Checkin" site app) and the Staff KOT app's own alarm sound was never played.
 */
const PUSH_SCOPE = "/kot";

/** Loud beeps: four for "Order Delay" (level 2), six higher ones for "Repeat Delay" (level 3). False when the phone would not play. */
function playTone(t: Tone, level: number): boolean {
  const ctx = t.ctx;
  if (!ctx || ctx.state !== "running") return false;
  try {
    const n = level >= 3 ? 6 : 4;
    const hz = level >= 3 ? 1175 : 880;
    const t0 = ctx.currentTime + 0.05;
    for (let i = 0; i < n; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "square";
      o.frequency.value = hz;
      const a = t0 + i * 0.32;
      g.gain.setValueAtTime(0.0001, a);
      g.gain.exponentialRampToValueAtTime(0.9, a + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, a + 0.22);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(a);
      o.stop(a + 0.24);
    }
    return true;
  } catch {
    return false;
  }
}

function money(n: number): string {
  return "Rs. " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** English letters, digits and signs only (the hotel's program is text-mode); no quotes. */
function asciiText(v: string, max: number): string {
  return v
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/["\\]/g, "")
    .replace(/^ +/, "")
    .slice(0, max);
}

function newCid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** What became of the last notification sent to this phone: r = Firebase's answer, ack = the phone's own (null = none). */
type PushLast = { what: string; at: number; r: string; why: string; ack: boolean | null; ackAt: number; err: string; now: number };

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const BTN_GOLD =
  "block w-full rounded-xl bg-[#ef9f27] px-4 py-3.5 text-center text-[17px] font-semibold text-[#2b1d0e] shadow-sm active:bg-[#d98c1a] disabled:opacity-50";
const BTN_PLAIN =
  "block w-full rounded-xl border border-[#d9cdb8] bg-white px-4 py-3 text-center text-base font-semibold text-[#241d12] active:bg-[#fbf3e0] disabled:opacity-50";
const INPUT =
  "block h-12 w-full rounded-xl border border-[#d9cdb8] bg-white px-4 text-[17px] text-[#241d12] outline-none placeholder:text-[#a2977f] focus:border-[#e39a1b] focus:ring-2 focus:ring-[#f3d49a]";
const CARD = "rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5";

/* ------------------------------------------------------------------ the page */

export default function KotStaffApp({ code }: { code: string }) {
  const K = `ckkot:${code}`;

  const [ready, setReady] = useState(false);
  const [skey, setSkey] = useState("");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [noState, setNoState] = useState(false); // the server holds nothing from the hotel
  const [online, setOnline] = useState(false); // the hotel computer polled lately
  const [net, setNet] = useState(true); // this phone reached the server last time
  const [me, setMe] = useState<Named | null>(null);
  const [view, setView] = useState<View>("room");
  const [room, setRoom] = useState("");
  const [mode, setMode] = useState<"room" | "table">("room"); // what step 1 lists
  const [table, setTable] = useState(""); // table number, in the outlet in use
  const [direct, setDirect] = useState(false); // a direct bill is being made: no table is chosen (outlet flag J)
  const [pax, setPax] = useState("");
  // settling a bill: the payment mode chosen (kind + code), transaction id, RRN no.
  const [payKey, setPayKey] = useState("");
  const [txn, setTxn] = useState("");
  const [rrn, setRrn] = useState("");
  const [chq, setChq] = useState(""); // Cheque / DD (pay kind "2"): its number
  // a discount % on the bill being made / an allowance (Rs.) in the settlement, where the hotel lets a phone give one
  const [discOn, setDiscOn] = useState(false);
  const [disc, setDisc] = useState("");
  // the guest's mobile number and name on the bill being made, where the hotel takes them from a phone (kept in memory only)
  const [gPhone, setGPhone] = useState("");
  const [gName, setGName] = useState("");
  const [alwOn, setAlwOn] = useState(false);
  const [alw, setAlw] = useState("");
  // the amount the hotel said is really due on a table's bill, when it refused a settlement for another amount
  const [dueFix, setDueFix] = useState<{ o: string; no: string; amt: number } | null>(null);
  // a part payment: the cashier's "Amount Received" smaller than the amount due
  const [partOn, setPartOn] = useState(false);
  const [part, setPart] = useState("");
  // Room Credit (payKey "5"): the occupied room whose account takes the bill
  const [crRoom, setCrRoom] = useState("");
  const [crQ, setCrQ] = useState("");
  // a complimentary KOT: asked for on Review; a table's needs the occupied room it is for
  const [cmpOn, setCmpOn] = useState(false);
  const [cmpRoom, setCmpRoom] = useState("");
  const [cmpQ, setCmpQ] = useState("");
  // a House Consumption KOT (a table's): asked for on Review, in a name of the hotel's list
  const [hcOn, setHcOn] = useState(false);
  const [hcCode, setHcCode] = useState("");
  const [hcQ, setHcQ] = useState("");
  // a table shift: the free table the running table goes to
  const [sftTo, setSftTo] = useState("");
  const [sftMode, setSftMode] = useState<"table" | "kot">("table"); // the whole table, or one KOT of it
  const [sftKot, setSftKot] = useState("");
  // B.T.C. (payKey "4"): the account the bill is billed to
  const [btcCode, setBtcCode] = useState("");
  const [btcQ, setBtcQ] = useState("");
  const [outlet, setOutlet] = useState("");
  const [cart, setCart] = useState<Record<string, Line>>({}); // item code -> line, for the outlet in use
  const [note, setNote] = useState("");
  const [recent, setRecent] = useState<Rec[]>([]);
  const [activeCid, setActiveCid] = useState("");
  const [notice, setNotice] = useState("");

  const [roomQ, setRoomQ] = useState("");
  const [itemQ, setItemQ] = useState("");
  const [grp, setGrp] = useState(""); // "" = all, "*" = chosen, else a group code
  const [noteFor, setNoteFor] = useState(""); // item code whose remark is being typed
  const [whoQ, setWhoQ] = useState("");
  const [whoName, setWhoName] = useState("");
  const [whoOutlet, setWhoOutlet] = useState(""); // "who are you" asked for this outlet's steward list

  const hashRef = useRef("");
  const recentRef = useRef<Rec[]>([]);
  const stateBusy = useRef(false);
  const statusBusy = useRef(false);
  const tryRef = useRef<{ sig: string; cid: string } | null>(null); // the order not yet answered
  // the last bill / direct bill as it was sent: sent again with the rates when the hotel computer asks for them.
  // Kept in memory only (it may carry the guest's mobile number).
  const [rateBase, setRateBase] = useState<{ cid: string; base: Omit<OrderBody, "cid"> } | null>(null);
  const [rateIn, setRateIn] = useState<Record<string, string>>({}); // item code -> the rate typed for it

  // the KOTs waiting in the kitchen ("Status"): which of them this phone sent, the hotel computer's clock, the delay tone
  const [mine, setMine] = useState<Mine[]>([]);
  const [tick, setTick] = useState(0);
  const [stAll, setStAll] = useState(false); // Status lists every waiting KOT, not only this phone's
  const [dlvKey, setDlvKey] = useState(""); // Status: the KOT whose lines are open to be ticked as delivered
  const [dlvSel, setDlvSel] = useState<string[]>([]); // the lines ticked in it
  const dlvWatch = useRef<Set<string>>(new Set()); // deliveries sent from this screen whose answer is still to be told
  const [snd, setSnd] = useState(true);
  // the delay alarm as a notification while the app is closed: off, on, busy (asking), blocked in the phone, none = this browser cannot
  const [push, setPush] = useState<"off" | "on" | "busy" | "blocked" | "none">("off");
  const [pushMsg, setPushMsg] = useState("");
  const [pushInfo, setPushInfo] = useState(""); // what "Send a test notification" answered
  const [pushLast, setPushLast] = useState<PushLast | null>(null);
  const devRef = useRef(""); // this phone's id (made once, kept on the phone)
  const pushRef = useRef(false); // on: orders carry the phone's id and the server may notify it
  const pushAt = useRef(0);
  const sndRef = useRef(true);
  const clkRef = useRef<{ sec: number; at: number } | null>(null); // the hotel's clock (seconds of its day) at a moment of this phone's
  const toneRef = useRef<Tone>({ ctx: null, wait: 0 });
  const toldRef = useRef<Record<string, number>>({}); // KOT -> the delay level a tone was already given for
  // guests' orders from a table's QR: the ones waiting, and the one this phone opened to send on
  const [reqs, setReqs] = useState<GReq[]>([]);
  const [req, setReq] = useState<{ id: string; o: string; t: string } | null>(null);
  const reqSeen = useRef<Set<string>>(new Set());
  const reqBusy = useRef(false);

  /* ---- start: the staff key from the "#" part, then what this phone remembers ---- */
  useEffect(() => {
    if (!code) {
      setReady(true);
      return;
    }
    /** Takes "#s=<staff key>" out of the address bar and keeps the key on this phone. */
    const takeKey = (): string => {
      const m = /(?:^|[#&])s=([A-Za-z0-9]+)/.exec(window.location.hash);
      if (!m) return "";
      // the key must not stay in the address bar (screenshots, shared links)
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      const got = m[1].toUpperCase();
      if (!SKEY_RE.test(got)) return "";
      lsSet(K, got);
      lsSet(KOT_LAST, code); // the Staff KOT app (/kot) opens this hotel next time
      return got;
    };
    // the staff QR scanned while this page is already open changes only the "#" part: no reload
    const onHash = () => {
      const got = takeKey();
      if (got) setSkey(got);
    };
    window.addEventListener("hashchange", onHash);

    const k = takeKey() || (lsGet(K) ?? "");
    setSkey(SKEY_RE.test(k) ? k : "");
    if (SKEY_RE.test(k)) lsSet(KOT_LAST, code);

    const who = lsJson<Named>(K + ":me");
    if (who && typeof who.n === "string" && who.n && typeof who.c === "string") setMe({ c: who.c, n: who.n });
    setOutlet(lsGet(K + ":outlet") ?? "");
    if (lsGet(K + ":mode") === "table") setMode("table");

    const now = Date.now();
    const old = lsJson<Rec[]>(K + ":recent");
    if (Array.isArray(old)) {
      setRecent(
        old
          .filter((r) => r && typeof r.cid === "string" && typeof r.at === "number" && now - r.at < RECENT_MS)
          // a post that was cut off by closing the page: nobody knows whether it arrived
          .map((r) => (r.st === "send" ? { ...r, st: "neterr" as RecSt } : r))
          .slice(0, RECENT_MAX)
      );
    }
    const mineOld = lsJson<Mine[]>(K + ":mine");
    if (Array.isArray(mineOld)) {
      setMine(mineOld.filter((m) => m && typeof m.k === "string" && typeof m.at === "number" && now - m.at < MINE_MS).slice(0, MINE_MAX));
    }
    const told = lsJson<Record<string, number>>(K + ":told");
    if (told && typeof told === "object" && !Array.isArray(told)) toldRef.current = told;
    if (lsGet(K + ":snd") === "off") {
      setSnd(false);
      sndRef.current = false;
    }
    // this phone's id (for the delay alarm as a notification): made once, the same for every hotel
    let dev = lsGet("ckkot:dev") ?? "";
    if (!/^[A-Za-z0-9]{16,32}$/.test(dev)) {
      const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
      const rnd = new Uint8Array(24);
      crypto.getRandomValues(rnd);
      dev = Array.from(rnd, (b) => abc[b % abc.length]).join("");
      lsSet("ckkot:dev", dev);
    }
    devRef.current = dev;
    if (typeof Notification === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      setPush("none");
    } else if (Notification.permission === "denied") {
      setPush("blocked");
    } else if (lsGet(K + ":push") === "on" && Notification.permission === "granted" && sndRef.current) {
      pushRef.current = true; // the first state poll finds out whether the server still holds the token
      setPush("on");
    }
    setReady(true);
    return () => window.removeEventListener("hashchange", onHash);
  }, [code, K]);

  useEffect(() => {
    recentRef.current = recent;
    // a guest's mobile number / name on a bill not yet answered stays in memory only: it is never written to the phone's storage
    if (ready && code) {
      lsSet(
        K + ":recent",
        JSON.stringify(recent.map((r) => (r.body && (r.body.gphone || r.body.gname) ? { ...r, body: { ...r.body, gphone: undefined, gname: undefined } } : r)))
      );
    }
  }, [recent, ready, code, K]);

  const forgetKey = useCallback(() => {
    lsDel(K);
    if (lsGet(KOT_LAST) === code) lsDel(KOT_LAST);
    hashRef.current = "";
    setSkey("");
    setMenu(null);
  }, [K, code]);

  const call = useCallback(
    async (path: string, body?: string) => {
      const headers: Record<string, string> = { "X-Staff-Key": skey };
      if (pushRef.current && devRef.current) headers["X-Dev"] = devRef.current; // "this phone's app is open"
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const res = await fetch(`/api/kot/${code}/${path}`, { method: body === undefined ? "GET" : "POST", headers, body, cache: "no-store" });
      const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.status === 403) forgetKey(); // wrong key: back to the "scan the staff QR" screen
      return { status: res.status, ok: res.ok && j?.ok === true, j };
    },
    [code, skey, forgetKey]
  );

  /*
   * ---- the delay alarm while the app is closed: the phone lets this site send it notifications ----
   * ask = the waiter pressed "Turn on" (the phone may show its Allow box). Without it this only gives the server the
   * phone's token again, e.g. after the server was restarted (the server keeps tokens in memory only).
   */
  const pushRegister = useCallback(
    async (ask: boolean) => {
      if (!devRef.current || typeof Notification === "undefined") return;
      if (!ask && (Notification.permission !== "granted" || Date.now() - pushAt.current < 60_000)) return;
      pushAt.current = Date.now();
      if (ask) {
        setPush("busy");
        setPushMsg("");
      }
      try {
        const fb = await import("@/lib/firebase-client");
        const token = await fb.requestPushToken(PUSH_SCOPE);
        const r = await call("push", JSON.stringify({ dev: devRef.current, token }));
        if (!r.ok) throw new Error(str(r.j?.error) || "This phone could not be registered. Try again.");
        pushRef.current = true;
        lsSet(K + ":push", "on");
        lsSet(K + ":pushScope", PUSH_SCOPE);
        setPush("on");
        setPushMsg("");
      } catch (e) {
        if (!ask) {
          // tried again at a later state poll; said meanwhile, because the alarm cannot reach this phone until it works
          setPushMsg(
            `The server does not have this phone's notification address now${e instanceof Error && e.message ? " (" + e.message + ")" : ""}. ` +
              "It is tried again every minute. If this stays, turn the alarm off and on."
          );
          return;
        }
        pushRef.current = false;
        setPush(Notification.permission === "denied" ? "blocked" : "off");
        setPushMsg(e instanceof Error && e.message ? e.message : "Notifications could not be turned on.");
      }
    },
    [call, K]
  );

  /** A test notification to this phone in 10 seconds: the waiter closes the app and sees whether it comes, with sound. */
  const pushTest = useCallback(async () => {
    setPushInfo("");
    setPushMsg("");
    try {
      const r = await call("push", JSON.stringify({ dev: devRef.current, test: true }));
      if (r.ok) setPushInfo("Close the app now. A test notification comes in 10 seconds.");
      else setPushMsg(str(r.j?.error) || "The test could not be sent. Try again.");
    } catch {
      setPushMsg("No connection: the test could not be sent.");
    }
  }, [call]);

  /** What became of the last notification the server sent to this phone (shown under the switch). */
  const pushLastLoad = useCallback(async () => {
    if (!pushRef.current || !devRef.current) return;
    try {
      const r = await call("push", JSON.stringify({ dev: devRef.current, last: true }));
      const l = r.ok ? (r.j?.last as PushLast | null | undefined) : undefined;
      if (l === undefined) return;
      setPushLast(l && typeof l.at === "number" && typeof l.now === "number" ? l : null);
      if (l) setPushInfo(""); // the result line takes over from "close the app now"
    } catch {
      /* asked again when the tab is looked at next */
    }
  }, [call]);

  // asked when the Status tab is opened, when the app comes back on the screen, and twice while it is open
  // (a test takes 10 seconds, the phone's answer a little longer)
  useEffect(() => {
    if (view !== "status" || push !== "on" || !skey) return;
    const ask = () => {
      if (!document.hidden) void pushLastLoad();
    };
    ask();
    const t = setInterval(ask, 15_000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [view, push, skey, pushLastLoad]);

  // a newer service worker (it shows the alarm and tells the server so) is fetched now, not at some later visit
  useEffect(() => {
    if (push !== "on" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .getRegistration(PUSH_SCOPE)
      .then((r) => r?.update())
      .catch(() => {});
  }, [push]);

  const pushOff = useCallback(async () => {
    const was = pushRef.current;
    pushRef.current = false;
    lsSet(K + ":push", "off");
    setPush((p) => (p === "none" || p === "blocked" ? p : "off"));
    setPushMsg("");
    if (!was || !devRef.current) return;
    try {
      await call("push", JSON.stringify({ dev: devRef.current, off: true }));
    } catch {
      /* the server forgets it by itself when the phone is not heard of */
    }
  }, [call, K]);

  /* ---- the hotel's state: now, every 20 s and when the page is looked at again ---- */
  const loadState = useCallback(async () => {
    if (!skey || stateBusy.current) return;
    stateBusy.current = true;
    try {
      const h = hashRef.current;
      const r = await call("state" + (h ? `?h=${h}` : ""));
      if (!r.ok || !r.j) return;
      setNet(true);
      setOnline(r.j.online === true);
      // the server does not hold this phone's notification token (it was restarted): give it again
      // also once for a phone that was registered before the alarm had its own scope (see PUSH_SCOPE)
      if (pushRef.current && (r.j.push === false || lsGet(K + ":pushScope") !== PUSH_SCOPE)) void pushRegister(false);
      // the hotel computer's clock: "how long has this KOT been waiting" is counted on it, as its kitchen display does
      const clk = Number(r.j.clk);
      if (Number.isFinite(clk) && clk >= 0) clkRef.current = { sec: clk, at: Date.now() };
      if (!("state" in r.j)) {
        setNoState(false); // unchanged
      } else if (typeof r.j.state === "object" && r.j.state !== null) {
        hashRef.current = str(r.j.hash);
        setMenu(toMenu(r.j.state));
        setNoState(false);
      } else {
        setNoState(true); // the server was restarted: what this page has is kept until the hotel sends again
      }
    } catch {
      setNet(false);
    } finally {
      stateBusy.current = false;
    }
  }, [skey, call]);

  /* ---- what became of the orders that are with the server ---- */
  const pollStatus = useCallback(async () => {
    if (!skey || statusBusy.current) return;
    const ids = recentRef.current
      .filter((r) => r.st === "wait" && r.id)
      .map((r) => r.id)
      .slice(0, 30);
    if (!ids.length) return;
    statusBusy.current = true;
    try {
      const r = await call("status?ids=" + ids.join(","));
      if (!r.ok || !r.j) return;
      setNet(true);
      setOnline(r.j.online === true);
      const got = new Map<string, { st: string; kot: string; msg: string; amt: string; tbl: string; rt: NoRate[] }>();
      for (const o of Array.isArray(r.j.orders) ? (r.j.orders as Record<string, unknown>[]) : []) {
        if (!o || typeof o.id !== "string" || o.st === "wait") continue;
        // a bill refused for items without a rate: the hotel computer lists them
        const rt = (Array.isArray(o.rate) ? (o.rate as Record<string, unknown>[]) : [])
          .map((x) => ({ c: str(x?.c), n: str(x?.n), q: Number(str(x?.q)) > 0 ? String(Number(str(x?.q))) : "" }))
          .filter((x) => ID_RE.test(x.c))
          .slice(0, 20);
        got.set(o.id, { st: str(o.st), kot: str(o.kot), msg: str(o.msg), amt: str(o.amt), tbl: str(o.tbl), rt });
      }
      if (got.size === 0) return;
      // the hotel sends its tables and its kitchen list again right after an order: fetch them soon, not at the next round
      for (const ms of [2500, 8000]) setTimeout(() => void loadState(), ms);
      setRecent((list) =>
        list.map((x) => {
          const o = x.st === "wait" ? got.get(x.id) : undefined;
          if (!o) return x;
          if (o.st === "done" || o.st === "fail") return { ...x, st: o.st, kot: o.kot, msg: o.msg, amt: o.amt || undefined, dtb: x.dir && o.tbl ? o.tbl : undefined, body: undefined, rt: o.st === "fail" && o.rt.length > 0 ? o.rt : undefined };
          return { ...x, st: "lost" }; // the server does not know it any more: it can be sent again
        })
      );
    } catch {
      setNet(false);
    } finally {
      statusBusy.current = false;
    }
  }, [skey, call, loadState]);

  useEffect(() => {
    if (!skey) return;
    void loadState();
    const t = setInterval(() => {
      if (!document.hidden) void loadState();
    }, STATE_EVERY_MS);
    const seen = () => {
      if (document.hidden) return;
      void loadState();
      void pollStatus();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [skey, loadState, pollStatus]);

  const waiting = recent.some((r) => r.st === "wait");
  useEffect(() => {
    if (!waiting || !skey) return;
    const first = setTimeout(() => void pollStatus(), 700);
    const t = setInterval(() => {
      if (!document.hidden) void pollStatus();
    }, STATUS_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [waiting, skey, pollStatus]);

  /* ---- sending ---- */
  const post = useCallback(
    async (body: OrderBody) => {
      const cid = body.cid;
      const patch = (p: Partial<Rec>) => setRecent((list) => list.map((r) => (r.cid === cid ? { ...r, ...p } : r)));
      setRecent((list) => {
        const old = list.find((r) => r.cid === cid);
        const rec: Rec = {
          cid, id: old?.id ?? "", at: old?.at ?? Date.now(), room: body.room ?? "", tbl: body.table || undefined,
          n: body.items.reduce((a, i) => a + i.q, 0), st: "send", kot: "", msg: "", bill: body.bill || body.direct || undefined, dir: body.direct || undefined, body, o: body.outlet,
          stl: body.settle || undefined, pmn: old?.pmn, hcn: body.hc ? old?.hcn ?? "House" : undefined,
          cmp: body.compl ? (body.croom ? `Room ${body.croom}` : "yes") : undefined,
          sft: body.shift ? body.to : undefined,
          sk: (body.shift || body.deliver) && body.kot ? body.kot : undefined,
          dlv: body.deliver ? (body.lines && body.lines.length > 0 ? String(body.lines.length) : "all") : undefined,
        };
        return [rec, ...list.filter((r) => r.cid !== cid)].slice(0, RECENT_MAX);
      });
      try {
        const r = await call("order", JSON.stringify(pushRef.current && devRef.current ? { ...body, dev: devRef.current } : body));
        if (r.status === 403) return;
        if (r.ok && r.j && typeof r.j.id === "string") {
          patch({ id: r.j.id, st: "wait" });
          return;
        }
        const msg = r.j && typeof r.j.error === "string" ? r.j.error : "";
        if (r.status === 400 || r.status === 409 || r.status === 413 || r.status === 422) {
          // refused as it is (room vacated, item off the menu ...): it never became an order
          setRecent((list) => list.filter((x) => x.cid !== cid));
          tryRef.current = null;
          setNotice(msg || "The order was not taken. Please check it and send again.");
          setView((v) => (v === "sent" ? (body.settle ? "settle" : body.bill ? "bill" : body.shift ? "shift" : "review") : v));
          return;
        }
        patch({ st: "neterr", msg: msg || "The server did not take the order." });
      } catch {
        patch({ st: "neterr", msg: "" });
      }
    },
    [call]
  );

  /* ---- what is on the screen ---- */
  // which outlets take a room KOT / a table KOT (as the hotel's own KOT screen does)
  const roomOutlets = useMemo(() => (menu ? menu.outlets.filter((o) => o.f.includes("R")) : []), [menu]);
  const tableOutlets = useMemo(
    () => (menu ? menu.outlets.filter((o) => o.f.includes("T") && menu.tables.some((x) => x.o === o.c)) : []),
    [menu]
  );
  const hasRooms = roomOutlets.length > 0;
  const hasTables = tableOutlets.length > 0;
  const tblMode = hasTables && (mode === "table" || !hasRooms);
  const curOutlet = useMemo(() => {
    const list = tblMode ? tableOutlets : roomOutlets;
    return list.some((o) => o.c === outlet) ? outlet : (list[0]?.c ?? "");
  }, [tblMode, tableOutlets, roomOutlets, outlet]);
  const curOutletRec = menu?.outlets.find((o) => o.c === curOutlet);

  const outletItems = useMemo(() => (menu ? menu.items.filter((it) => it.o === curOutlet) : []), [menu, curOutlet]);
  const itemByCode = useMemo(() => new Map(outletItems.map((it) => [it.c, it])), [outletItems]);
  const groupsHere = useMemo(() => {
    if (!menu) return [];
    const used = new Set(outletItems.map((it) => it.g));
    return menu.groups.filter((gp) => used.has(gp.c));
  }, [menu, outletItems]);

  const lines = useMemo(
    () =>
      Object.entries(cart)
        .map(([c, l]) => ({ it: itemByCode.get(c), q: l.q, m: l.m }))
        .filter((l): l is { it: Item; q: number; m: string } => !!l.it),
    [cart, itemByCode]
  );
  const gone = Object.keys(cart).length - lines.length; // chosen, but taken off the menu since
  const qtySum = lines.reduce((a, l) => a + l.q, 0);
  const total = lines.reduce((a, l) => a + l.q * l.it.r, 0);

  const roomRec = menu?.rooms.find((r) => r.no === room);
  // a direct bill: only in an outlet the hotel set up to bill without tables, and only where a phone may make bills
  const dirOk = tblMode && !!curOutletRec?.f.includes("J") && !!curOutletRec?.f.includes("B");
  const isDir = direct && dirOk;
  const tblRec = isDir ? undefined : menu?.tables.find((x) => x.o === curOutlet && x.no === table);
  // the room / table the order is for, when it can still take a KOT
  const target = tblMode ? (isDir ? DIR_TBL : tblRec && tblRec.st !== 2 ? tblRec : undefined) : roomRec;
  const whereNow = isDir ? "Direct bill" : tblMode ? `Table ${table}` : `Room ${room}`;
  const askPax = tblMode && !isDir && !!curOutletRec?.f.includes("P");
  // a complimentary KOT only where the hotel lets a phone make one; a table's is for an occupied room
  const cmpOk = !isDir && !!curOutletRec?.f.includes("M") && (!tblMode || (menu?.rooms.length ?? 0) > 0);
  const cmpRec = cmpOn && cmpOk && tblMode ? menu?.rooms.find((r) => r.no === cmpRoom) : undefined;
  const isCmp = cmpOn && cmpOk && (!tblMode || !!cmpRec);
  const cmpBad = cmpOn && cmpOk && !isCmp;
  // a House Consumption KOT only on a table, where the hotel lets a phone make one, in a name of its list
  const hcOk = tblMode && !isDir && !!curOutletRec?.f.includes("H") && (menu?.hc.length ?? 0) > 0;
  const hcRec = hcOn && hcOk && !cmpOn ? menu?.hc.find((x) => x.c === hcCode) : undefined;
  const isHc = !!hcRec;
  const hcBad = hcOn && hcOk && !cmpOn && !isHc;
  const needPax = askPax && !!curOutletRec?.f.includes("Q") && tblRec?.st === 0;
  // the hotel lets a phone make this table's bill, and the table has KOTs on it
  const canBill = tblMode && tblRec?.st === 1 && !!curOutletRec?.f.includes("B");
  // a running table may be shifted to a free table of the same outlet, where the hotel lets a phone do it
  const canShift = tblMode && tblRec?.st === 1 && !!curOutletRec?.f.includes("F");
  // one KOT of it may go to another table, free or running (the KOTs the hotel has sent for this table)
  const tblKots = menu && tblMode ? menu.kots.filter((k) => k.o === curOutlet && k.t === table) : [];
  const canKotShift = tblMode && tblRec?.st === 1 && !!curOutletRec?.f.includes("K") && tblKots.length > 0;
  const sftOne = canKotShift && (sftMode === "kot" || !canShift);
  const sftKotRec = sftOne ? tblKots.find((k) => k.no === sftKot) : undefined;
  const sftTbls = menu && tblMode ? menu.tables.filter((x) => x.o === curOutlet && x.no !== table && (x.st === 0 || (sftOne && x.st === 1))) : [];
  const sftRec = sftTbls.find((x) => x.no === sftTo);
  const sftReady = (sftOne ? !!sftKotRec : canShift) && !!sftRec;
  // the hotel lets a phone settle a bill of this outlet, in these payment modes
  const pays = menu?.pay ?? [];
  const stlOn = tblMode && !!curOutletRec?.f.includes("S") && pays.length > 0;
  const canSettle = stlOn && tblRec?.st === 2;
  // a discount % on the bill, up to what the hotel lets a phone give
  const discMax = menu?.dmax ?? 0;
  const discOk = (canBill || isDir) && !!curOutletRec?.f.includes("E") && discMax > 0;
  const discN = discOn && discOk && disc.trim() !== "" ? Number(disc) : NaN;
  const isDisc = Number.isFinite(discN) && discN > 0 && discN <= discMax + 0.0001;
  const discBad = discOn && discOk && !isDisc;
  // the guest's mobile number on the bill: where the hotel takes it from a phone (G), and where a bill cannot be made without it (N)
  const gOk = (canBill || isDir) && !!curOutletRec?.f.includes("G");
  const gMust = gOk && !!curOutletRec?.f.includes("N");
  const gPhoneOk = /^[0-9]{10}$/.test(gPhone) && !/^(.)\1{9}$/.test(gPhone);
  const gBad = gOk && (gPhone !== "" ? !gPhoneOk : gMust);
  const payRec = pays.find((p) => p.k + p.c === payKey);
  const txnMust = !!curOutletRec?.f.includes("X");
  const isChq = payRec?.k === "2";
  const chqBad = isChq && chq.trim() === "";
  // the amount to take: what the table shows, or what the hotel said is really due when it refused a settlement
  const due = dueFix && dueFix.o === curOutlet && dueFix.no === table ? dueFix.amt : (tblRec?.amt ?? 0);
  // a part payment only where the hotel's own Settlement screen takes one
  const partOk = canSettle && !!curOutletRec?.f.includes("A");
  // an allowance: taken off what is due, up to what the hotel lets a phone give, never the whole bill
  const alwMax = menu?.amax ?? 0;
  const alwOk = canSettle && !!curOutletRec?.f.includes("L") && alwMax > 0;
  const alwN = alwOn && alwOk && alw.trim() !== "" ? Math.round(Number(alw) * 100) / 100 : NaN;
  const isAlw = Number.isFinite(alwN) && alwN > 0 && alwN <= alwMax + 0.004 && alwN < due - 0.004;
  const alwBad = alwOn && alwOk && !isAlw;
  const netDue = isAlw ? Math.round((due - alwN) * 100) / 100 : due; // what is to be taken after the allowance
  const partN = partOn && partOk && part.trim() !== "" ? Math.round(Number(part) * 100) / 100 : NaN;
  const isPart = Number.isFinite(partN) && partN > 0 && partN < netDue - 0.004;
  const partBad = partOn && partOk && !isPart && !(Number.isFinite(partN) && Math.abs(partN - netDue) < 0.005);
  const payNow = isPart ? partN : netDue;
  // Room Credit only where the hotel's own Settlement screen gives it without a verification code
  const rcOk = canSettle && !!curOutletRec?.f.includes("C") && (menu?.rooms.length ?? 0) > 0;
  const isRc = rcOk && payKey === "5";
  const rcRec = isRc ? menu?.rooms.find((r) => r.no === crRoom) : undefined;
  // B.T.C. where the hotel sent accounts a phone may bill to
  const btcOk = canSettle && !!curOutletRec?.f.includes("D") && (menu?.btc.length ?? 0) > 0;
  const isBtc = btcOk && payKey === "4";
  const btcRec = isBtc ? menu?.btc.find((a) => a.c === btcCode) : undefined;
  const stlReady =
    canSettle && due > 0 && !partBad && !alwBad &&
    (isRc ? !!rcRec : isBtc ? !!btcRec : !!payRec && (isChq ? !chqBad : payRec.k === "1" || !txnMust || (txn.trim() !== "" && rrn.trim() !== "")));
  // what stays with the cashier, for the notes under the payment modes
  const counterList = [...(alwOk ? [] : ["Discount / allowance"]), ...(pays.some((p) => p.k === "2") ? [] : ["cheque"]), ...(btcOk ? [] : ["credit to a company (B.T.C.)"]), ...(rcOk ? [] : ["credit to a room"])];
  const orList = (a: string[]) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} or ${a[a.length - 1]}` : (a[0] ?? ""));
  const counterTxt = orList(counterList);
  const counterTxtPart = orList(["Part payment", ...counterList.map((x) => x.charAt(0).toLowerCase() + x.slice(1))]);
  const active = recent.find((r) => r.cid === activeCid);
  // the bill on screen was refused only for items without a rate, and this page still holds it: ask the rates
  const askRate = !!active && active.st === "fail" && !!active.rt && active.rt.length > 0 && rateBase?.cid === active.cid && !(active.dir && active.dtb);

  // the order got its answer: the next Send is a new order with a new id
  useEffect(() => {
    if (!active || tryRef.current?.cid !== active.cid) return;
    if (active.st !== "done" && active.st !== "fail") return;
    tryRef.current = null;
    if (active.st === "done" || (active.dir && active.st === "fail" && active.dtb)) {
      // saved at the hotel: nothing of it stays, so it cannot be sent a second time by mistake
      // (a direct bill whose KOT was saved and whose bill was not made: the items are on a table now)
      setCart({});
      setNote("");
      setRoom("");
      setTable("");
      setPax("");
      setNoteFor("");
    }
  }, [active]);

  // the guest's request opened on this phone belongs to one table: another table (or none) lets go of it
  useEffect(() => {
    if (req && (!tblMode || curOutlet !== req.o || table !== req.t)) setReq(null);
  }, [req, tblMode, curOutlet, table]);

  // another room, table or outlet: "complimentary" is asked for again, never carried over
  useEffect(() => {
    setCmpOn(false);
    setCmpRoom("");
    setCmpQ("");
    setHcOn(false);
    setHcCode("");
    setHcQ("");
    setSftTo("");
    setSftKot("");
    setSftMode("table");
  }, [room, table, curOutlet]);

  const go = useCallback((v: View) => {
    setView(v);
    window.scrollTo(0, 0);
  }, []);

  /* ---- Status: the KOTs waiting in the kitchen, and the delay tone ---- */
  // a KOT this phone sent and the hotel saved is "mine" (a long order is saved as several KOTs: "101,102")
  useEffect(() => {
    if (!ready) return;
    const add = new Map<string, number>();
    for (const r of recent) {
      if (r.st !== "done" || r.bill || r.stl || r.sft || r.dlv || !r.o || !r.kot) continue;
      for (const k of r.kot.split(",")) {
        const n = kotNo(k);
        if (n) add.set(r.o + "\n" + n, r.at);
      }
    }
    setMine((list) => {
      const now = Date.now();
      const have = new Set(list.map((m) => m.k));
      const fresh = [...add].filter(([k, at]) => !have.has(k) && now - at < MINE_MS).map(([k, at]) => ({ k, at }));
      const kept = list.filter((m) => now - m.at < MINE_MS);
      if (fresh.length === 0 && kept.length === list.length) return list;
      return [...fresh, ...kept].slice(0, MINE_MAX);
    });
  }, [recent, ready]);

  useEffect(() => {
    if (ready && code) lsSet(K + ":mine", JSON.stringify(mine));
  }, [mine, ready, code, K]);

  // the waiting time is counted again every few seconds while something waits
  const hasPend = (menu?.pend?.length ?? 0) > 0;
  useEffect(() => {
    if (!hasPend) return;
    const again = () => {
      if (!document.hidden) setTick(Date.now());
    };
    const t = setInterval(again, TICK_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", again);
    };
  }, [hasPend]);

  const pendNow = useMemo(() => {
    if (!menu?.pend) return [];
    const c = clkRef.current;
    const d = new Date(tick || Date.now());
    // the hotel computer's clock when it is known, this phone's otherwise
    const sec = c ? c.sec + (Date.now() - c.at) / 1000 : d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
    const nowMin = Math.floor((((sec % 86400) + 86400) % 86400) / 60);
    const own = new Set(mine.map((m) => m.k));
    const [dl, rp] = menu.dly;
    return menu.pend
      .map((x) => {
        const m = /^([0-9]{1,2}):([0-9]{2})/.exec(x.tm);
        let min = m ? nowMin - (Number(m[1]) * 60 + Number(m[2])) : 0;
        if (min < -720) min += 1440; // ordered before midnight
        if (min < 0) min = 0;
        const key = x.o + "\n" + x.no;
        return { ...x, key, min, band: bandOf(min, dl, rp), mine: own.has(key) };
      })
      .sort((a, b) => b.min - a.min || a.no.localeCompare(b.no, undefined, { numeric: true }));
  }, [menu, mine, tick]);
  const myPend = useMemo(() => pendNow.filter((x) => x.mine), [pendNow]);
  const myLate = useMemo(() => myPend.filter((x) => x.band >= 2), [myPend]);

  /** The delay tone (and a vibration where the phone has one). A phone that will not play yet plays it at the next touch. */
  const alarm = useCallback((level: number) => {
    if (!sndRef.current) return;
    try {
      navigator.vibrate?.(level >= 3 ? [400, 150, 400, 150, 400, 150, 400] : [400, 150, 400, 150, 400]);
    } catch {
      /* no vibration on this phone */
    }
    const t = toneRef.current;
    if (playTone(t, level)) return;
    t.wait = level;
    if (t.ctx) {
      void t.ctx
        .resume()
        .then(() => {
          if (t.wait && playTone(t, t.wait)) t.wait = 0;
        })
        .catch(() => undefined);
    }
  }, []);

  // a phone plays sound only after the screen was touched once: the first touch gets the tone ready
  useEffect(() => {
    const unlock = () => {
      const t = toneRef.current;
      try {
        if (!t.ctx) {
          const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!AC) return;
          t.ctx = new AC();
        }
        const ctx = t.ctx;
        const late = () => {
          if (t.wait && sndRef.current && playTone(t, t.wait)) t.wait = 0;
        };
        if (ctx.state === "running") late();
        else void ctx.resume().then(late).catch(() => undefined);
      } catch {
        /* no sound on this phone */
      }
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // one tone when an order of this phone becomes "Order Delay", one more when it becomes "Repeat Delay"
  useEffect(() => {
    if (!ready || !menu?.pend) return;
    const told = toldRef.current;
    const next: Record<string, number> = {};
    let level = 0;
    for (const x of myPend) {
      const was = told[x.key] ?? 0;
      const lvl = x.band >= 2 ? x.band : 0;
      if (lvl > was) level = Math.max(level, lvl);
      next[x.key] = Math.max(was, lvl);
    }
    const a = JSON.stringify(next);
    if (a !== JSON.stringify(told)) {
      toldRef.current = next;
      lsSet(K + ":told", a);
    }
    if (level > 0) alarm(level);
  }, [myPend, ready, menu, K, alarm]);

  /*
   * A phone whose screen has gone off runs nothing, so it cannot give the delay tone. While the tone is on, the hotel
   * has a delay time and an order of this phone waits in the kitchen, the screen is kept awake (where the phone's
   * browser can: Screen Wake Lock) - unless the phone takes the alarm as a notification, which reaches it anyway. It is let go when nothing waits; the phone takes it away when the app is left.
   */
  const keepAwake = snd && push !== "on" && (menu?.dly?.[0] ?? 0) > 0 && myPend.length > 0;
  useEffect(() => {
    if (!keepAwake) return;
    type Lock = { release: () => Promise<void> };
    const wl = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<Lock> } }).wakeLock;
    if (!wl) return;
    let lock: Lock | null = null;
    let gone = false;
    const take = () => {
      if (gone || document.hidden) return;
      wl.request("screen")
        .then((l) => {
          if (gone) void l.release().catch(() => undefined);
          else lock = l;
        })
        .catch(() => undefined); // battery saver, or the phone said no
    };
    take();
    document.addEventListener("visibilitychange", take); // the phone drops it when the app is hidden
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => undefined);
    };
  }, [keepAwake]);

  /* ---- guests' orders from a table's QR: listed while the hotel has table QR on, with a tone for a new one ---- */
  const reqOn = !!menu?.outlets.some((o) => o.f.includes("U"));
  const loadReqs = useCallback(async () => {
    if (!skey || reqBusy.current) return;
    reqBusy.current = true;
    try {
      const r = await call("requests");
      if (!r.ok || !r.j) return;
      const now = Date.now();
      const list: GReq[] = [];
      for (const x of Array.isArray(r.j.reqs) ? (r.j.reqs as Record<string, unknown>[]) : []) {
        if (!x || typeof x.id !== "string") continue;
        const items = (Array.isArray(x.items) ? (x.items as Record<string, unknown>[]) : [])
          .map((i) => ({ c: str(i?.c), q: Number(i?.q) }))
          .filter((i) => i.c !== "" && Number.isInteger(i.q) && i.q > 0);
        list.push({ id: x.id, o: str(x.outlet), t: str(x.table), items, note: str(x.note), at: now - (Number(x.age) || 0) * 1000 });
      }
      const seen = reqSeen.current;
      const fresh = list.some((x) => !seen.has(x.id));
      reqSeen.current = new Set(list.map((x) => x.id));
      setReqs(list);
      if (fresh) alarm(2);
    } catch {
      /* the next round asks again */
    } finally {
      reqBusy.current = false;
    }
  }, [skey, call, alarm]);

  useEffect(() => {
    if (!skey || !reqOn) {
      setReqs([]);
      return;
    }
    void loadReqs();
    const t = setInterval(() => {
      if (!document.hidden) void loadReqs();
    }, REQ_EVERY_MS);
    const seen = () => {
      if (!document.hidden) void loadReqs();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [skey, reqOn, loadReqs]);

  /** Opens a guest's request as that table's order on Review: the waiter checks it, may change it, and sends it as usual. */
  const acceptReq = (r: GReq) => {
    if (Object.keys(cart).length > 0 && req?.id !== r.id && !window.confirm("Open this guest's order? The items chosen so far will be removed.")) return;
    setMode("table");
    lsSet(K + ":mode", "table");
    setOutlet(r.o);
    lsSet(K + ":outlet", r.o);
    setTable(r.t);
    setDirect(false);
    setCart(Object.fromEntries(r.items.slice(0, MAX_LINES).map((i) => [i.c, { q: Math.min(99, i.q), m: "" }])));
    setNote(r.note);
    setPax("");
    setGrp("");
    setItemQ("");
    setNoteFor("");
    setRoomQ("");
    setNotice("");
    tryRef.current = null;
    setReq({ id: r.id, o: r.o, t: r.t });
    go("review");
  };

  const declineReq = async (r: GReq) => {
    if (!window.confirm(`Decline the guest's order of Table ${r.t}? The guest's phone will say "Please call the waiter".`)) return;
    try {
      await call("requests", JSON.stringify({ id: r.id, no: true }));
    } catch {
      setNotice("No connection: the guest's order was not declined. Try again.");
      return;
    }
    if (req?.id === r.id) setReq(null);
    setReqs((l) => l.filter((x) => x.id !== r.id));
    void loadReqs();
  };

  // the banner counts the ones still to be answered: not the one open on Review on this phone
  const waitingReqs = req ? reqs.filter((x) => x.id !== req.id) : reqs;

  const pickSnd = (on: boolean) => {
    setSnd(on);
    sndRef.current = on;
    lsSet(K + ":snd", on ? "on" : "off");
    toneRef.current.wait = 0;
    if (on) alarm(2); // so that the waiter hears what it sounds like
    else void pushOff(); // no tone wanted: no notification either
  };

  const setQty = (c: string, d: number) => {
    const cur = cart[c];
    const q = Math.min(99, (cur?.q ?? 0) + d);
    if (q <= 0) {
      if (!cur) return;
      const rest = { ...cart };
      delete rest[c];
      setCart(rest);
      if (noteFor === c) setNoteFor("");
      return;
    }
    if (!cur && Object.keys(cart).length >= MAX_LINES) {
      setNotice(`${MAX_LINES} different items at most in one order. Send this one, then make another.`);
      return;
    }
    setCart({ ...cart, [c]: { q, m: cur?.m ?? "" } });
  };

  const pickOutlet = (c: string) => {
    if (c === curOutlet) return;
    if (Object.keys(cart).length > 0 && !window.confirm("Change the outlet? The items chosen so far will be removed.")) return;
    setCart({});
    setGrp("");
    setItemQ("");
    setNoteFor("");
    setTable(""); // a table belongs to one outlet
    setDirect(false);
    setOutlet(c);
    lsSet(K + ":outlet", c);
  };

  const pickMe = (w: Named) => {
    setMe(w);
    lsSet(K + ":me", JSON.stringify(w));
    setWhoQ("");
    setWhoName("");
    const back = whoOutlet ? "review" : "room";
    setWhoOutlet("");
    go(view === "who" ? back : view);
  };

  const send = () => {
    if (!me || !target || lines.length === 0 || cmpBad || hcBad) return;
    if (isDir && (discBad || gBad)) return;
    if (needPax && !pax) {
      setNotice("Enter the number of persons at the table.");
      return;
    }
    // stewards are per outlet: the code sent is the one this name has in the order's outlet
    const stewards = menu ? menu.waiters.filter((w) => !w.o || w.o === curOutlet) : [];
    const mine = stewards.find((w) => w.n.toLowerCase() === me.n.toLowerCase());
    if (stewards.length > 0 && !mine) {
      setNotice("Your name is not in the steward list of this outlet. Pick your name.");
      setWhoOutlet(curOutlet);
      go("who");
      return;
    }
    const base = {
      outlet: curOutlet,
      ...(isDir
        ? {
            // no table: the hotel computer takes a free one, saves the KOT and makes the bill
            direct: true,
            disc: isDisc ? String(discN) : "",
            ...(gOk && gPhoneOk ? { gphone: gPhone } : {}),
            ...(gOk && asciiText(gName, 30).trim() !== "" ? { gname: asciiText(gName, 30).trim() } : {}),
          }
        : tblMode
          ? { table, pax: askPax ? pax : "" }
          : { room }),
      waiter: mine && ID_RE.test(mine.c) ? mine.c : "",
      by: asciiText(me.n, 20).trim(),
      items: lines.map((l) => ({ c: l.it.c, q: l.q, m: l.m.trim() })),
      note: note.trim(),
      ...(isCmp ? { compl: true, ...(tblMode && cmpRec ? { croom: cmpRec.no } : {}) } : {}),
      ...(hcRec ? { hc: hcRec.c } : {}),
      // it answers a guest's request from this table's QR: the server gives the request to the first phone only
      ...(req && tblMode && req.o === curOutlet && req.t === table ? { req: req.id } : {}),
    };
    // the same order pressed again (after a network error) keeps its id, so it cannot print twice
    const sig = JSON.stringify(base);
    const cid = tryRef.current?.sig === sig ? tryRef.current.cid : newCid();
    tryRef.current = { sig, cid };
    setNotice("");
    setActiveCid(cid);
    go("sent");
    setRateBase(isDir ? { cid, base } : null);
    setRateIn({});
    void post({ cid, ...base });
    if (hcRec) {
      const hcn = hcRec.n;
      setRecent((list) => list.map((r) => (r.cid === cid ? { ...r, hcn } : r)));
    }
    if (isDir && isDisc) setRecent((list) => list.map((r) => (r.cid === cid ? { ...r, pmn: `Discount ${discN}%` } : r)));
  };

  const sendBill = () => {
    if (!me || !canBill || lines.length > 0 || discBad || gBad) return;
    const base = {
      outlet: curOutlet, table, bill: true, disc: isDisc ? String(discN) : "", waiter: "", by: asciiText(me.n, 20).trim(), items: [], note: "",
      ...(gOk && gPhoneOk ? { gphone: gPhone } : {}),
      ...(gOk && asciiText(gName, 30).trim() !== "" ? { gname: asciiText(gName, 30).trim() } : {}),
    };
    // pressed again after a network error: the same id, so the hotel cannot make two bills of it
    const sig = JSON.stringify(base);
    const cid = tryRef.current?.sig === sig ? tryRef.current.cid : newCid();
    tryRef.current = { sig, cid };
    setNotice("");
    setActiveCid(cid);
    go("sent");
    setRateBase({ cid, base });
    setRateIn({});
    void post({ cid, ...base });
    if (isDisc) setRecent((list) => list.map((r) => (r.cid === cid ? { ...r, pmn: `Discount ${discN}%` } : r)));
  };

  /*
   * The hotel computer refused a bill because items on it have no rate in the outlet (on its own bill screen the cashier
   * types such a rate). The waiter types the rates here and the same bill goes again with them, as a new order.
   */
  const rateOk = (v: string | undefined) => !!v && /^[0-9]{1,6}(\.[0-9]{1,2})?$/.test(v) && Number(v) > 0;
  const sendRates = (rec: Rec) => {
    const kept = rateBase;
    if (!rec.rt || rec.rt.length === 0 || !kept || kept.cid !== rec.cid) return;
    if (!rec.rt.every((x) => rateOk(rateIn[x.c]))) return;
    const typed = rec.rt.map((x) => ({ c: x.c, r: rateIn[x.c] }));
    const base = { ...kept.base, rates: [...(kept.base.rates ?? []).filter((x) => !typed.some((y) => y.c === x.c)), ...typed] };
    const cid = newCid();
    const pmn = rec.pmn;
    tryRef.current = null;
    setRateBase({ cid, base });
    setRateIn({});
    setNotice("");
    setActiveCid(cid);
    void post({ cid, ...base });
    if (pmn) setRecent((list) => list.map((r) => (r.cid === cid ? { ...r, pmn } : r)));
  };

  /** "Delivered": the whole waiting KOT (no lines) or the ticked lines of it. The hotel releases the KOT once all its lines are delivered. */
  const sendDeliver = (x: Pend, lines: string[]) => {
    if (!online) {
      setNotice("Hotel computer is offline: the order cannot be marked delivered now.");
      return;
    }
    // the steward's code goes with it only when this name is a steward of the KOT's outlet
    const steward = menu && me ? menu.waiters.find((w) => (!w.o || w.o === x.o) && w.n.toLowerCase() === me.n.toLowerCase()) : undefined;
    const cid = newCid();
    dlvWatch.current.add(cid);
    setNotice("");
    setDlvKey("");
    setDlvSel([]);
    void post({
      cid, outlet: x.o, ...(x.k === "R" ? { room: x.p } : { table: x.p }), deliver: true, kot: x.no, lines,
      waiter: steward && ID_RE.test(steward.c) ? steward.c : "", by: me ? asciiText(me.n, 20).trim() : "", items: [], note: "",
    });
  };

  // the answer to a delivery sent from the Status screen: said once, on whatever screen is open
  useEffect(() => {
    const w = dlvWatch.current;
    if (w.size === 0) return;
    for (const r of recent) {
      if (!r.dlv || !w.has(r.cid) || r.st === "send" || r.st === "wait") continue;
      w.delete(r.cid);
      if (r.st === "done") {
        if (r.msg) setNotice(r.msg);
      } else if (r.st === "fail") {
        setNotice(`KOT ${r.sk ?? ""} was not marked delivered${r.msg ? ": " + r.msg : "."}`);
      } else {
        setNotice(`No answer from the hotel: KOT ${r.sk ?? ""} may not be marked delivered. Look at the list, then try again.`);
      }
    }
    // a delivery the server refused outright is taken out of the list (its notice is already up)
    const have = new Set(recent.map((r) => r.cid));
    for (const c of [...w]) if (!have.has(c)) w.delete(c);
  }, [recent]);

  // KOTs with a delivery on its way to the hotel: "<outlet>\n<KOT no>"
  const dlvBusy = useMemo(
    () => new Set(recent.filter((r) => r.dlv && r.o && r.sk && (r.st === "send" || r.st === "wait")).map((r) => r.o + "\n" + kotNo(r.sk!))),
    [recent]
  );

  const sendShift = () => {
    if (!me || !sftReady || !sftRec || lines.length > 0) return;
    const base = {
      outlet: curOutlet, table, shift: true, to: sftRec.no, ...(sftOne && sftKotRec ? { kot: sftKotRec.no } : {}),
      waiter: "", by: asciiText(me.n, 20).trim(), items: [], note: "",
    };
    // pressed again after a network error: the same id, so the hotel takes it once
    const sig = JSON.stringify(base);
    const cid = tryRef.current?.sig === sig ? tryRef.current.cid : newCid();
    tryRef.current = { sig, cid };
    setNotice("");
    setActiveCid(cid);
    go("sent");
    void post({ cid, ...base });
  };

  const sendSettle = () => {
    if (!me || !stlReady || (isRc ? !rcRec : isBtc ? !btcRec : !payRec)) return;
    const cash = isRc || isBtc || isChq || payRec?.k === "1"; // no Transaction ID / RRN
    const chqNo = !isRc && !isBtc && isChq ? asciiText(chq, 16).trim() : "";
    const label =
      (isRc ? `Room Credit ${rcRec!.no}` : isBtc ? `B.T.C. ${btcRec!.n}` : chqNo ? `Cheque / DD ${chqNo}` : payLabel(payRec!)) +
      (isAlw ? ` · Allowance ${money(alwN)}` : "");
    const base = {
      outlet: curOutlet, table, settle: true, pm: isRc ? "5" : isBtc ? "4" : payRec!.k, pc: isRc ? "" : isBtc ? btcRec!.c : payRec!.c,
      txn: cash ? "" : asciiText(txn, 16).trim(), rrn: cash ? "" : asciiText(rrn, 12).trim(), chq: chqNo, amt: due.toFixed(2),
      recv: isPart ? partN.toFixed(2) : "", croom: isRc ? rcRec!.no : "", allow: isAlw ? alwN.toFixed(2) : "",
      waiter: "", by: asciiText(me.n, 20).trim(), items: [], note: "",
    };
    // pressed again after a network error: the same id, so the hotel cannot take one payment twice
    const sig = JSON.stringify(base);
    const cid = tryRef.current?.sig === sig ? tryRef.current.cid : newCid();
    tryRef.current = { sig, cid };
    setNotice("");
    setActiveCid(cid);
    go("sent");
    void post({ cid, ...base });
    const bal = isPart ? (netDue - partN).toFixed(2) : undefined;
    setRecent((list) => list.map((r) => (r.cid === cid ? { ...r, pmn: label, bal } : r)));
  };

  /** A fresh Settle view for a table of the outlet in use; amt = what is known to be due on its bill (after a part payment). */
  const openSettle = (tbl: string, amt: number) => {
    tryRef.current = null;
    setTable(tbl); // a finished order clears the table in hand
    setDirect(false);
    setPax("");
    setPayKey("");
    setTxn("");
    setRrn("");
    setChq("");
    setAlwOn(false);
    setAlw("");
    setPartOn(false);
    setPart("");
    setCrRoom("");
    setCrQ("");
    setBtcCode("");
    setBtcQ("");
    setDueFix(amt > 0 ? { o: curOutlet, no: tbl, amt } : null);
    setNotice("");
    go("settle");
  };

  const newOrder = () => {
    tryRef.current = null;
    setCart({});
    setNote("");
    setRoom("");
    setTable("");
    setDirect(false);
    setPax("");
    setRoomQ("");
    setItemQ("");
    setGrp("");
    setNoteFor("");
    setNotice("");
    setActiveCid("");
    go("room");
  };

  /** Starts a direct bill in the outlet in use: no table, straight to the items. */
  const startDirect = () => {
    tryRef.current = null;
    setCart({});
    setNote("");
    setRoom("");
    setTable("");
    setDirect(true);
    setPax("");
    setRoomQ("");
    setItemQ("");
    setGrp("");
    setNoteFor("");
    setNotice("");
    setDiscOn(false);
    setDisc("");
    setGPhone("");
    setGName("");
    setActiveCid("");
    go("items");
  };

  /* ------------------------------------------------------------------ screens */

  if (!ready) return <main className="min-h-dvh bg-[#e4e7ed]" />;

  // no key on this phone for this hotel (a new phone, or the hotel made a new code): the app's start screen
  if (!code || !skey) return <KotAppStart code={code} />;

  const dot = !net ? "bg-amber-400" : online ? "bg-emerald-400" : "bg-red-500";
  const dotText = !net ? "No internet on this phone" : online ? "Hotel computer online" : "Hotel computer offline";

  if (!menu) {
    return (
      <main className="min-h-dvh bg-[#e4e7ed] text-[#241d12]">
        <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
          <div className="mx-auto max-w-xl">
            <div className="text-[17px] font-semibold">Mobile KOT</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-[#2b1d0e]/80">
              <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${dot}`} />
              {dotText}
            </div>
          </div>
        </div>
        <div className="mx-auto max-w-xl p-4">
          <section className={`${CARD} mt-4 text-center`}>
            {!net ? (
              <p className="text-[16px] text-[#5f5544]">Could not reach the server. Check the internet on this phone.</p>
            ) : noState ? (
              <>
                <h2 className="text-lg font-semibold">Waiting for the hotel computer</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-[#5f5544]">
                  The menu and the rooms come from CHECKIN on the hotel computer. Keep CHECKIN running there (Alt+I &gt; Mobile KOT must be on). This page
                  fills by itself.
                </p>
              </>
            ) : (
              <p className="text-[16px] text-[#5f5544]">Getting the menu and the rooms ...</p>
            )}
          </section>
        </div>
      </main>
    );
  }

  /* ---- who are you? ---- */
  if (!me || view === "who") {
    const wq = whoQ.trim().toLowerCase();
    // one button per name (the same steward may be listed in several outlets)
    const seen = new Set<string>();
    const names = menu.waiters.filter((w) => {
      if (whoOutlet && w.o && w.o !== whoOutlet) return false;
      const k = w.n.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const list = wq ? names.filter((w) => w.n.toLowerCase().includes(wq)) : names;
    const typed = whoName.trim();
    return (
      <main className="min-h-dvh bg-[#e4e7ed] pb-10 text-[#241d12]">
        <div className="bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-[#2b1d0e] shadow-md">
          <div className="mx-auto max-w-xl">
            <div className="truncate text-[17px] font-semibold">{menu.hotel || "Mobile KOT"}</div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5f1c24]">Mobile KOT</div>
          </div>
        </div>
        <div className="mx-auto max-w-xl p-4">
          <h1 className="mt-2 text-2xl font-semibold">Who are you?</h1>
          <p className="mt-1 text-[14px] text-[#7a6f5c]">The hotel sees who sent each order. This phone remembers your name.</p>
          {whoOutlet && notice && <p className="mt-3 rounded-xl bg-[#fbe9e7] px-3 py-2 text-[14px] text-[#8c2f1f]">{notice}</p>}
          {names.length > 0 ? (
            <>
              {names.length > 12 && (
                <input
                  type="text"
                  value={whoQ}
                  onChange={(e) => setWhoQ(e.target.value)}
                  placeholder="Search your name"
                  autoComplete="off"
                  className={`${INPUT} mt-4`}
                />
              )}
              <div className="mt-4 grid grid-cols-2 gap-2">
                {list.map((w) => (
                  <button
                    key={w.n.toLowerCase()}
                    type="button"
                    onClick={() => pickMe({ c: w.c, n: w.n })}
                    className={`min-h-14 break-words rounded-xl bg-white px-3 py-3 text-left text-[16px] font-semibold shadow-sm ring-1 ring-black/10 active:bg-[#fbf3e0] ${
                      me?.n.toLowerCase() === w.n.toLowerCase() ? "outline outline-2 outline-[#e39a1b]" : ""
                    }`}
                  >
                    {w.n || w.c}
                  </button>
                ))}
              </div>
              {list.length === 0 && <p className="mt-4 text-center text-[15px] text-[#7a6f5c]">No name like that.</p>}
            </>
          ) : (
            <>
              <label htmlFor="kot-who" className="mt-5 block text-sm font-medium text-[#5f5544]">
                Your name (English letters)
              </label>
              <input
                id="kot-who"
                type="text"
                value={whoName}
                onChange={(e) => setWhoName(asciiText(e.target.value, 20).toUpperCase())}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                className={`${INPUT} mt-1 uppercase`}
              />
              <button type="button" disabled={typed.length < 2} onClick={() => pickMe({ c: "", n: typed })} className={`${BTN_GOLD} mt-4`}>
                Continue
              </button>
            </>
          )}
          {me && (
            <button
              type="button"
              onClick={() => {
                setWhoOutlet("");
                go("room");
              }}
              className={`${BTN_PLAIN} mt-6`}
            >
              Cancel
            </button>
          )}
          <KotInstallHint />
          <p className="mt-5 text-center text-[13px] text-[#7a6f5c]">
            Working for another hotel?{" "}
            <a href="/kot?scan=1" className="font-medium text-[#8a5a0c] underline underline-offset-2">
              Scan its staff QR
            </a>
          </p>
        </div>
      </main>
    );
  }

  /* ---- the working screens ---- */
  const rq = roomQ.trim().toLowerCase();
  const rooms = rq ? menu.rooms.filter((r) => r.no.toLowerCase().includes(rq) || r.name.toLowerCase().includes(rq)) : menu.rooms;

  const iq = itemQ.trim().toLowerCase();
  const found =
    view === "items"
      ? outletItems.filter((it) => (grp === "" ? true : grp === "*" ? !!cart[it.c] : it.g === grp) && (!iq || it.s.includes(iq)))
      : [];
  const shown = found.length > MAX_ITEM_ROWS ? found.slice(0, MAX_ITEM_ROWS) : found;

  const recentNow = recent.filter((r) => Date.now() - r.at < RECENT_MS);
  const canItems = !!target;
  const canReview = !!target && lines.length > 0;
  const tq = roomQ.trim().toUpperCase();
  const tables = menu.tables.filter((x) => x.o === curOutlet && (!tq || x.no.includes(tq)));
  const pickMode = (m: "room" | "table") => {
    setMode(m);
    lsSet(K + ":mode", m);
    setRoomQ("");
    setNotice("");
  };

  // what a bill may carry from the phone: a discount % and the guest's mobile number / name (the bill of a table, and a direct bill)
  const billExtras = (
    <>
      {discOk && !discOn && (
        <button
          type="button"
          onClick={() => {
            setDiscOn(true);
            setDisc("");
          }}
          className="mt-3 text-[14.5px] font-semibold text-[#8a5a0a] underline underline-offset-4"
        >
          Give a discount
        </button>
      )}
      {discOk && discOn && (
        <div className="mt-3 text-left">
          <label className="block">
            <span className="text-[13px] font-medium text-[#5f5544]">Discount % on this bill (up to {discMax})</span>
            <input
              value={disc}
              onChange={(e) => setDisc((e.target.value.replace(/[^0-9.]/g, "").match(/^[0-9]{0,3}(\.[0-9]{0,2})?/) ?? [""])[0])}
              inputMode="decimal"
              autoComplete="off"
              aria-label="Discount percent"
              className={`${INPUT} text-[20px] font-bold tabular-nums`}
            />
          </label>
          {isDisc ? (
            <p className="mt-1.5 text-[14px] font-medium text-[#7a5410]">The hotel computer takes {discN}% off the items that take a discount.</p>
          ) : disc.trim() !== "" ? (
            <p role="alert" className="mt-1.5 text-[14px] font-medium text-red-700">
              {Number(disc) > discMax ? `Not more than ${discMax}% from the phone.` : "Type the discount %."}
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setDiscOn(false);
              setDisc("");
            }}
            className="mt-2 text-[14px] font-semibold text-[#5f5544] underline underline-offset-4"
          >
            No discount
          </button>
        </div>
      )}
      {gOk && (
        <div className="mt-3 text-left">
          <label className="block">
            <span className="text-[13px] font-medium text-[#5f5544]">Guest's mobile number{gMust ? " (compulsory)" : " (if the guest gives it)"}</span>
            <input
              value={gPhone}
              onChange={(e) => setGPhone(e.target.value.replace(/[^0-9]/g, "").slice(0, 10))}
              inputMode="numeric"
              autoComplete="off"
              maxLength={10}
              aria-label="Guest's mobile number"
              className={`${INPUT} text-[20px] font-bold tabular-nums`}
            />
          </label>
          {gPhone !== "" && !gPhoneOk && (
            <p role="alert" className="mt-1.5 text-[14px] font-medium text-red-700">
              Type all 10 digits of the mobile number.
            </p>
          )}
          <label className="mt-2.5 block">
            <span className="text-[13px] font-medium text-[#5f5544]">Guest's name (if the guest gives it)</span>
            <input
              value={gName}
              onChange={(e) => setGName(asciiText(e.target.value, 30))}
              autoComplete="off"
              autoCapitalize="characters"
              maxLength={30}
              aria-label="Guest's name"
              className={INPUT}
            />
          </label>
        </div>
      )}
    </>
  );

  const steps: { v: View; label: string; on: boolean }[] = [
    { v: "room", label: tblMode ? "1 Table" : "1 Room", on: true },
    { v: "items", label: "2 Items", on: canItems },
    { v: "review", label: "3 Review", on: canReview },
    { v: "recent", label: "Recent", on: true },
    // how this phone's orders stand in the kitchen: only with a hotel program that sends it
    ...(menu.pend ? [{ v: "status" as View, label: myPend.length > 0 ? `Status ${myPend.length}` : "Status", on: true }] : []),
  ];
  const placeOf = (x: { k: string; p: string }) => (x.k === "R" ? `Room ${x.p}` : `Table ${x.p}`);
  const stList = stAll ? pendNow : myPend;
  const [dlyMin, rptMin] = menu.dly;

  return (
    <main className={`min-h-dvh bg-[#e4e7ed] text-[#241d12] ${view === "items" ? "pb-32" : "pb-12"}`}>
      {/* top: hotel, online / offline, waiter, steps */}
      <div className="sticky top-0 z-20 bg-[#ef9f27] px-3 pb-2 pt-[calc(env(safe-area-inset-top)+10px)] text-[#2b1d0e] shadow-md">
        <div className="mx-auto flex max-w-xl items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-semibold leading-tight">{menu.hotel || "Mobile KOT"}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#2b1d0e]/80">
              <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} />
              <span className="truncate">{dotText}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => go("who")}
            aria-label={`Waiter: ${me.n}. Change`}
            className="max-w-[42%] shrink-0 truncate rounded-full bg-white/60 px-3 py-2 text-[13px] font-semibold ring-1 ring-black/5 active:bg-white/90"
          >
            {me.n}
          </button>
        </div>
        <div className={`mx-auto mt-2 grid max-w-xl gap-1 rounded-full bg-white p-1 shadow-sm ring-1 ring-black/5 ${steps.length > 4 ? "grid-cols-5 text-[12px]" : "grid-cols-4 text-[12.5px]"}`}>
          {steps.map((s) => (
            <button
              key={s.v}
              type="button"
              disabled={!s.on}
              onClick={() => go(s.v)}
              className={`whitespace-nowrap rounded-full py-2 font-medium ${
                view === s.v
                  ? "bg-[#5f1c24] text-white shadow-sm"
                  : s.v === "status" && myLate.length > 0
                    ? "bg-red-600 text-white"
                    : "text-[#5c5242] disabled:text-[#5c5242]/35"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mx-auto max-w-xl px-3 pt-3">
        {notice && (
          <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-[14.5px] font-medium text-red-800">
            <span className="min-w-0 flex-1">{notice}</span>
            <button type="button" onClick={() => setNotice("")} aria-label="Close" className="-mr-1 -mt-1 h-8 w-8 shrink-0 rounded-full text-lg leading-none">
              &times;
            </button>
          </div>
        )}

        {/* an order of this phone is late in the kitchen: said on every screen */}
        {myLate.length > 0 && view !== "status" && (
          <button
            type="button"
            onClick={() => go("status")}
            className="mb-3 flex w-full items-center gap-2 rounded-xl bg-red-600 px-3.5 py-3 text-left text-[14.5px] font-semibold text-white shadow-sm active:bg-red-700"
          >
            <span className="min-w-0 flex-1">
              {myLate.length === 1
                ? `${placeOf(myLate[0])} · KOT ${myLate[0].no} is delayed (${hhmm(myLate[0].min)})`
                : `${myLate.length} of your orders are delayed in the kitchen`}
            </span>
            <span aria-hidden className="shrink-0 text-lg leading-none">
              &rsaquo;
            </span>
          </button>
        )}

        {/* guests asked for an order from a table's QR: said on every screen until a waiter answers */}
        {waitingReqs.length > 0 && view !== "reqs" && (
          <button
            type="button"
            onClick={() => go("reqs")}
            className="mb-3 flex w-full items-center gap-2 rounded-xl bg-[#5f1c24] px-3.5 py-3 text-left text-[14.5px] font-semibold text-[#ffd98a] shadow-sm active:bg-[#4d151c]"
          >
            <span className="min-w-0 flex-1">
              {waitingReqs.length === 1
                ? `Table ${waitingReqs[0].t} · a guest's order is waiting for you`
                : `${waitingReqs.length} guests' orders are waiting (Table ${[...new Set(waitingReqs.map((x) => x.t))].slice(0, 4).join(", ")})`}
            </span>
            <span aria-hidden className="shrink-0 text-lg leading-none">
              &rsaquo;
            </span>
          </button>
        )}

        {view === "reqs" && (
          <>
            <p className="mb-3 px-1 text-[13px] leading-snug text-[#5f5544]">
              Orders sent by guests from the QR on their table. Check with the guest, then Accept: it opens as that table&apos;s order for you to send.
            </p>
            {reqs.length === 0 && <div className={`${CARD} text-center text-[15px] text-[#5f5544]`}>No guest&apos;s order is waiting.</div>}
            {reqs.map((r) => {
              const olt = menu.outlets.find((o) => o.c === r.o);
              const billed = menu.tables.find((x) => x.o === r.o && x.no === r.t)?.st === 2;
              const mins = Math.max(0, Math.floor((Date.now() - r.at) / 60000));
              return (
                <section key={r.id} className="mb-3 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
                  <div className="flex items-baseline justify-between gap-2 bg-[#5f1c24] px-4 py-2.5 text-[#ffd98a]">
                    <span className="shrink-0 text-[19px] font-bold">Table {r.t}</span>
                    <span className="min-w-0 truncate text-[12.5px]">
                      {olt?.n || r.o} &middot; {mins < 1 ? "just now" : `${mins} min ago`}
                    </span>
                  </div>
                  <ul className="px-4 py-2">
                    {r.items.map((i) => (
                      <li key={i.c} className="flex gap-3 py-1 text-[15px]">
                        <span className="w-7 shrink-0 font-bold tabular-nums">{i.q}</span>
                        <span className="min-w-0 flex-1 break-words">{menu.items.find((x) => x.o === r.o && x.c === i.c)?.n || i.c}</span>
                      </li>
                    ))}
                  </ul>
                  {r.note && <div className="px-4 pb-2 text-[13.5px] italic text-[#5f5544]">Note: {r.note}</div>}
                  {billed && (
                    <div role="alert" className="mx-4 mb-2 rounded-lg bg-red-50 px-3 py-2 text-[13.5px] font-medium text-red-800">
                      The bill of this table is already made: it cannot take a KOT until it is settled.
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2 px-4 pb-4 pt-1">
                    <button type="button" onClick={() => void declineReq(r)} className="rounded-xl bg-[#d3d8e1] py-3 text-[15px] font-semibold active:bg-[#c3c9d4]">
                      Decline
                    </button>
                    <button
                      type="button"
                      disabled={billed}
                      onClick={() => acceptReq(r)}
                      className="rounded-xl bg-[#178a36] py-3 text-[15px] font-bold text-white active:bg-[#126e2b] disabled:opacity-40"
                    >
                      Accept &rsaquo;
                    </button>
                  </div>
                </section>
              );
            })}
          </>
        )}

        {/* ---------------- Step 1: room ---------------- */}
        {view === "room" && hasRooms && hasTables && (
          <div role="tablist" aria-label="Room or table" className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-[#d3d8e1] p-1">
            {(["room", "table"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={tblMode === (m === "table")}
                onClick={() => pickMode(m)}
                className={`rounded-lg py-2.5 text-[15px] font-semibold ${tblMode === (m === "table") ? "bg-white text-[#2b1d0e] shadow-sm" : "text-[#6b604d]"}`}
              >
                {m === "room" ? "Rooms" : "Tables"}
              </button>
            ))}
          </div>
        )}
        {view === "room" && tblMode && (
          <>
            {tableOutlets.length > 1 && (
              <div role="tablist" aria-label="Outlet" className="-mx-3 mb-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
                {tableOutlets.map((o) => (
                  <button
                    key={o.c}
                    type="button"
                    role="tab"
                    aria-selected={o.c === curOutlet}
                    onClick={() => pickOutlet(o.c)}
                    className={`shrink-0 whitespace-nowrap rounded-xl px-4 py-2.5 text-[14px] font-semibold ${
                      o.c === curOutlet ? "bg-[#5f1c24] text-white" : "bg-white text-[#5f5544] ring-1 ring-black/10"
                    }`}
                  >
                    {o.n || o.c}
                  </button>
                ))}
              </div>
            )}
            {dirOk && (
              <button
                type="button"
                onClick={startDirect}
                className="mb-3 flex w-full items-center gap-3 rounded-xl bg-[#5f1c24] px-4 py-3.5 text-left text-white shadow-sm active:bg-[#4a151c]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[18px] font-bold leading-tight">Direct bill</span>
                  <span className="mt-0.5 block text-[12.5px] leading-snug text-white/75">No table: choose the items and the bill is made at once</span>
                </span>
                <span aria-hidden className="shrink-0 text-[24px] leading-none text-[#f5c26b]">&rsaquo;</span>
              </button>
            )}
            <input
              type="text"
              value={roomQ}
              onChange={(e) => setRoomQ(asciiText(e.target.value, 20))}
              placeholder="Table number"
              aria-label="Search table number"
              autoComplete="off"
              className={INPUT}
            />
            {tables.length === 0 ? (
              <p className="mt-8 text-center text-[15px] text-[#7a6f5c]">{tq ? `No table like "${roomQ}".` : "This outlet has no tables."}</p>
            ) : (
              <div className="mt-3 grid grid-cols-4 gap-2">
                {tables.slice(0, MAX_ROOM_TILES).map((x) => (
                  <button
                    key={x.no}
                    type="button"
                    disabled={x.st === 2 && !stlOn}
                    onClick={() => {
                      setTable(x.no);
                      setDirect(false);
                      setPax("");
                      setNotice("");
                      if (x.st === 2) {
                        // bill made: the only thing left for this table is its payment
                        setPayKey("");
                        setTxn("");
                        setRrn("");
                        setChq("");
                        setAlwOn(false);
                        setAlw("");
                        setPartOn(false);
                        setPart("");
                        setCrRoom("");
                        setCrQ("");
                        setBtcCode("");
                        setBtcQ("");
                        setDueFix(null);
                        go("settle");
                        return;
                      }
                      go("items");
                    }}
                    className={`relative min-w-0 rounded-xl px-1.5 py-2.5 text-center shadow-sm ring-1 ${
                      x.st === 2
                        ? stlOn
                          ? "bg-[#e3f3e8] ring-black/10 active:bg-[#cfe9d7]"
                          : "bg-[#ece7dc] text-[#9a917f] ring-black/10"
                        : x.st === 1
                          ? "bg-[#fff1d1] ring-[#e9b44c] active:bg-[#fbe5b0]"
                          : "bg-white ring-black/10 active:bg-[#fbf3e0]"
                    } ${table === x.no ? "outline outline-2 outline-[#e39a1b]" : ""}`}
                  >
                    {x.st === 1 && <span aria-hidden className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#e08a1a]" />}
                    <div className="text-[22px] font-bold leading-none">{x.no}</div>
                    {x.st === 1 ? (
                      <>
                        <div className="mt-1.5 text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[#9a5b00]">Running</div>
                        <div className={`mt-0.5 whitespace-nowrap font-bold tabular-nums leading-tight text-[#7a4300] ${x.amt >= 100000 ? "text-[11px] tracking-tight" : "text-[12.5px]"}`}>
                          {x.amt > 0 ? `Rs ${Math.round(x.amt).toLocaleString("en-IN")}` : "order"}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className={`mt-1.5 text-[11px] font-medium ${x.st === 2 && stlOn ? "text-[#1d6b3a]" : "text-[#8a7f6b]"}`}>
                          {x.st === 2 ? (stlOn ? "Settle bill" : "Bill pending") : "Free"}
                        </div>
                        <div className="mt-0.5 text-[11px] tabular-nums text-[#6b604d]">
                          {x.st !== 0 && x.amt > 0 ? `Rs ${Math.round(x.amt).toLocaleString("en-IN")}` : "\u00a0"}
                        </div>
                      </>
                    )}
                  </button>
                ))}
              </div>
            )}
            {tables.some((x) => x.st === 1) && (
              <p className="mt-3 flex items-start gap-1.5 text-[12px] leading-snug text-[#5f5544]">
                <span aria-hidden className="mt-[3px] h-2.5 w-2.5 shrink-0 rounded-full bg-[#e08a1a]" />
                <span>Running order: KOTs of the table with no bill yet. The amount is an estimate, before the bill is made.</span>
              </p>
            )}
            {tables.length > MAX_ROOM_TILES && (
              <p className="mt-3 text-center text-[13px] text-[#7a6f5c]">
                Showing {MAX_ROOM_TILES} of {tables.length} tables. Type the table number to find the others.
              </p>
            )}
          </>
        )}
        {view === "room" && !tblMode && (
          <>
            <input
              type="text"
              inputMode="numeric"
              value={roomQ}
              onChange={(e) => setRoomQ(asciiText(e.target.value, 20))}
              placeholder="Room number"
              aria-label="Search room number"
              autoComplete="off"
              className={INPUT}
            />
            {menu.rooms.length === 0 ? (
              <p className="mt-8 text-center text-[15px] text-[#7a6f5c]">No occupied room in the hotel right now.</p>
            ) : rooms.length === 0 ? (
              <p className="mt-8 text-center text-[15px] text-[#7a6f5c]">No occupied room like &quot;{roomQ}&quot;.</p>
            ) : (
              <div className="mt-3 grid grid-cols-3 gap-2">
                {rooms.slice(0, MAX_ROOM_TILES).map((r) => (
                  <button
                    key={r.no}
                    type="button"
                    onClick={() => {
                      setRoom(r.no);
                      setNotice("");
                      go("items");
                    }}
                    className={`flex min-w-0 flex-col rounded-xl px-2 py-2.5 text-left shadow-sm ring-1 ${
                      roomRuns(r) ? "bg-[#fff1d1] ring-[#e9b44c] active:bg-[#fbe5b0]" : "bg-white ring-black/10 active:bg-[#fbf3e0]"
                    } ${room === r.no ? "outline outline-2 outline-[#e39a1b]" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <span className="text-[23px] font-bold leading-none">{r.no}</span>
                      {roomRuns(r) && <span aria-hidden className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-[#e08a1a]" />}
                    </div>
                    <div className="mt-1.5 line-clamp-2 min-h-[28px] break-words text-[11.5px] leading-[14px] text-[#5f5544]">{r.name || "-"}</div>
                    <div className="mt-0.5 text-[11px] text-[#8a7f6b]">{r.pax ? `Pax ${r.pax}` : "\u00a0"}</div>
                    {roomRuns(r) && (
                      <div className="mt-1.5 border-t border-[#e9c46a] pt-1.5">
                        <div className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-[#9a5b00]">Running</div>
                        <div className="whitespace-nowrap text-[12.5px] font-bold tabular-nums leading-tight text-[#7a4300]">
                          {r.amt > 0 ? `Rs ${Math.round(r.amt).toLocaleString("en-IN")}` : "order"}
                        </div>
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
            {rooms.some(roomRuns) && (
              <p className="mt-3 flex items-start gap-1.5 text-[12px] leading-snug text-[#5f5544]">
                <span aria-hidden className="mt-[3px] h-2.5 w-2.5 shrink-0 rounded-full bg-[#e08a1a]" />
                <span>Running order: KOTs of the room with no bill yet. The amount is an estimate, before the bill is made.</span>
              </p>
            )}
            {rooms.length > MAX_ROOM_TILES && (
              <p className="mt-3 text-center text-[13px] text-[#7a6f5c]">
                Showing {MAX_ROOM_TILES} of {rooms.length} rooms. Type the room number to find the others.
              </p>
            )}
          </>
        )}

        {/* ---------------- Step 2: items ---------------- */}
        {view === "items" && !target && (
          <section className={`${CARD} text-center`}>
            <p role="alert" className="text-[15px] font-medium text-red-800">
              {direct && tblMode
                ? "A direct bill cannot be made in this outlet now. Choose a table."
                : tblMode
                ? `${whereNow} cannot take a KOT now (its bill is not settled, or it is no longer in the list).`
                : `${whereNow} is not in the hotel's occupied rooms any more.`}
            </p>
            <button type="button" onClick={() => go("room")} className={`${BTN_GOLD} mt-4`}>
              {tblMode ? "Choose the table" : "Choose the room"}
            </button>
          </section>
        )}
        {view === "items" && target && (
          <>
            <button type="button" onClick={() => go("room")} className="flex w-full items-center gap-2 rounded-xl bg-[#fff6e3] px-3 py-2 text-left active:bg-[#fbecc9]">
              <span className="text-[17px] font-bold">{whereNow}</span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-[#7a5410]">
                {tblMode
                  ? `${curOutletRec?.n || curOutlet}${tblRec?.st === 1 ? ` · running${tblRec.amt > 0 && !canBill ? ` Rs ${Math.round(tblRec.amt).toLocaleString("en-IN")}` : ""}` : ""}`
                  : `${roomRec?.name ?? ""}${roomRec && roomRuns(roomRec) ? ` · running${roomRec.amt > 0 ? ` Rs ${Math.round(roomRec.amt).toLocaleString("en-IN")}` : ""}` : ""}`}
              </span>
              <span className="shrink-0 text-[12.5px] font-medium text-[#8a5a0a] underline">Change</span>
            </button>
            {canBill && tblRec && (
              <button
                type="button"
                onClick={() => {
                  setNotice("");
                  setDiscOn(false);
                  setDisc("");
                  setGPhone("");
                  setGName("");
                  go("bill");
                }}
                className="mt-2 flex w-full items-center gap-3 rounded-xl bg-white px-3.5 py-2.5 text-left shadow-sm ring-1 ring-[#d9c9a3] active:bg-[#fbf3e0]"
              >
                <span className="min-w-0 flex-1 text-[14.5px] font-semibold">Make the bill of this table</span>
                {tblRec.amt > 0 && <span className="shrink-0 text-[13.5px] tabular-nums text-[#5f5544]">{money(tblRec.amt)}</span>}
                <span aria-hidden className="shrink-0 text-[18px] leading-none text-[#b07410]">&rsaquo;</span>
              </button>
            )}
            {(canShift || canKotShift) && tblRec && (
              <button
                type="button"
                onClick={() => {
                  setNotice("");
                  setSftTo("");
                  setSftKot("");
                  setSftMode("table");
                  go("shift");
                }}
                className="mt-2 flex w-full items-center gap-3 rounded-xl bg-white px-3.5 py-2.5 text-left shadow-sm ring-1 ring-[#d9c9a3] active:bg-[#fbf3e0]"
              >
                <span className="min-w-0 flex-1 text-[14.5px] font-semibold">
                  {canShift && canKotShift ? "Shift this table or one KOT" : canShift ? "Shift this table to another table" : "Shift one KOT to another table"}
                </span>
                <span aria-hidden className="shrink-0 text-[18px] leading-none text-[#b07410]">&rsaquo;</span>
              </button>
            )}

            {!tblMode && roomOutlets.length > 1 && (
              <div role="tablist" aria-label="Outlet" className="-mx-3 mt-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
                {roomOutlets.map((o) => (
                  <button
                    key={o.c}
                    type="button"
                    role="tab"
                    aria-selected={o.c === curOutlet}
                    onClick={() => pickOutlet(o.c)}
                    className={`shrink-0 whitespace-nowrap rounded-xl px-4 py-2.5 text-[14px] font-semibold ${
                      o.c === curOutlet ? "bg-[#5f1c24] text-white" : "bg-white text-[#5f5544] ring-1 ring-black/10"
                    }`}
                  >
                    {o.n || o.c}
                  </button>
                ))}
              </div>
            )}

            <input
              type="search"
              value={itemQ}
              onChange={(e) => {
                setItemQ(e.target.value);
                if (e.target.value.trim()) setGrp(""); // a search looks in every group
              }}
              placeholder="Search item"
              aria-label="Search item"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className={`${INPUT} mt-3`}
            />

            <div className="-mx-3 mt-2.5 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
              {[{ c: "", n: "All" }, ...(lines.length > 0 ? [{ c: "*", n: `Chosen (${lines.length})` }] : []), ...groupsHere].map((gp) => (
                <button
                  key={gp.c || "all"}
                  type="button"
                  aria-pressed={grp === gp.c}
                  onClick={() => {
                    setGrp(gp.c);
                    setItemQ("");
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-2 text-[13.5px] font-medium ${
                    grp === gp.c ? "bg-[#ef9f27] text-[#2b1d0e]" : "bg-white text-[#5f5544] ring-1 ring-black/10"
                  }`}
                >
                  {gp.n || gp.c}
                </button>
              ))}
            </div>

            {outletItems.length === 0 ? (
              <p className="mt-8 text-center text-[15px] text-[#7a6f5c]">This outlet has no items.</p>
            ) : found.length === 0 ? (
              <p className="mt-8 text-center text-[15px] text-[#7a6f5c]">No item found.</p>
            ) : (
              <ul className="mt-2.5 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
                {shown.map((it) => {
                  const l = cart[it.c];
                  return (
                    <li key={it.c} className={`border-b border-[#f0e9db] px-3 py-2 last:border-b-0 ${l ? "bg-[#fffaf0]" : ""}`}>
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-[15px] font-medium leading-snug">{it.n || it.c}</div>
                          <div className="mt-0.5 text-[12.5px] text-[#7a6f5c]">
                            {money(it.r)}
                            {l && (
                              <button
                                type="button"
                                onClick={() => setNoteFor(noteFor === it.c ? "" : it.c)}
                                className="ml-1 inline-block max-w-[150px] truncate px-2 py-1.5 align-middle text-[13.5px] font-medium text-[#8a5a0a] underline"
                              >
                                {l.m ? `note: ${l.m}` : "note"}
                              </button>
                            )}
                          </div>
                        </div>
                        {l ? (
                          <div className="flex shrink-0 items-center">
                            <button
                              type="button"
                              aria-label={`One less ${it.n}`}
                              onClick={() => setQty(it.c, -1)}
                              className="h-11 w-11 rounded-full bg-[#f1e9d8] text-2xl font-semibold leading-none text-[#241d12] active:bg-[#e4d8be]"
                            >
                              &minus;
                            </button>
                            <span aria-label="Quantity" className="w-9 text-center text-[17px] font-bold tabular-nums">
                              {l.q}
                            </span>
                            <button
                              type="button"
                              aria-label={`One more ${it.n}`}
                              onClick={() => setQty(it.c, 1)}
                              className="h-11 w-11 rounded-full bg-[#ef9f27] text-2xl font-semibold leading-none text-[#2b1d0e] active:bg-[#d98c1a]"
                            >
                              +
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Add ${it.n}`}
                            onClick={() => setQty(it.c, 1)}
                            className="h-11 w-11 shrink-0 rounded-full bg-[#f1e9d8] text-2xl font-semibold leading-none text-[#241d12] active:bg-[#e4d8be]"
                          >
                            +
                          </button>
                        )}
                      </div>
                      {l && noteFor === it.c && (
                        <input
                          type="text"
                          autoFocus
                          value={l.m}
                          onChange={(e) => {
                            const m = asciiText(e.target.value, 25);
                            setCart((old) => (old[it.c] ? { ...old, [it.c]: { ...old[it.c], m } } : old));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") setNoteFor("");
                          }}
                          placeholder="Remark for the kitchen (English, 25 letters)"
                          aria-label={`Remark for ${it.n}`}
                          autoComplete="off"
                          className="mt-2 block h-11 w-full rounded-lg border border-[#d9cdb8] bg-white px-3 text-[15px] outline-none focus:border-[#e39a1b]"
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {found.length > shown.length && (
              <p className="mt-3 text-center text-[13px] text-[#7a6f5c]">
                Showing {shown.length} of {found.length} items. Type to search, or pick a group.
              </p>
            )}

            {/* sticky bottom bar */}
            <div className="fixed inset-x-0 bottom-0 z-20 bg-[#5f1c24] px-3 pb-[calc(env(safe-area-inset-bottom)+10px)] pt-2.5 text-white shadow-[0_-4px_14px_rgba(0,0,0,0.25)]">
              <div className="mx-auto flex max-w-xl items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] text-white/70">
                    {qtySum} {qtySum === 1 ? "item" : "items"}
                  </div>
                  <div className="truncate text-[17px] font-semibold tabular-nums">{money(total)}</div>
                </div>
                <button
                  type="button"
                  disabled={!canReview}
                  onClick={() => {
                    setNoteFor("");
                    go("review");
                  }}
                  className="rounded-xl bg-[#ef9f27] px-7 py-3 text-[17px] font-semibold text-[#2b1d0e] active:bg-[#d98c1a] disabled:opacity-40"
                >
                  Review
                </button>
              </div>
            </div>
          </>
        )}

        {/* ---------------- Step 3: review ---------------- */}
        {view === "review" && (
          <>
            {req && (
              <div className="mb-3 rounded-xl bg-[#fff1d1] px-3.5 py-2.5 text-[13.5px] font-medium leading-snug text-[#7a4300] ring-1 ring-[#e9b44c]">
                A guest&apos;s order from the QR on Table {req.t}. Check it with the guest, change it if needed, then send it.
              </div>
            )}
            <section className={`${CARD} text-center`}>
              <div className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#b07410]">{isDir ? "No table · KOT and bill together" : tblMode ? "Check the table" : "Check the room"}</div>
              <div className="mt-1 text-[34px] font-bold leading-tight">{whereNow}</div>
              {tblMode ? (
                target ? (
                  <div className="mt-0.5 break-words text-[17px] font-medium text-[#5f5544]">
                    {curOutletRec?.n || curOutlet}
                    {tblRec?.st === 1 ? <span className="text-[13px] font-normal text-[#8a7f6b]"> &nbsp;KOT running</span> : null}
                  </div>
                ) : (
                  <div role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[14.5px] font-medium text-red-800">
                    This table cannot take a KOT now. Choose the table again.
                  </div>
                )
              ) : roomRec ? (
                <div className="mt-0.5 break-words text-[17px] font-medium text-[#5f5544]">
                  {roomRec.name || "-"}
                  {roomRec.pax ? <span className="text-[13px] font-normal text-[#8a7f6b]"> &nbsp;Pax {roomRec.pax}</span> : null}
                </div>
              ) : (
                <div role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[14.5px] font-medium text-red-800">
                  This room is not in the hotel&apos;s occupied rooms any more. Choose the room again.
                </div>
              )}
            </section>

            <section className="mt-3 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
              <ul>
                {lines.map((l) => (
                  <li key={l.it.c} className="flex items-start gap-3 border-b border-[#f0e9db] px-4 py-2.5">
                    <span className="w-8 shrink-0 text-[17px] font-bold tabular-nums">{l.q}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[15px] font-medium leading-snug">{l.it.n || l.it.c}</span>
                      <span className="block text-[12.5px] text-[#7a6f5c]">
                        {l.q} x {money(l.it.r)}
                        {l.m ? ` · ${l.m}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-[15px] font-semibold tabular-nums">{money(l.q * l.it.r)}</span>
                  </li>
                ))}
              </ul>
              <div className="flex items-baseline justify-between gap-3 px-4 py-3">
                <span className="text-[14px] text-[#5f5544]">
                  Total <span className="text-[12.5px] text-[#8a7f6b]">(before taxes)</span>
                </span>
                <span className="text-[20px] font-bold tabular-nums">{money(total)}</span>
              </div>
            </section>
            {gone > 0 && (
              <p className="mt-2 rounded-xl bg-[#fff6e3] px-3.5 py-2.5 text-[13.5px] text-[#7a5410]">
                {gone} chosen {gone === 1 ? "item is" : "items are"} not on the menu any more and {gone === 1 ? "is" : "are"} left out.
              </p>
            )}

            {askPax && (
              <>
                <label htmlFor="kot-pax" className="mt-4 block text-sm font-medium text-[#5f5544]">
                  Persons at the table (PAX){needPax ? "" : tblRec?.st === 1 ? " (blank = as before)" : " (optional)"}
                </label>
                <input
                  id="kot-pax"
                  type="text"
                  inputMode="numeric"
                  value={pax}
                  onChange={(e) => setPax(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))}
                  placeholder="e.g. 4"
                  autoComplete="off"
                  className={`${INPUT} mt-1`}
                />
              </>
            )}

            <label htmlFor="kot-note" className="mt-4 block text-sm font-medium text-[#5f5544]">
              Note for the kitchen (optional)
            </label>
            <input
              id="kot-note"
              type="text"
              value={note}
              onChange={(e) => setNote(asciiText(e.target.value, 25))}
              placeholder="English letters, up to 25"
              autoComplete="off"
              className={`${INPUT} mt-1`}
            />

            {cmpOk && !cmpOn && !hcOn && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setCmpOn(true);
                    setCmpRoom("");
                    setCmpQ("");
                  }}
                  className="text-[14.5px] font-semibold text-[#8a5a0a] underline underline-offset-4"
                >
                  Make this a complimentary KOT
                </button>
              </div>
            )}
            {cmpOk && cmpOn && menu && (
              <section className="mt-4 rounded-2xl bg-[#fff6e3] p-4 ring-1 ring-[#e9c46a]">
                <div className="text-[17px] font-bold text-[#7a5410]">Complimentary KOT</div>
                <p className="mt-0.5 text-[13.5px] text-[#7a5410]">These items will not be billed. Make one only when the manager has allowed it.</p>
                {tblMode ? (
                  <>
                    <div className="mt-3 text-[13px] font-medium text-[#5f5544]">For the guest of which room? (compulsory)</div>
                    {cmpRec && (
                      <div className="mt-2 rounded-xl bg-[#e9f6ed] px-3 py-2.5">
                        <div className="text-[20px] font-bold leading-tight">Room {cmpRec.no}</div>
                        <div className="break-words text-[14px] text-[#1d6b3a]">{cmpRec.name || "-"}</div>
                      </div>
                    )}
                    <input
                      type="text"
                      inputMode="numeric"
                      value={cmpQ}
                      onChange={(e) => setCmpQ(asciiText(e.target.value, 20))}
                      placeholder="Room number or guest name"
                      aria-label="Search room for the complimentary KOT"
                      autoComplete="off"
                      className={`${INPUT} mt-2`}
                    />
                    {(() => {
                      const q = cmpQ.trim().toLowerCase();
                      const list = q ? menu.rooms.filter((r) => r.no.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)) : menu.rooms;
                      if (list.length === 0) return <p className="mt-3 text-center text-[14.5px] text-[#7a6f5c]">No occupied room like &quot;{cmpQ}&quot;.</p>;
                      return (
                        <div className="mt-2 grid max-h-[300px] grid-cols-3 gap-2 overflow-y-auto pb-1">
                          {list.slice(0, MAX_ROOM_TILES).map((r) => (
                            <button
                              key={r.no}
                              type="button"
                              aria-pressed={cmpRoom === r.no}
                              onClick={() => {
                                setCmpRoom(r.no);
                                setNotice("");
                              }}
                              className={`min-w-0 rounded-xl px-2 py-2 text-left shadow-sm ring-1 ${
                                cmpRoom === r.no ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                              }`}
                            >
                              <div className="text-[21px] font-bold leading-none">{r.no}</div>
                              <div className={`mt-1 line-clamp-2 min-h-[28px] break-words text-[11.5px] leading-[14px] ${cmpRoom === r.no ? "text-white/85" : "text-[#5f5544]"}`}>
                                {r.name || "-"}
                              </div>
                            </button>
                          ))}
                        </div>
                      );
                    })()}
                  </>
                ) : (
                  <p className="mt-2 text-[15px] font-semibold text-[#1d6b3a]">For {whereNow}.</p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setCmpOn(false);
                    setCmpRoom("");
                    setCmpQ("");
                  }}
                  className="mt-3 text-[13.5px] font-medium text-[#5f5544] underline underline-offset-4"
                >
                  Not complimentary
                </button>
              </section>
            )}
            {hcOk && !hcOn && !cmpOn && (
              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setHcOn(true);
                    setHcCode("");
                    setHcQ("");
                  }}
                  className="text-[14.5px] font-semibold text-[#8a5a0a] underline underline-offset-4"
                >
                  Make this a House Consumption KOT
                </button>
              </div>
            )}
            {hcOk && hcOn && !cmpOn && menu && (
              <section className="mt-4 rounded-2xl bg-[#fff6e3] p-4 ring-1 ring-[#e9c46a]">
                <div className="text-[17px] font-bold text-[#7a5410]">House Consumption KOT</div>
                <p className="mt-0.5 text-[13.5px] text-[#7a5410]">Staff / owner food. These items will not be billed.</p>
                <div className="mt-3 text-[13px] font-medium text-[#5f5544]">In whose name? (compulsory)</div>
                {hcRec && (
                  <div className="mt-2 rounded-xl bg-[#e9f6ed] px-3 py-2.5">
                    <div className="break-words text-[19px] font-bold leading-tight text-[#1d6b3a]">{hcRec.n}</div>
                  </div>
                )}
                {menu.hc.length > 9 && (
                  <input
                    type="text"
                    value={hcQ}
                    onChange={(e) => setHcQ(asciiText(e.target.value, 20))}
                    placeholder="Search name"
                    aria-label="Search name for the House Consumption KOT"
                    autoComplete="off"
                    className={`${INPUT} mt-2`}
                  />
                )}
                {(() => {
                  const q = hcQ.trim().toLowerCase();
                  const list = q ? menu.hc.filter((x) => x.n.toLowerCase().includes(q)) : menu.hc;
                  if (list.length === 0) return <p className="mt-3 text-center text-[14.5px] text-[#7a6f5c]">No name like &quot;{hcQ}&quot;.</p>;
                  return (
                    <div className="mt-2 grid max-h-[300px] grid-cols-2 gap-2 overflow-y-auto pb-1">
                      {list.slice(0, MAX_ROOM_TILES).map((x) => (
                        <button
                          key={x.c}
                          type="button"
                          aria-pressed={hcCode === x.c}
                          onClick={() => {
                            setHcCode(x.c);
                            setNotice("");
                          }}
                          className={`min-w-0 break-words rounded-xl px-3 py-3 text-left text-[15.5px] font-semibold shadow-sm ring-1 ${
                            hcCode === x.c ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                          }`}
                        >
                          {x.n}
                        </button>
                      ))}
                    </div>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => {
                    setHcOn(false);
                    setHcCode("");
                    setHcQ("");
                  }}
                  className="mt-3 text-[13.5px] font-medium text-[#5f5544] underline underline-offset-4"
                >
                  Not House Consumption
                </button>
              </section>
            )}

            {isDir && (
              <>
                {(discOk || gOk) && <section className={`${CARD} mt-4 pt-1 text-center`}>{billExtras}</section>}
                <ul className="mt-3 list-disc space-y-1 pl-6 pr-1 text-[13.5px] text-[#5f5544]">
                  <li>The hotel computer takes a free table itself, saves the KOT and makes the bill at once.</li>
                  <li>The total above is before taxes. The bill amount comes back from the hotel computer.</li>
                  {gOk && <li>The guest&apos;s number goes only to the hotel computer. This phone does not keep it.</li>}
                </ul>
              </>
            )}

            {!online && (
              <div role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-600 px-4 py-3 text-[15px] font-semibold text-white">
                {isDir ? "Hotel computer is offline — the bill cannot be made now" : "Hotel computer is offline — the order will not print now"}
              </div>
            )}

            <button type="button" disabled={!target || lines.length === 0 || cmpBad || hcBad || (isDir && (discBad || gBad))} onClick={send} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
              {isDir
                ? discBad
                  ? "Type the discount %"
                  : gBad
                    ? "Type the guest's mobile number"
                    : isDisc
                      ? `Send & make the bill — ${discN}% discount`
                      : "Send & make the bill"
                : cmpBad
                ? "Choose the room"
                : hcBad
                  ? "Choose the name"
                  : isCmp
                    ? `Send complimentary KOT${cmpRec ? ` — Room ${cmpRec.no}` : ""}`
                    : isHc && hcRec
                      ? `Send House Consumption KOT — ${hcRec.n}`
                      : "Send KOT"}
            </button>
            <button type="button" onClick={() => go("items")} className={`${BTN_PLAIN} mt-3`}>
              Back
            </button>
          </>
        )}

        {/* ---------------- make the bill of a running table ---------------- */}
        {view === "bill" && (
          <>
            <section className={`${CARD} text-center`}>
              <div className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#b07410]">Make the bill</div>
              <div className="mt-1 text-[34px] font-bold leading-tight">Table {table}</div>
              <div className="mt-0.5 break-words text-[17px] font-medium text-[#5f5544]">{curOutletRec?.n || curOutlet}</div>
              {canBill && tblRec && tblRec.amt > 0 && (
                <div className="mt-3 rounded-xl bg-[#fff6e3] px-3 py-2.5">
                  <div className="text-[12.5px] text-[#7a5410]">KOTs on this table so far (with taxes)</div>
                  <div className="text-[24px] font-bold tabular-nums">{money(tblRec.amt)}</div>
                </div>
              )}
              {billExtras}
              {!canBill && (
                <div role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[14.5px] font-medium text-red-800">
                  {tblRec?.st === 2
                    ? "The bill of this table is already made. It is waiting for payment at the counter."
                    : "This table has no KOT to bill now."}
                </div>
              )}
            </section>
            <ul className="mt-3 list-disc space-y-1 pl-6 pr-1 text-[13.5px] text-[#5f5544]">
              <li>The bill is made and printed on the hotel computer.</li>
              <li>After the bill, this table takes no new KOT until the bill is settled at the counter.</li>
              {!(discOk && gOk) && (
                <li>
                  {discOk ? "The guest's name" : gOk ? "A discount" : "A discount or the guest's name"} can be put only on the hotel computer.
                </li>
              )}
              {gOk && <li>The guest's number goes only to the hotel computer. This phone does not keep it.</li>}
            </ul>
            {lines.length > 0 && (
              <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-[14.5px] font-medium text-red-800">
                {lines.length} chosen {lines.length === 1 ? "item is" : "items are"} not sent yet. Send that KOT first, or take the items out.
              </div>
            )}
            {!online && (
              <div role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-600 px-4 py-3 text-[15px] font-semibold text-white">
                Hotel computer is offline — the bill cannot be made now
              </div>
            )}
            <button type="button" disabled={!canBill || lines.length > 0 || discBad || gBad} onClick={sendBill} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
              {discBad ? "Type the discount %" : gBad ? "Type the guest's mobile number" : isDisc ? `Make bill — ${discN}% discount` : "Make bill"}
            </button>
            <button type="button" onClick={() => go(target ? "items" : "room")} className={`${BTN_PLAIN} mt-3`}>
              Back
            </button>
          </>
        )}

        {/* ---------------- shift a running table to a free table, or one KOT of it to another table ---------------- */}
        {view === "shift" && (
          <>
            <section className={`${CARD} text-center`}>
              <div className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#b07410]">{sftOne ? "Shift one KOT" : "Shift the table"}</div>
              <div className="mt-1 text-[34px] font-bold leading-tight">Table {table}</div>
              <div className="mt-0.5 break-words text-[17px] font-medium text-[#5f5544]">{curOutletRec?.n || curOutlet}</div>
              {(canShift || canKotShift) && tblRec && tblRec.amt > 0 && (
                <div className="mt-2 text-[14px] text-[#7a5410]">KOTs on this table so far: {money(tblRec.amt)}</div>
              )}
              {canShift && canKotShift && (
                <div role="tablist" aria-label="What to shift" className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-[#f1e9d8] p-1">
                  {(["table", "kot"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={sftMode === m}
                      onClick={() => {
                        setSftMode(m);
                        setSftTo("");
                        setSftKot("");
                        setNotice("");
                      }}
                      className={`rounded-lg py-2.5 text-[15px] font-semibold ${sftMode === m ? "bg-white text-[#2b1d0e] shadow-sm" : "text-[#5f5544]"}`}
                    >
                      {m === "table" ? "Whole table" : "One KOT"}
                    </button>
                  ))}
                </div>
              )}
            </section>
            {sftOne && (
              <section className={`${CARD} mt-3`}>
                <div className="text-[13px] font-medium text-[#5f5544]">Which KOT?</div>
                <div className="mt-2 space-y-2">
                  {tblKots.map((k) => (
                    <button
                      key={k.no}
                      type="button"
                      aria-pressed={sftKot === k.no}
                      onClick={() => {
                        setSftKot(k.no);
                        setNotice("");
                      }}
                      className={`block w-full rounded-xl px-3.5 py-2.5 text-left shadow-sm ring-1 ${
                        sftKot === k.no ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                      }`}
                    >
                      <span className="flex items-baseline gap-2">
                        <span className="text-[17px] font-bold">KOT {k.no}</span>
                        {k.tm && <span className={`text-[12.5px] ${sftKot === k.no ? "text-white/85" : "text-[#7a6f5c]"}`}>{k.tm}</span>}
                        {k.amt > 0 && <span className="ml-auto text-[14px] font-semibold tabular-nums">{money(k.amt)}</span>}
                      </span>
                      {k.it && <span className={`mt-0.5 block break-words text-[12.5px] leading-snug ${sftKot === k.no ? "text-white/85" : "text-[#5f5544]"}`}>{k.it}</span>}
                    </button>
                  ))}
                </div>
              </section>
            )}
            {canShift || canKotShift ? (
              <section className={`${CARD} mt-3`}>
                <div className="text-[13px] font-medium text-[#5f5544]">To which table? {sftOne ? "(free or running tables)" : "(free tables)"}</div>
                {sftTbls.length === 0 ? (
                  <p className="mt-3 text-center text-[14.5px] text-[#7a6f5c]">{sftOne ? "No other table in this outlet now." : "No free table in this outlet now."}</p>
                ) : (
                  <div className="mt-2 grid max-h-[320px] grid-cols-4 gap-2 overflow-y-auto pb-1">
                    {sftTbls.slice(0, MAX_ROOM_TILES).map((x) => (
                      <button
                        key={x.no}
                        type="button"
                        aria-pressed={sftTo === x.no}
                        aria-label={`Table ${x.no}${x.st === 1 ? " running" : " free"}`}
                        onClick={() => {
                          setSftTo(x.no);
                          setNotice("");
                        }}
                        className={`rounded-xl px-1 py-2.5 text-center shadow-sm ring-1 ${
                          sftTo === x.no ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : x.st === 1 ? "bg-[#fff6e3] ring-[#e9c46a] active:bg-[#fbecc9]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                        }`}
                      >
                        <span className="block text-[19px] font-bold leading-tight">{x.no}</span>
                        {sftOne && <span className={`block text-[10.5px] leading-tight ${sftTo === x.no ? "text-white/85" : "text-[#7a6f5c]"}`}>{x.st === 1 ? "running" : "free"}</span>}
                      </button>
                    ))}
                  </div>
                )}
                <ul className="mt-3 list-disc space-y-1 pl-5 text-[13px] text-[#5f5544]">
                  {sftOne ? (
                    <>
                      <li>Only this KOT goes to the new table. The other KOTs stay on Table {table}.</li>
                      <li>On a running table it is added to that table&apos;s order.</li>
                    </>
                  ) : (
                    <>
                      <li>All the KOTs of Table {table} go to the new table. Table {table} becomes free.</li>
                      <li>{canKotShift ? "To join a running table, shift the KOTs one by one (One KOT)." : "Two running tables can be joined only on the hotel computer."}</li>
                    </>
                  )}
                </ul>
              </section>
            ) : (
              <section className={`${CARD} mt-3 text-center`}>
                <p role="alert" className="text-[15px] font-medium text-red-800">Table {table} cannot be shifted now (it is not running any more).</p>
              </section>
            )}
            {lines.length > 0 && (
              <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-[14.5px] font-medium text-red-800">
                {lines.length} chosen {lines.length === 1 ? "item is" : "items are"} not sent yet. Send that KOT first, or take the items out.
              </div>
            )}
            {!online && (
              <div role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-600 px-4 py-3 text-[15px] font-semibold text-white">
                Hotel computer is offline — nothing can be shifted now
              </div>
            )}
            <button type="button" disabled={!sftReady || lines.length > 0} onClick={sendShift} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
              {sftReady && sftRec
                ? sftOne && sftKotRec
                  ? `Shift KOT ${sftKotRec.no} to Table ${sftRec.no}`
                  : `Shift Table ${table} to Table ${sftRec.no}`
                : sftOne && !sftKotRec
                  ? "Choose the KOT"
                  : "Choose the new table"}
            </button>
            <button type="button" onClick={() => go(target ? "items" : "room")} className={`${BTN_PLAIN} mt-3`}>
              Back
            </button>
          </>
        )}

        {/* ---------------- settle (take the payment of) a table's bill ---------------- */}
        {view === "settle" && (
          <>
            <section className={`${CARD} text-center`}>
              <div className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#1d6b3a]">Settle the bill</div>
              <div className="mt-1 text-[34px] font-bold leading-tight">Table {table}</div>
              <div className="mt-0.5 break-words text-[17px] font-medium text-[#5f5544]">{curOutletRec?.n || curOutlet}</div>
              {canSettle && due > 0 && (
                <div className="mt-3 rounded-xl bg-[#e9f6ed] px-3 py-2.5">
                  <div className="text-[12.5px] text-[#1d6b3a]">{(partOn && partOk) || (alwOn && alwOk) ? "Amount due on the bill" : "Amount to take"}</div>
                  <div className="text-[30px] font-bold tabular-nums leading-tight">{money(due)}</div>
                </div>
              )}
              {alwOk && due > 0 && !alwOn && (
                <button
                  type="button"
                  onClick={() => {
                    setAlwOn(true);
                    setAlw("");
                  }}
                  className="mt-3 block w-full text-[14.5px] font-semibold text-[#1d6b3a] underline underline-offset-4"
                >
                  Give an allowance
                </button>
              )}
              {alwOk && due > 0 && alwOn && (
                <div className="mt-3 text-left">
                  <label className="block">
                    <span className="text-[13px] font-medium text-[#5f5544]">Allowance on this bill (Rs., up to {alwMax})</span>
                    <input
                      value={alw}
                      onChange={(e) => setAlw((e.target.value.replace(/[^0-9.]/g, "").match(/^[0-9]{0,8}(\.[0-9]{0,2})?/) ?? [""])[0])}
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label="Allowance amount"
                      className={`${INPUT} text-[20px] font-bold tabular-nums`}
                    />
                  </label>
                  {isAlw ? (
                    <p className="mt-1.5 text-[14px] font-medium text-[#1d6b3a]">To take after the allowance: {money(netDue)}</p>
                  ) : alw.trim() !== "" ? (
                    <p role="alert" className="mt-1.5 text-[14px] font-medium text-red-700">
                      {Number(alw) > alwMax
                        ? `Not more than ${money(alwMax)} from the phone.`
                        : Number(alw) >= due
                          ? "The allowance must be less than the amount due."
                          : "Type the allowance."}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setAlwOn(false);
                      setAlw("");
                    }}
                    className="mt-2 text-[14px] font-semibold text-[#5f5544] underline underline-offset-4"
                  >
                    No allowance
                  </button>
                </div>
              )}
              {partOk && due > 0 && !partOn && (
                <button
                  type="button"
                  onClick={() => {
                    setPartOn(true);
                    setPart("");
                  }}
                  className="mt-3 block w-full text-[14.5px] font-semibold text-[#1d6b3a] underline underline-offset-4"
                >
                  Take a part payment
                </button>
              )}
              {partOk && due > 0 && partOn && (
                <div className="mt-3 text-left">
                  <label className="block">
                    <span className="text-[13px] font-medium text-[#5f5544]">Amount received now (Rs.)</span>
                    <input
                      value={part}
                      onChange={(e) => setPart((e.target.value.replace(/[^0-9.]/g, "").match(/^[0-9]{0,8}(\.[0-9]{0,2})?/) ?? [""])[0])}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={netDue.toFixed(2)}
                      aria-label="Amount received now"
                      className={`${INPUT} text-[20px] font-bold tabular-nums`}
                    />
                  </label>
                  {isPart ? (
                    <p className="mt-1.5 text-[14px] font-medium text-[#1d6b3a]">Balance after this: {money(netDue - partN)} — the bill stays open.</p>
                  ) : partBad && part.trim() !== "" ? (
                    <p role="alert" className="mt-1.5 text-[14px] font-medium text-red-700">
                      {Number(part) > netDue ? "More than the amount due on the bill." : "Type the amount received."}
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[13px] text-[#7a6f5c]">Less than {money(netDue)}; the rest stays due on the bill.</p>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPartOn(false);
                      setPart("");
                    }}
                    className="mt-2 text-[14px] font-semibold text-[#5f5544] underline underline-offset-4"
                  >
                    Take the full amount
                  </button>
                </div>
              )}
              {!canSettle && (
                <div role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[14.5px] font-medium text-red-800">
                  {tblRec?.st === 2
                    ? "Bill settlement from the phone is switched off at the hotel. Ask the cashier."
                    : "This table has no bill waiting for payment now."}
                </div>
              )}
            </section>

            {canSettle && (
              <>
                <h3 className="mt-4 text-[15px] font-semibold">Payment received by</h3>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {pays.map((p) => {
                    const on = payKey === p.k + p.c;
                    return (
                      <button
                        key={p.k + p.c}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setPayKey(p.k + p.c);
                          setNotice("");
                        }}
                        className={`min-w-0 rounded-xl px-2 py-3 text-center shadow-sm ring-1 ${
                          on ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                        }`}
                      >
                        {p.k !== "1" && (
                          <span className={`block text-[11px] font-medium ${on ? "text-white/80" : "text-[#8a7f6b]"}`}>
                            {p.k === "3" ? "Card" : p.k === "7" ? "e-Wallet" : p.k === "2" ? "With its number" : "Bank"}
                          </span>
                        )}
                        <span className="block break-words text-[16px] font-bold leading-tight">{p.k === "2" ? "Cheque / DD" : p.n}</span>
                      </button>
                    );
                  })}
                  {rcOk && (
                    <button
                      type="button"
                      aria-pressed={isRc}
                      onClick={() => {
                        setPayKey("5");
                        setNotice("");
                      }}
                      className={`min-w-0 rounded-xl px-2 py-3 text-center shadow-sm ring-1 ${
                        isRc ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                      }`}
                    >
                      <span className={`block text-[11px] font-medium ${isRc ? "text-white/80" : "text-[#8a7f6b]"}`}>To a room</span>
                      <span className="block break-words text-[16px] font-bold leading-tight">Room Credit</span>
                    </button>
                  )}
                  {btcOk && (
                    <button
                      type="button"
                      aria-pressed={isBtc}
                      onClick={() => {
                        setPayKey("4");
                        setNotice("");
                      }}
                      className={`min-w-0 rounded-xl px-2 py-3 text-center shadow-sm ring-1 ${
                        isBtc ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                      }`}
                    >
                      <span className={`block text-[11px] font-medium ${isBtc ? "text-white/80" : "text-[#8a7f6b]"}`}>To a company</span>
                      <span className="block break-words text-[16px] font-bold leading-tight">B.T.C.</span>
                    </button>
                  )}
                </div>

                {isBtc && menu && (
                  <div className="mt-3">
                    <h3 className="text-[15px] font-semibold">Bill to which account?</h3>
                    {btcRec && (
                      <div className="mt-2 rounded-xl bg-[#e9f6ed] px-3 py-2.5">
                        <div className="text-[12.5px] text-[#1d6b3a]">B.T.C. account</div>
                        <div className="break-words text-[18px] font-bold leading-tight">{btcRec.n}</div>
                      </div>
                    )}
                    <input
                      type="text"
                      value={btcQ}
                      onChange={(e) => setBtcQ(asciiText(e.target.value, 30))}
                      placeholder="Type the account name"
                      aria-label="Search account for B.T.C."
                      autoComplete="off"
                      autoCapitalize="characters"
                      className={`${INPUT} mt-2`}
                    />
                    {(() => {
                      const q = btcQ.trim().toLowerCase();
                      const list = q ? menu.btc.filter((a) => a.n.toLowerCase().includes(q)) : menu.btc;
                      if (list.length === 0) return <p className="mt-3 text-center text-[14.5px] text-[#7a6f5c]">No account like &quot;{btcQ}&quot;.</p>;
                      return (
                        <>
                          <div className="mt-2 max-h-[300px] space-y-1.5 overflow-y-auto pb-1">
                            {list.slice(0, MAX_BTC_ROWS).map((a) => (
                              <button
                                key={a.c}
                                type="button"
                                aria-pressed={btcCode === a.c}
                                onClick={() => {
                                  setBtcCode(a.c);
                                  setNotice("");
                                }}
                                className={`block w-full min-w-0 break-words rounded-xl px-3 py-2.5 text-left text-[15.5px] font-semibold shadow-sm ring-1 ${
                                  btcCode === a.c ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                                }`}
                              >
                                {a.n}
                              </button>
                            ))}
                          </div>
                          {list.length > MAX_BTC_ROWS && (
                            <p className="mt-1.5 text-[13px] text-[#7a6f5c]">
                              Showing {MAX_BTC_ROWS} of {list.length} accounts — type the name to find the others.
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}

                {isRc && menu && (
                  <div className="mt-3">
                    <h3 className="text-[15px] font-semibold">Post the bill to which room?</h3>
                    {rcRec && (
                      <div className="mt-2 rounded-xl bg-[#e9f6ed] px-3 py-2.5">
                        <div className="text-[20px] font-bold leading-tight">Room {rcRec.no}</div>
                        <div className="break-words text-[14px] text-[#1d6b3a]">{rcRec.name || "-"}</div>
                      </div>
                    )}
                    <input
                      type="text"
                      inputMode="numeric"
                      value={crQ}
                      onChange={(e) => setCrQ(asciiText(e.target.value, 20))}
                      placeholder="Room number or guest name"
                      aria-label="Search room for Room Credit"
                      autoComplete="off"
                      className={`${INPUT} mt-2`}
                    />
                    {(() => {
                      const q = crQ.trim().toLowerCase();
                      const list = q ? menu.rooms.filter((r) => r.no.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)) : menu.rooms;
                      if (list.length === 0) return <p className="mt-3 text-center text-[14.5px] text-[#7a6f5c]">No occupied room like &quot;{crQ}&quot;.</p>;
                      return (
                        <div className="mt-2 grid max-h-[300px] grid-cols-3 gap-2 overflow-y-auto pb-1">
                          {list.slice(0, MAX_ROOM_TILES).map((r) => (
                            <button
                              key={r.no}
                              type="button"
                              aria-pressed={crRoom === r.no}
                              onClick={() => {
                                setCrRoom(r.no);
                                setNotice("");
                              }}
                              className={`min-w-0 rounded-xl px-2 py-2 text-left shadow-sm ring-1 ${
                                crRoom === r.no ? "bg-[#1d6b3a] text-white ring-[#1d6b3a]" : "bg-white ring-black/10 active:bg-[#eef7f1]"
                              }`}
                            >
                              <div className="text-[21px] font-bold leading-none">{r.no}</div>
                              <div className={`mt-1 line-clamp-2 min-h-[28px] break-words text-[11.5px] leading-[14px] ${crRoom === r.no ? "text-white/85" : "text-[#5f5544]"}`}>
                                {r.name || "-"}
                              </div>
                            </button>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {!isRc && !isBtc && isChq && (
                  <label className="mt-3 block">
                    <span className="text-[13px] font-medium text-[#5f5544]">Cheque / DD No. (compulsory)</span>
                    <input
                      value={chq}
                      onChange={(e) => setChq(asciiText(e.target.value, 16))}
                      maxLength={16}
                      autoComplete="off"
                      autoCapitalize="characters"
                      aria-label="Cheque or DD number"
                      className={INPUT}
                    />
                  </label>
                )}

                {!isRc && !isBtc && payRec && payRec.k !== "1" && !isChq && (
                  <div className="mt-3 grid grid-cols-1 gap-2">
                    <label className="block">
                      <span className="text-[13px] font-medium text-[#5f5544]">Transaction ID {txnMust ? "(compulsory)" : "(if any)"}</span>
                      <input
                        value={txn}
                        onChange={(e) => setTxn(asciiText(e.target.value, 16))}
                        maxLength={16}
                        autoComplete="off"
                        autoCapitalize="characters"
                        className={INPUT}
                      />
                    </label>
                    <label className="block">
                      <span className="text-[13px] font-medium text-[#5f5544]">RRN No. {txnMust ? "(compulsory)" : "(if any)"}</span>
                      <input
                        value={rrn}
                        onChange={(e) => setRrn(asciiText(e.target.value, 12))}
                        maxLength={12}
                        autoComplete="off"
                        autoCapitalize="characters"
                        className={INPUT}
                      />
                    </label>
                  </div>
                )}
              </>
            )}

            <ul className="mt-3 list-disc space-y-1 pl-6 pr-1 text-[13.5px] text-[#5f5544]">
              {partOk ? (
                <>
                  <li>One payment mode at a time. The receipt is saved on the hotel computer; the table becomes free when the whole bill is paid.</li>
                  <li>A part payment leaves the bill open: take the balance later, here (in any mode) or at the counter.</li>
                  {counterTxt && <li>{counterTxt}: only at the counter.</li>}
                </>
              ) : (
                <>
                  <li>The full amount, in one payment mode. The receipt is saved on the hotel computer and the table becomes free.</li>
                  <li>{counterTxtPart}: only at the counter.</li>
                </>
              )}
            </ul>
            {!online && (
              <div role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-600 px-4 py-3 text-[15px] font-semibold text-white">
                Hotel computer is offline — the bill cannot be settled now
              </div>
            )}
            <button type="button" disabled={!stlReady} onClick={sendSettle} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
              {!(due > 0) || (isRc || isBtc ? false : !payRec)
                ? "Choose the payment mode"
                : isRc && !rcRec
                  ? "Choose the room"
                  : isBtc && !btcRec
                    ? "Choose the account"
                    : !isRc && !isBtc && chqBad
                    ? "Type the cheque / DD number"
                    : alwBad
                    ? "Type the allowance"
                    : partBad
                    ? "Type the amount received"
                    : isRc
                      ? `Post ${money(payNow)} to Room ${rcRec!.no}${isPart ? " (part)" : ""}`
                      : isBtc
                      ? `Bill ${money(payNow)} to ${btcRec!.n}${isPart ? " (part)" : ""}`
                      : isPart
                        ? `Take ${money(payNow)} — ${payLabel(payRec!)} (part)`
                        : `Settle ${money(payNow)} — ${payLabel(payRec!)}`}
            </button>
            <button type="button" onClick={() => go("room")} className={`${BTN_PLAIN} mt-3`}>
              Back
            </button>
          </>
        )}

        {/* ---------------- after Send ---------------- */}
        {view === "sent" && (
          <>
            {!active ? (
              <section className={`${CARD} text-center`}>
                <p className="text-[16px] text-[#5f5544]">Sending ...</p>
              </section>
            ) : active.st === "done" ? (
              <section className="rounded-2xl bg-emerald-600 p-6 text-center text-white shadow-sm">
                <div aria-hidden className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-white/20 text-4xl">
                  &#10003;
                </div>
                <h2 className="mt-3 text-[26px] font-bold leading-tight">
                  {active.sft ? (active.sk ? "KOT shifted" : "Table shifted") : active.stl ? (active.bal ? "Part payment received" : "Bill settled") : active.bill ? `Bill No. ${active.kot || "-"} made` : `${active.cmp ? "Complimentary " : active.hcn ? "House Consumption " : ""}KOT No. ${active.kot || "-"} saved`}
                </h2>
                <p className="mt-1 text-[19px] font-semibold">{active.sft ? (active.sk ? `KOT ${active.sk} of ${whereOf(active)} is now on Table ${active.kot || active.sft}` : `${whereOf(active)} is now Table ${active.kot || active.sft}`) : whereOf(active)}</p>
                {active.cmp && !active.bill && !active.stl && (
                  <p className="mt-1 text-[16px] font-medium">{active.cmp === "yes" ? "Not billed" : `Not billed · for ${active.cmp}`}</p>
                )}
                {active.hcn && !active.bill && !active.stl && <p className="mt-1 text-[16px] font-medium">Not billed · {active.hcn}</p>}
                {active.stl && (
                  <p className="mt-1 text-[16px] font-medium">
                    Receipt No. {active.kot || "-"}
                    {active.pmn ? ` · ${active.pmn}` : ""}
                  </p>
                )}
                {active.bill && active.pmn && <p className="mt-1 text-[16px] font-medium">{active.pmn}</p>}
                {active.dir && (
                  <p className="mt-1 text-[16px] font-medium">{active.dtb ? `On Table ${active.dtb} · payment to be taken` : "Settled on the hotel computer (auto settlement)"}</p>
                )}
                {(active.bill || active.stl) && active.amt && <p className="mt-2 text-[30px] font-bold tabular-nums leading-tight">{money(Number(active.amt) || 0)}</p>}
                {active.stl && active.bal && (
                  <p className="mt-2 rounded-xl bg-white/15 px-3 py-2 text-[16px] font-semibold">
                    Balance {money(Number(active.bal) || 0)} is still due — the bill is open.
                  </p>
                )}
                {active.msg && <p className="mt-3 rounded-xl bg-white px-3 py-2 text-[15px] font-semibold text-[#8c2f1f]">{active.msg}</p>}
              </section>
            ) : active.st === "fail" && askRate ? (
              // not a failure to worry about: the bill only waits for the rates typed below
              <section role="status" className="rounded-2xl bg-[#fff4d6] p-5 text-center shadow-sm ring-1 ring-[#e8c877]">
                <h2 className="text-[22px] font-bold leading-tight text-[#6b4a0c]">Rate needed for the bill</h2>
                <p className="mt-1 text-[16px] font-semibold text-[#6b4a0c]">{whereOf(active)}</p>
                <p className="mt-2 text-[14.5px] text-[#5f5544]">Nothing is billed yet. Type the rate below and the bill is made.</p>
              </section>
            ) : active.st === "fail" ? (
              <section role="alert" className="rounded-2xl bg-red-600 p-6 text-center text-white shadow-sm">
                <h2 className="text-[24px] font-bold leading-tight">{active.sft ? (active.sk ? "KOT not shifted" : "Table not shifted") : active.stl ? "Bill not settled" : active.bill ? "Bill not made" : "KOT not saved"}</h2>
                <p className="mt-1 text-[17px] font-semibold">{whereOf(active)}</p>
                {active.dir && active.dtb && (
                  <p className="mt-3 rounded-xl bg-white px-3 py-2 text-[15px] font-semibold text-[#8c2f1f]">
                    The items are saved as a KOT on Table {active.dtb}. Do not send them again: make the bill from that table.
                  </p>
                )}
                <p className="mt-3 break-words text-[16px]">{active.msg || (active.sft ? (active.sk ? "The hotel computer did not shift the KOT." : "The hotel computer did not shift the table.") : active.stl ? "The hotel computer did not settle the bill." : active.bill ? "The hotel computer did not make the bill." : "The hotel computer refused the order.")}</p>
              </section>
            ) : active.st === "lost" || active.st === "neterr" ? (
              <section role="alert" className="rounded-2xl border-2 border-red-500 bg-white p-6 text-center shadow-sm">
                <h2 className="text-[22px] font-bold leading-tight text-red-700">Not delivered. Send again</h2>
                <p className="mt-1 text-[16px] font-semibold">{whereOf(active)}</p>
                <p className="mt-2 text-[14.5px] text-[#5f5544]">
                  {active.st === "neterr"
                    ? active.msg || "The order did not reach the server. Check the internet on this phone."
                    : "The server was restarted before the hotel computer took the order."}
                </p>
                {active.body && (
                  <button type="button" onClick={() => void post(active.body!)} className={`${BTN_GOLD} mt-4`}>
                    Send again
                  </button>
                )}
              </section>
            ) : (
              <section className={`${CARD} p-6 text-center`}>
                <div aria-hidden className="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-[#f1e9d8] border-t-[#ef9f27]" />
                <h2 className="mt-4 text-[22px] font-bold">Sending ...</h2>
                <p className="mt-1 text-[16px] font-semibold">{whereOf(active)}</p>
                <p className="mt-2 text-[14.5px] text-[#5f5544]">
                  {active.st === "send"
                    ? "Going to the server."
                    : active.sft
                      ? active.sk ? "Waiting for the hotel computer to shift the KOT." : "Waiting for the hotel computer to shift the table."
                    : active.stl
                      ? "Waiting for the hotel computer to save the receipt."
                    : active.dir
                      ? "Waiting for the hotel computer to save the KOT and make the bill."
                    : active.bill
                      ? "Waiting for the hotel computer to make and print the bill."
                      : "Waiting for the hotel computer to save and print it."}
                </p>
                {active.st === "wait" && !online && (
                  <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[14.5px] font-medium text-red-800">
                    Hotel computer is offline — the order has not printed. If it stays like this, tell the kitchen directly.
                  </p>
                )}
              </section>
            )}

            {active?.st === "done" && active.stl && active.bal && active.tbl && tblMode ? (
              <>
                <button type="button" onClick={() => openSettle(active.tbl!, Number(active.bal) || 0)} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
                  Take the balance {money(Number(active.bal) || 0)}
                </button>
                <button type="button" onClick={newOrder} className={`${BTN_PLAIN} mt-3`}>
                  New order
                </button>
              </>
            ) : active?.st === "done" && active.dir ? (
              <>
                {active.dtb && stlOn && active.o === curOutlet && (
                  // the table shows its bill once the hotel computer has sent its tables again (a few seconds)
                  <button
                    type="button"
                    disabled={menu.tables.find((x) => x.o === curOutlet && x.no === active.dtb)?.st !== 2}
                    onClick={() => openSettle(active.dtb!, Number(active.amt) || 0)}
                    className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}
                  >
                    Take the payment {active.amt ? money(Number(active.amt) || 0) : ""}
                  </button>
                )}
                {dirOk && active.o === curOutlet ? (
                  <button type="button" onClick={startDirect} className={`${active.dtb && stlOn ? BTN_PLAIN : BTN_GOLD + " py-4 text-[19px]"} ${active.dtb && stlOn ? "mt-3" : "mt-4"}`}>
                    Next direct bill
                  </button>
                ) : null}
                <button type="button" onClick={newOrder} className={`${BTN_PLAIN} mt-3`}>
                  Tables
                </button>
              </>
            ) : active?.st === "done" ? (
              <>
                {/* a counter that bills without tables: after the payment, the next customer's bill */}
                {dirOk && active.stl && active.o === curOutlet ? (
                  <>
                    <button type="button" onClick={startDirect} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
                      Next direct bill
                    </button>
                    <button type="button" onClick={newOrder} className={`${BTN_PLAIN} mt-3`}>
                      Tables
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={newOrder} className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}>
                    New order
                  </button>
                )}
                {menu.pend && !active.bill && !active.stl && !active.sft && !active.cmp && !active.hcn && (
                  <button type="button" onClick={() => go("status")} className={`${BTN_PLAIN} mt-3`}>
                    Order status in the kitchen
                  </button>
                )}
              </>
            ) : (
              <>
                {active && askRate && active.rt && (
                  <section className={`${CARD} mt-4`}>
                    <h3 className="text-[18px] font-bold leading-tight text-[#241d12]">Type the rate</h3>
                    <p className="mt-1 text-[14px] text-[#5f5544]">
                      {active.rt.length === 1 ? "This item has no rate in this outlet." : "These items have no rate in this outlet."} Type the rate of one piece; the bill is made with it.
                    </p>
                    {active.rt.map((x) => {
                      const v = rateIn[x.c] ?? "";
                      return (
                        <label key={x.c} className="mt-3 block text-left">
                          <span className="text-[15px] font-semibold text-[#241d12]">
                            {x.n || "Item"}
                            {x.q ? <span className="font-medium text-[#5f5544]"> &times; {x.q}</span> : null}
                          </span>
                          <input
                            value={v}
                            onChange={(e) => {
                              const t = (e.target.value.replace(/[^0-9.]/g, "").match(/^[0-9]{0,6}(\.[0-9]{0,2})?/) ?? [""])[0];
                              setRateIn((m) => ({ ...m, [x.c]: t }));
                            }}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="Rate"
                            aria-label={`Rate of ${x.n || "the item"}`}
                            className={`${INPUT} mt-1 text-[20px] font-bold tabular-nums`}
                          />
                          {rateOk(v) && Number(x.q) > 0 && (
                            <span className="mt-1 block text-[13.5px] font-medium text-[#7a5410]">Amount {money(Number(v) * Number(x.q))}</span>
                          )}
                        </label>
                      );
                    })}
                    <button
                      type="button"
                      disabled={!active.rt.every((x) => rateOk(rateIn[x.c]))}
                      onClick={() => sendRates(active)}
                      className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}
                    >
                      Make the bill
                    </button>
                  </section>
                )}
                {active?.st === "fail" && active.dir && active.dtb && tblMode && active.o === curOutlet && (
                  <button
                    type="button"
                    onClick={() => {
                      tryRef.current = null;
                      setDirect(false);
                      setTable(active.dtb!);
                      setPax("");
                      setNotice("");
                      go("items");
                    }}
                    className={`${BTN_GOLD} mt-4 py-4 text-[19px]`}
                  >
                    Open Table {active.dtb}
                  </button>
                )}
                {(active?.st === "fail" || active?.st === "neterr") && !(active.dir && active.dtb) && (
                  <button
                    type="button"
                    onClick={() => {
                      // refused for the amount: the hotel sent what is really due on the bill
                      if (active.stl && active.st === "fail" && active.tbl && Number(active.amt) > 0) {
                        setDueFix({ o: curOutlet, no: active.tbl, amt: Number(active.amt) });
                      }
                      go(active.stl ? "settle" : active.bill && !active.dir ? "bill" : active.sft ? "shift" : "review");
                    }}
                    className={`${BTN_PLAIN} mt-4`}
                  >
                    {(active.bill && !active.dir) || active.stl || active.sft ? "Back" : "Back to the order"}
                  </button>
                )}
                {active && active.st !== "send" && (
                  <button type="button" onClick={newOrder} className={`${BTN_PLAIN} mt-3`}>
                    New order
                  </button>
                )}
              </>
            )}
          </>
        )}

        {/* ---------------- status: the KOTs waiting in the kitchen ---------------- */}
        {view === "status" && menu.pend && (
          <>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="text-[18px] font-semibold">Orders in the kitchen</h2>
                <p className="text-[12.5px] text-[#7a6f5c]">
                  {dlyMin > 0
                    ? `Delay after ${dlyMin} min${rptMin > 0 ? ` · repeat delay after ${dlyMin + rptMin} min` : ""}`
                    : "No delay time is set at the hotel."}
                </p>
                {dlyMin > 0 && snd && (
                  <p className="mt-0.5 text-[12px] leading-snug text-[#7a6f5c]">
                    {push === "on"
                      ? "For orders sent from this phone. App open: the tone (media volume). App closed: a notification."
                      : "The tone is for orders sent from this phone. Keep this app open and the media volume up."}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => pickSnd(!snd)}
                aria-pressed={snd}
                className={`shrink-0 rounded-full px-3.5 py-2 text-[13px] font-semibold ring-1 ${
                  snd ? "bg-[#5f1c24] text-white ring-[#5f1c24]" : "bg-white text-[#6b604d] ring-[#d9cdb8]"
                }`}
              >
                {snd ? "Tone on" : "Tone off"}
              </button>
            </div>
            {dlyMin <= 0 && (
              <div role="alert" className="mt-3 rounded-xl bg-[#fff1d1] px-3.5 py-2.5 text-[13.5px] leading-snug text-[#7a4300] ring-1 ring-[#e9b44c]">
                <b>The delay tone is off:</b> the hotel has not set after how many minutes an order is late. Set it on the hotel computer:
                UTILITY &gt; System Parameter &gt; SMS Feature &gt; Sound SMS &gt; &quot;Delay order in Minute&quot; and &quot;Repeat Delay order&quot;.
              </div>
            )}
            {snd && (dlyMin > 0 || reqOn) && (
              <div className="mt-3 flex items-center gap-3 rounded-xl bg-white px-3.5 py-2.5 shadow-sm ring-1 ring-black/5">
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold">Alarm when the app is closed</div>
                  <div className="mt-0.5 text-[12px] leading-snug text-[#7a6f5c]">
                    {push === "on"
                      ? "On. This phone gets a notification with sound when your order is late, even with the app closed or the screen off."
                      : push === "blocked"
                        ? "Notifications are blocked for this app in the phone's settings. Allow them there, then turn this on."
                        : push === "none"
                          ? "Not available in this browser. On an iPhone: add Staff KOT to the Home Screen and open it from there."
                          : "Get a notification with sound when your order is late, even with the app closed or the screen off."}
                  </div>
                  {pushMsg && (
                    <div role="alert" className="mt-1 text-[12px] leading-snug text-red-700">
                      {pushMsg}
                    </div>
                  )}
                  {push === "on" && (
                    <div className="mt-1.5 text-[12.5px] leading-snug">
                      <button type="button" onClick={() => void pushTest()} className="font-semibold text-[#5f1c24] underline underline-offset-2">
                        Send a test notification
                      </button>
                      {pushInfo && <span role="status" className="ml-2 font-medium text-emerald-700">{pushInfo}</span>}
                    </div>
                  )}
                  {push === "on" &&
                    pushLast &&
                    (() => {
                      const l = pushLast;
                      const what = l.what === "test" ? "Test" : l.what === "guest request" ? "Guest request" : "Delay alarm";
                      // the server's clock and the phone's may differ: the age is counted on the server's
                      const when = clock(Date.now() - (l.now - l.at));
                      const age = l.now - l.at;
                      let cls = "text-emerald-700";
                      let txt = "this phone showed it.";
                      let more = "No sound? Check the phone: notification sound of this app, volume, Do not disturb.";
                      const late = l.ack === true && l.ackAt > 0 ? l.ackAt - l.at : 0;
                      if (l.r === "sent" && late > 60_000) {
                        // sent in time, but the phone showed it only when it was woken
                        cls = "text-red-700";
                        txt = `this phone showed it ${Math.round(late / 60_000)} min late (at ${clock(Date.now() - (l.now - l.ackAt))}).`;
                        more =
                          "The phone held it back while it was idle: in the phone's Settings > Apps set Battery to Unrestricted for " +
                          "Chrome and for Staff KOT (not Sleeping / Deep sleeping), and turn off Power saving / Data saver.";
                      } else if (l.r === "") {
                        cls = "text-[#7a6f5c]";
                        txt = "being sent ...";
                        more = "";
                      } else if (l.r !== "sent") {
                        cls = "text-red-700";
                        txt = `the server could not send it${l.why ? " (" + l.why + ")" : ""}.`;
                        more = "Turn the alarm off and on again.";
                      } else if (l.ack === false) {
                        cls = "text-red-700";
                        txt = `it reached this phone, but the phone could not show it${l.err ? " (" + l.err + ")" : ""}.`;
                        more = "Allow notifications for this app in the phone's settings.";
                      } else if (l.ack === null && age < 25_000) {
                        cls = "text-[#7a6f5c]";
                        txt = "sent, waiting for the phone ...";
                        more = "";
                      } else if (l.ack === null) {
                        cls = "text-red-700";
                        txt = "sent, but this phone did not take it.";
                        more =
                          "The phone is holding it back: turn off Power saving / Data saver, and in the phone's Settings > Apps set Battery to " +
                          "Unrestricted for Staff KOT and for Chrome (not Sleeping / Deep sleeping). Then send a test again.";
                      }
                      return (
                        <div role="status" className={`mt-1.5 text-[12px] leading-snug ${cls}`}>
                          <b>
                            Last notification ({what}, {when}):
                          </b>{" "}
                          {txt} {more}
                        </div>
                      );
                    })()}
                </div>
                {push !== "none" && (
                  <button
                    type="button"
                    disabled={push === "busy"}
                    aria-pressed={push === "on"}
                    onClick={() => (push === "on" ? void pushOff() : void pushRegister(true))}
                    className={`shrink-0 rounded-full px-3.5 py-2 text-[13px] font-semibold ring-1 disabled:opacity-50 ${
                      push === "on" ? "bg-[#178a36] text-white ring-[#178a36]" : "bg-white text-[#5f1c24] ring-[#5f1c24]"
                    }`}
                  >
                    {push === "on" ? "On" : push === "busy" ? "Wait ..." : "Turn on"}
                  </button>
                )}
              </div>
            )}
            <div role="tablist" aria-label="Which orders" className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-[#d3d8e1] p-1">
              {[false, true].map((all) => (
                <button
                  key={all ? "all" : "mine"}
                  type="button"
                  role="tab"
                  aria-selected={stAll === all}
                  onClick={() => setStAll(all)}
                  className={`rounded-lg py-2.5 text-[15px] font-semibold ${stAll === all ? "bg-white text-[#2b1d0e] shadow-sm" : "text-[#6b604d]"}`}
                >
                  {all ? `All orders (${pendNow.length})` : `My orders (${myPend.length})`}
                </button>
              ))}
            </div>
            {!online && (
              <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13.5px] font-medium text-red-800">
                Hotel computer is offline — this list is as it was when it last answered.
              </p>
            )}
            {stList.length === 0 ? (
              <div className="mt-8 text-center">
                <p className="text-[16px] font-semibold text-[#5f5544]">{stAll ? "No order pending" : "No order of this phone is waiting in the kitchen"}</p>
                <p className="mx-auto mt-2 max-w-sm text-[13.5px] leading-relaxed text-[#7a6f5c]">
                  An order shows here from the moment its KOT is saved until it is delivered (released) or its bill is made.
                </p>
              </div>
            ) : (
              <ul className="mt-3 space-y-3">
                {stList.map((x) => {
                  const head =
                    x.band >= 3 ? "bg-red-800 text-white" : x.band === 2 ? "bg-red-600 text-white" : x.band === 1 ? "bg-[#ef9f27] text-[#2b1d0e]" : "bg-emerald-600 text-white";
                  const olt = menu.outlets.length > 1 ? menu.outlets.find((o) => o.c === x.o)?.n : "";
                  // order clearance: where the hotel takes it from a phone and sent the id of every line
                  const canDlv = x.ids.length > 0 && x.ids.length === x.it.length && !!menu.outlets.find((o) => o.c === x.o)?.f.includes("V");
                  const nDone = x.dn.filter(Boolean).length;
                  const open = canDlv && dlvKey === x.key;
                  const busy = dlvBusy.has(x.key);
                  const sel = dlvSel.filter((id) => x.ids.includes(id) && !x.dn[x.ids.indexOf(id)]);
                  return (
                    <li key={x.key} className={`overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ${x.band >= 2 ? "ring-red-300" : "ring-black/5"}`}>
                      <div className={`flex items-center gap-3 px-3.5 py-2.5 ${head}`}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[18px] font-bold leading-tight">{placeOf(x)}</span>
                          <span className="block truncate text-[12.5px] opacity-90">
                            KOT {x.no} · {x.tm}
                            {olt ? ` · ${olt}` : ""}
                            {stAll && x.mine ? " · yours" : ""}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-[22px] font-bold tabular-nums leading-none">{hhmm(x.min)}</span>
                          <span className="mt-0.5 block text-[10.5px] font-bold uppercase tracking-wide">
                            {x.band >= 3 ? "Repeat delay" : x.band === 2 ? "Order delay" : "Waiting"}
                          </span>
                        </span>
                      </div>
                      {x.it.length > 0 && !open && (
                        <ul className="px-3.5 py-2 text-[15px] leading-snug">
                          {x.it.map((l, i) => (
                            <li key={i} className={`break-words py-0.5 ${canDlv && x.dn[i] ? "text-[#9a8f7c] line-through" : ""}`}>
                              {l}
                            </li>
                          ))}
                        </ul>
                      )}
                      {canDlv && !open && (
                        <div className="flex items-center gap-3 border-t border-[#f0e9db] px-3.5 py-2.5">
                          <span className="min-w-0 flex-1 text-[12.5px] font-medium text-[#7a6f5c]">
                            {busy ? "Sending to the hotel ..." : nDone > 0 ? `${nDone} of ${x.it.length} delivered` : ""}
                          </span>
                          <button
                            type="button"
                            disabled={busy || !online}
                            onClick={() => {
                              setDlvSel([]);
                              setDlvKey(x.key);
                            }}
                            className="shrink-0 rounded-full bg-[#178a36] px-5 py-2 text-[14.5px] font-semibold text-white active:bg-[#126c2a] disabled:opacity-50"
                          >
                            Deliver
                          </button>
                        </div>
                      )}
                      {open && (
                        <div className="px-3.5 pb-3.5 pt-2.5">
                          <p className="text-[13px] font-semibold text-[#5f5544]">Tick the items delivered, or deliver the whole KOT.</p>
                          <ul className="mt-1 divide-y divide-[#f0e9db]">
                            {x.it.map((l, i) => {
                              const id = x.ids[i];
                              const done = x.dn[i];
                              return (
                                <li key={id}>
                                  <label className="flex items-center gap-3 py-2.5 text-[15.5px] leading-snug">
                                    <input
                                      type="checkbox"
                                      className="h-6 w-6 shrink-0 accent-[#178a36]"
                                      checked={done || sel.includes(id)}
                                      disabled={done}
                                      onChange={() => setDlvSel((v) => (v.includes(id) ? v.filter((y) => y !== id) : [...v, id]))}
                                    />
                                    <span className={`min-w-0 flex-1 break-words ${done ? "text-[#9a8f7c] line-through" : ""}`}>{l}</span>
                                    {done && <span className="shrink-0 text-[12px] font-semibold text-emerald-700">Delivered</span>}
                                  </label>
                                </li>
                              );
                            })}
                          </ul>
                          <div className="mt-2 grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={sel.length === 0}
                              onClick={() => sendDeliver(x, sel)}
                              className="rounded-xl bg-white px-3 py-3 text-[14.5px] font-semibold text-[#178a36] ring-1 ring-[#178a36] disabled:opacity-40"
                            >
                              Deliver ticked ({sel.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => sendDeliver(x, [])}
                              className="rounded-xl bg-[#178a36] px-3 py-3 text-[14.5px] font-semibold text-white active:bg-[#126c2a]"
                            >
                              {nDone > 0 ? "Deliver the rest" : "Deliver whole KOT"}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setDlvKey("");
                              setDlvSel([]);
                            }}
                            className="mt-2 w-full rounded-xl py-2.5 text-[14px] font-semibold text-[#6b604d]"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-4 text-[12px] leading-relaxed text-[#7a6f5c]">
              The time is counted on the hotel computer&apos;s clock, as on its kitchen display. The tone sounds for your own orders, once at
              Order Delay and once at Repeat Delay, while this app is open on the screen.
            </p>
          </>
        )}

        {/* ---------------- recent ---------------- */}
        {view === "recent" && (
          <>
            <h2 className="text-[18px] font-semibold">Orders sent from this phone</h2>
            <p className="text-[12.5px] text-[#7a6f5c]">Last 12 hours, newest first.</p>
            {recentNow.length === 0 ? (
              <p className="mt-8 text-center text-[15px] text-[#7a6f5c]">Nothing sent yet.</p>
            ) : (
              <ul className="mt-3 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
                {recentNow.map((r) => (
                  <li key={r.cid} className="border-b border-[#f0e9db] px-4 py-3 last:border-b-0">
                    <div className="flex items-center gap-3">
                      <span className="shrink-0 whitespace-nowrap text-[12.5px] tabular-nums text-[#7a6f5c]">{clock(r.at)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[16px] font-bold">{whereOf(r)}</span>
                        <span className="block text-[12.5px] text-[#7a6f5c]">
                          {r.dlv
                            ? `KOT ${r.sk ?? ""} · ${r.dlv === "all" ? "delivered" : `${r.dlv} ${r.dlv === "1" ? "item" : "items"} delivered`}`
                            : r.sft
                            ? r.sk ? `KOT ${r.sk} to Table ${r.sft}` : `Shift to Table ${r.sft}`
                            : r.stl
                            ? `${r.bal ? "Part payment" : "Settlement"}${r.pmn ? " · " + r.pmn : ""}${r.st === "done" && r.amt ? " · " + money(Number(r.amt) || 0) : ""}`
                            : r.bill
                              ? `Bill${r.dir && r.dtb ? " · Table " + r.dtb : ""}${r.pmn ? " · " + r.pmn : ""}${r.amt ? " · " + money(Number(r.amt) || 0) : ""}`
                              : `${r.cmp ? "Complimentary" + (r.cmp === "yes" ? "" : " for " + r.cmp) + " · " : r.hcn ? "House Consumption " + r.hcn + " · " : ""}${r.n} ${r.n === 1 ? "item" : "items"}`}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-semibold ${
                          r.st === "done"
                            ? "bg-emerald-100 text-emerald-800"
                            : r.st === "wait" || r.st === "send"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-red-100 text-red-800"
                        }`}
                      >
                        {r.st === "done"
                          ? r.dlv ? "Delivered" : r.sft ? "Shifted" : `${r.stl ? "Rcpt" : r.bill ? "Bill" : "KOT"} ${r.kot || "-"}`
                          : r.st === "wait" || r.st === "send"
                            ? "Waiting"
                            : r.st === "fail"
                              ? r.dlv ? "Not marked" : r.sft ? "Not shifted" : r.stl ? "Not settled" : r.bill ? "Not made" : "Not saved"
                              : "Not sent"}
                      </span>
                    </div>
                    {r.st === "fail" && r.msg && <p className="mt-1.5 break-words text-[13px] text-red-700">{r.msg}</p>}
                    {(r.st === "lost" || r.st === "neterr") && r.body && (
                      <button type="button" onClick={() => void post(r.body!)} className="mt-2 rounded-lg bg-[#ef9f27] px-4 py-2 text-[14px] font-semibold text-[#2b1d0e] active:bg-[#d98c1a]">
                        Send again
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </main>
  );
}
