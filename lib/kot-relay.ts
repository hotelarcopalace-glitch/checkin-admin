/**
 * Room Service KOT relay: a waiter's phone (/kot/<code>) sends a food order for an occupied
 * room; checkin.exe at the hotel picks it up within seconds (long poll), saves it as a KOT,
 * prints it in the kitchen and answers with the KOT number, which the phone then shows.
 *
 * Same rule as lib/guest-relay.ts: everything lives ONLY in this process's memory. Nothing is
 * written to Postgres, to disk or to a log (the hotel's state carries guest names). It works
 * because production is a single `next start` process (Linode); a restart drops what is
 * waiting, the hotel is then told to send its state again (needState) and a phone sees its
 * order as "lost" and offers to send it again.
 *
 * Three codes, no hotel registry (the same in the desktop program, byte for byte):
 *   KEY   (24 chars)  secret, lives only on the hotel PC.          header X-Hotel-Key
 *   SKEY  (16 chars)  staff key, given to the waiters' phones:     header X-Staff-Key
 *                     kotDerive("checkin-kot-staff:", KEY, 16)
 *   CODE  (12 chars)  public, in the URL:
 *                     kotDerive("checkin-kot-code:", SKEY, 12)
 * A request is the hotel if CODE == code(staff(KEY)), staff if CODE == code(SKEY).
 */

import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const KOT_CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;
export const KOT_SKEY_RE = /^[A-HJ-NP-Z2-9]{16}$/;
export const KOT_KEY_RE = /^[A-HJ-NP-Z2-9]{24}$/;
/** A guest's token: one stay in one room, made by the hotel program (never derivable here: it needs KEY). */
export const KOT_GTOKEN_RE = /^[A-HJ-NP-Z2-9]{8}$/;

/** n characters of ALPHABET from sha256(label + input), the string hashed as latin1. */
export function kotDerive(label: string, input: string, n: number): string {
  const h = createHash("sha256").update(label + input, "latin1").digest();
  let c = "";
  for (let i = 0; i < n; i++) c += ALPHABET[h[i] & 31];
  return c;
}

/** The staff key of a hotel key. */
export function kotStaffKey(key: string): string {
  return kotDerive("checkin-kot-staff:", key, 16);
}

/** The public code of a staff key. */
export function kotCodeFromStaffKey(skey: string): string {
  return kotDerive("checkin-kot-code:", skey, 12);
}

/** The public code of a hotel key. */
export function kotCodeFromKey(key: string): string {
  return kotCodeFromStaffKey(kotStaffKey(key));
}

/* ------------------------------------------------------------------ limits */

/** Kept under nginx's default body limit (1 MB = 1,048,576 bytes). */
export const KOT_MAX_STATE_BODY = 1_000_000;
export const KOT_MAX_ORDER_BODY = 8_000;
export const KOT_MAX_RESULT_BODY = 60_000;
export const KOT_MAX_WAIT_S = 25;
export const KOT_MAX_STATUS_IDS = 30;

const ONLINE_MS = 75_000; // the hotel polled within this time = "online"
const PENDING_MS = 10 * 60_000; // an order nobody took is failed after this
const RESULT_MS = 12 * 60 * 60_000; // finished results are kept this long
const STATE_MS = 3 * 60 * 60_000; // a state is dropped when the hotel has been away this long
const SWEEP_MS = 30_000;
const DEV_KOT_MS = 24 * 60 * 60_000; // how long a KOT is remembered as sent from a phone
const DEV_KEEP_MS = 14 * 24 * 60 * 60_000; // a phone's push token not heard of for this long is dropped
const DEV_OPEN_MS = 45_000; // a phone whose app asked for the state within this time has the app open (it asks every 20 s)
const MAX_DEVS_PER_HOTEL = 100;
const REQ_ASK_MS = 15 * 60_000; // a table guest's request no waiter answered is closed after this
const REQ_KEEP_MS = 6 * 60 * 60_000; // an answered / closed request is kept this long (the guest's phone asks what became of it)

const MAX_PENDING_PER_HOTEL = 200;
const MAX_PENDING_TOTAL = 20_000;
const MAX_FINISHED_PER_HOTEL = 2_000;
const MAX_HOTELS_WITH_STATE = 2_000;
const MAX_STATE_BYTES_TOTAL = 150_000_000;
const MAX_HOTELS = 4_000;
const MAX_POLLS_PER_HOTEL = 4; // long polls held at one time

export const KOT_TIMEOUT_MSG = "The hotel computer did not take the order. Tell the kitchen directly.";

/* ------------------------------------------------------------------ types */

export type KotItem = { c: string; q: number; m: string };
/** A bill's rate for an item whose rate is 0 in the outlet: the waiter types it, as the cashier does on the hotel's bill screen. */
export type KotRate = { c: string; r: string };
/** An item of a bill that has no rate: the hotel program lists them when it refuses the bill, the phone asks their rates. */
export type KotNoRate = { c: string; n: string; q: string };

export type KotOrderIn = {
  /** the phone that sent it (kotCleanDev), when it wants the delay alarm of its KOTs as a notification; never given to the hotel */
  dev?: string;
  cid: string;
  outlet: string;
  room: string; // a room order: the room number, and table is ""
  table: string; // a table order: the table number, and room is ""
  pax: string; // persons at the table (digits, "" = not given); always "" for a room
  bill: boolean; // true = make the bill of this table (no items); false = a KOT
  /**
   * true = a direct bill (outlet flag J: a counter that bills without tables, e.g. an ice cream parlour): the items come with
   * NO room and NO table; the hotel program takes a free table itself, saves the KOT and makes the bill at once. May carry
   * disc / gphone / gname as a bill does. The result's kot is the bill number, amt its amount, tbl the table it was put on.
   */
  direct: boolean;
  /** true = settle (take the payment of) the bill already made for this table; no items */
  settle: boolean;
  pm: string; // settle: payment mode kind as the hotel listed it in state.pay ("1" cash, "3" card, "6" bank transfer, "7" e-wallet),
  // or "5" = Room Credit, which is not in state.pay: the bill goes to the account of the occupied room in croom,
  // or "4" = B.T.C. (bill to company): pc is the account's code from state.btc;
  // "2" = Cheque / DD (in state.pay when the hotel program takes it from a phone): its number goes in chq
  pc: string; // settle: the mode's code from state.pay ("" = none)
  txn: string; // settle: transaction id (up to 16)
  rrn: string; // settle: RRN no. (up to 12)
  chq: string; // settle by Cheque / DD (pm "2"): the cheque's / draft's number (up to 16); "" otherwise
  amt: string; // settle: the amount due the phone showed; the hotel refuses if it is no longer that
  recv: string; // settle: the amount taken now when it is less than the amount due (a part payment); "" = all of it
  croom: string; // settle by Room Credit (pm "5"): the occupied room whose account takes the bill; a complimentary KOT of a table: the occupied room it is for; "" otherwise
  compl: boolean; // a KOT: true = complimentary (not billed; outlet flag M). A table's complimentary KOT names an occupied room in croom
  shift: boolean; // true = not a KOT: move this running table (all its open KOTs) to the free table "to" (outlet flag F)
  to: string; // a table shift: the free table it goes to; "" otherwise
  kot: string; // with shift: only this KOT of the table goes (to a free or a running table; outlet flag K); "" = the whole table.
  // With deliver: the KOT that was delivered
  /** true = not a KOT: the food of the KOT "kot" of this table / room was delivered (order clearance; outlet flag V); no items */
  deliver: boolean;
  /** with deliver: the ids of the delivered lines, as the hotel sent them in state.pend; none = every line that is left */
  lines: string[];
  hc: string; // a table's KOT: House Consumption (staff / owner food, not billed; outlet flag H) in this name's code (state.hc); "" otherwise
  disc: string; // bill: the discount % to put on the bill (up to state.dmax, outlet flag E); "" = none
  gphone: string; // bill: the guest's mobile number (10 digits; outlet flag G, compulsory with flag N); "" = none. Passed on, never kept
  gname: string; // bill: the guest's name for the bill (outlet flag G); "" = none
  rates: KotRate[]; // bill / direct bill: the rates typed on the phone for items whose rate is 0 in the outlet; none otherwise
  allow: string; // settle: the allowance (Rs.) given on the bill in this settlement (up to state.amax, outlet flag L); "" = none
  waiter: string;
  by: string;
  items: KotItem[];
  note: string;
  /** true = the guest of the room sent it from the link the hotel gave at check-in (kotGuestOrder); never set by a staff phone */
  guest: boolean;
};

type Pending = KotOrderIn & { id: string; at: number };
/** groom = the room of a guest's own order ("" for a staff phone's): a guest's phone is told only about its room's orders */
type Finished = { cid: string; at: number; st: "done" | "fail"; kot: string; msg: string; amt: string; tbl: string; auto: boolean; groom: string; rate?: KotNoRate[] };

/**
 * A guest's order from a table's QR (kotTableAsk). It is NOT an order for the hotel yet: a waiter's phone lists it
 * (kotReqList) and either sends it on as that table's KOT (kotPutOrderForReq: st "taken", order = the order's id)
 * or declines it (st "no"). One nobody answered becomes "old".
 */
type Req = {
  id: string; cid: string; token: string; outlet: string; table: string; items: KotItem[]; note: string; at: number;
  st: "ask" | "taken" | "no" | "old"; order: string; endAt: number;
};

/** A staff phone that takes notifications while its app is closed: its push (FCM) token. Memory only. */
type Dev = { token: string; at: number; seen: number };
/** A KOT a phone sent: which phone, the delay level it was last told (0, 2 delay, 3 repeat delay), and a level waiting to be told. */
type KotDev = { dev: string; at: number; lvl: number; due: number; dueAt: number };

type Hotel = {
  created: number;
  lastSeen: number; // when the hotel last polled (0 = never)
  state: string | null; // the hotel's state, as JSON text
  stateAt: number;
  hash: string;
  outlets: Set<string>;
  rooms: Set<string>;
  tables: Set<string>; // "<outlet>\n<table no>"
  bills: Set<string>; // outlets where the hotel lets a phone make a table's bill (flag B)
  directs: Set<string>; // outlets where a phone may send a direct bill: items without a table, billed at once (flags B + J)
  settles: Set<string>; // outlets where the hotel lets a phone settle a table's bill (flag S)
  parts: Set<string>; // outlets where a settlement may be a part payment (flag A)
  rcredits: Set<string>; // outlets where a settlement may be Room Credit (flag C)
  btcOk: Set<string>; // outlets where a settlement may be B.T.C. (flag D)
  btcs: Set<string>; // the account codes a phone may bill to (state.btc)
  discs: Set<string>; // outlets where a bill from the phone may carry a discount % (flag E)
  gphones: Set<string>; // outlets where a bill from the phone may carry the guest's mobile number / name (flag G)
  allows: Set<string>; // outlets where a settlement may give an allowance (flag L)
  compls: Set<string>; // outlets where a phone may make a complimentary KOT (flag M)
  houses: Set<string>; // outlets where a phone may make a table's KOT a House Consumption KOT (flag H)
  hcs: Set<string>; // the codes of the names a House Consumption KOT may be made in (state.hc)
  shifts: Set<string>; // outlets where a phone may shift a running table to a free one (flag F)
  delivers: Set<string>; // outlets where a phone may mark a waiting KOT, or lines of it, as delivered (flag V)
  kshifts: Set<string>; // outlets where a phone may shift one KOT of a table to another table (flag K)
  kots: Set<string>; // outlet + table + KOT no. of the running KOTs a phone may shift (state.kots)
  dmax: number; // highest discount % a phone may give (state.dmax; 0 = none)
  amax: number; // highest allowance (Rs.) a phone may give (state.amax; 0 = none)
  items: Set<string>; // "<outlet>\n<item code>"
  guests: Map<string, string>; // guest token -> room (state.gst; kept out of the state the staff phones get)
  gOutlets: Set<string>; // outlets whose menu a guest may order from, to the guest's own room (flags R + W)
  gItems: Set<string>; // "<outlet>\n<item code>" of the guest menu (rate above 0)
  gMenu: string | null; // the guest menu as JSON text: {"outlets":[[code,name]],"groups":[[code,name]],"items":[[outlet,code,name,rate,group]]}
  gHash: string;
  gHits: Map<string, number[]>; // guest token -> when its last orders came (a few in ten minutes)
  tblTok: Map<string, { o: string; t: string }>; // table QR token -> outlet + table (state.tbq; kept out of the state the staff phones get)
  tMenu: Map<string, { name: string; json: string; hash: string }>; // outlet -> its name and its menu for a table's guest (rate above 0)
  tItems: Set<string>; // "<outlet>\n<item code>" of those menus
  reqs: Map<string, Req>; // what guests asked for from a table's QR
  devs: Map<string, Dev>; // phone id -> its push token (the delay alarm while the app is closed)
  kotDev: Map<string, KotDev>; // "<outlet>\n<KOT no.>" -> the phone that sent it
  pend: [string, string, string, string, string][]; // the KOTs waiting in the kitchen: outlet, "T"/"R", table/room, KOT no., "HH:MM" (state.pend)
  dly: [number, number]; // state.dly: minutes to "Order Delay", minutes more to "Repeat Delay"; 0 = none
  rcids: Map<string, string>; // a guest's client id -> request id
  tHits: Map<string, number[]>; // table token -> when its last requests came
  pending: Map<string, Pending>;
  finished: Map<string, Finished>;
  cids: Map<string, string>; // client id -> order id (so a repeated POST makes no second order)
  polls: Set<() => void>; // long polls waiting for an order
  clk: number; // the hotel computer's own clock when it last polled, in seconds of its day (-1 = not told)
  clkAt: number; // when (this server's time) it said so
};

const g = globalThis as unknown as { __kotRelay?: Map<string, Hotel>; __kotSweep?: number };
const store: Map<string, Hotel> = g.__kotRelay ?? (g.__kotRelay = new Map());

/* ------------------------------------------------------------------ cleaning */

const ASCII_RE = /^[\x20-\x7E]*$/;

/**
 * Every code (outlet, item, group, waiter) is an opaque string of the desktop program: 1 to 8
 * letters or digits (it sends its internal codes as hex, e.g. item "202B"). No length is assumed.
 */
const KOT_ID_RE = /^[A-Za-z0-9]{1,8}$/;
const KOT_ROOM_RE = /^[A-Za-z0-9]{1,4}$/;
const KOT_TABLE_RE = /^[A-Za-z0-9]{1,3}$/;

/** Printable ASCII only (checkin.exe is a text-mode program), single spaces, trimmed. */
function clean(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  if (s.length > max) return null;
  if (!ASCII_RE.test(s)) return null;
  return s;
}

/** Free text that ends up on the printed KOT: as clean(), and without quotes and backslashes. */
function cleanText(v: unknown, max: number): string | null {
  const s = clean(v, max);
  return s === null ? null : s.replace(/["\\]/g, "").replace(/ {2,}/g, " ").trim();
}

/** Validates an order as a phone posts it; returns the cleaned order or an error text. */
export function kotCleanOrder(raw: unknown): KotOrderIn | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "Bad order";
  const r = raw as Record<string, unknown>;
  if (typeof r.cid !== "string" || !/^[A-Za-z0-9-]{16,40}$/.test(r.cid)) return "Bad order id";
  const outlet = clean(r.outlet, 8);
  if (!outlet || !KOT_ID_RE.test(outlet)) return "Bad outlet";
  // a room OR a table, never both
  const room = clean(r.room, 4);
  const table = clean(r.table, 3);
  if (room === null || table === null) return "Bad room / table number";
  // a direct bill names neither: the hotel program takes a free table itself
  if (r.direct !== undefined && typeof r.direct !== "boolean") return "Bad order";
  const direct = r.direct === true;
  if (direct ? !!room || !!table : !room === !table) return direct ? "Bad order" : "Choose a room or a table";
  if (room && !KOT_ROOM_RE.test(room)) return "Bad room number";
  if (table && !KOT_TABLE_RE.test(table)) return "Bad table number";
  const paxIn = clean(r.pax, 3);
  if (paxIn === null || (paxIn !== "" && !/^[0-9]{1,3}$/.test(paxIn))) return "Bad number of persons";
  const pax = table ? paxIn : "";
  if (r.bill !== undefined && typeof r.bill !== "boolean") return "Bad order";
  const bill = r.bill === true;
  if (bill && !table) return "A bill from the phone is only for a table";
  if (r.settle !== undefined && typeof r.settle !== "boolean") return "Bad order";
  const settle = r.settle === true;
  // "complimentary" belongs to a KOT only: a bill or a settlement that carries it is not what the page sends
  if (r.compl !== undefined && typeof r.compl !== "boolean") return "Bad order";
  if (r.compl === true && (bill || settle)) return "Bad order";
  // so does "House Consumption": the code of the name it is made in
  const hcIn = clean(r.hc, 4);
  if (hcIn === null || (hcIn !== "" && !/^[0-9A-Fa-f]{4}$/.test(hcIn))) return "Bad order";
  if (hcIn !== "" && (bill || settle || r.compl === true)) return "Bad order";
  // a table shift is an order of its own: a running table and the free table it goes to, nothing else
  if (r.shift !== undefined && typeof r.shift !== "boolean") return "Bad order";
  const shift = r.shift === true;
  const toIn = clean(r.to, 3);
  if (toIn === null || (toIn !== "" && !KOT_TABLE_RE.test(toIn))) return "Bad table number";
  if (!shift && toIn !== "") return "Bad order";
  // with a shift: one KOT of the table instead of the whole table
  const kotIn = clean(r.kot, 6);
  if (kotIn === null || (kotIn !== "" && !/^[A-Za-z0-9]{1,6}$/.test(kotIn))) return "Bad KOT number";
  // "delivered" is an order of its own too: a waiting KOT of a table / room, and the lines of it that were delivered
  if (r.deliver !== undefined && typeof r.deliver !== "boolean") return "Bad order";
  const deliver = r.deliver === true;
  if (!shift && !deliver && kotIn !== "") return "Bad order";
  const lines: string[] = [];
  if (r.lines !== undefined) {
    if (!deliver || !Array.isArray(r.lines) || r.lines.length > 60) return "Bad order";
    for (const v of r.lines) {
      if (typeof v !== "string" || !/^[1-9][0-9]{0,8}$/.test(v)) return "Bad order";
      if (!lines.includes(v)) lines.push(v);
    }
  }
  if (deliver) {
    if (bill || settle || shift || r.compl === true || hcIn !== "") return "Bad order";
    if (!kotIn) return "Bad KOT number";
    if (r.items !== undefined && (!Array.isArray(r.items) || r.items.length > 0)) return "Bad order";
  }
  if (shift) {
    if (bill || settle || r.compl === true || hcIn !== "") return "Bad order";
    if (!table) return "A table shift is only for a table";
    if (!toIn) return "Choose the new table";
    if (toIn.toUpperCase() === table.toUpperCase()) return "Choose another table";
    if (r.items !== undefined && (!Array.isArray(r.items) || r.items.length > 0)) return "A table shift has no items";
  }
  if (settle && (bill || !table)) return "A settlement from the phone is only for a table's bill";
  // a bill (or a direct bill) may bring the rates of items that have none in the outlet
  const rates: KotRate[] = [];
  if (r.rates !== undefined) {
    if (!Array.isArray(r.rates) || r.rates.length > 40) return "Bad order";
    for (const v of r.rates as unknown[]) {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return "Bad order";
      const c = clean((v as { c?: unknown }).c, 8);
      if (!c || !KOT_ID_RE.test(c)) return "Bad order";
      const rt = clean((v as { r?: unknown }).r, 10);
      if (!rt || !/^[0-9]{1,6}(\.[0-9]{1,2})?$/.test(rt) || !(Number(rt) > 0)) return "Type the rate of each item that has none";
      if (!rates.some((x) => x.c === c)) rates.push({ c, r: rt });
    }
    if (rates.length > 0 && !(bill || direct)) return "Bad order";
  }
  if (direct && (bill || settle || shift || deliver || r.compl === true || hcIn !== "" || paxIn !== "")) return "Bad order";
  const waiter = clean(r.waiter, 8);
  if (waiter === null || (waiter !== "" && !KOT_ID_RE.test(waiter))) return "Bad waiter";
  const by = cleanText(r.by, 20);
  if (by === null) return "The staff name is too long or has letters other than English";
  const note = cleanText(r.note, 25); // goes into one item's remark on the KOT (25 letters)
  if (note === null) return "The note is too long or has letters other than English";
  const none = { settle: false, pm: "", pc: "", txn: "", rrn: "", chq: "", amt: "", recv: "", croom: "", disc: "", gphone: "", gname: "", allow: "", hc: "", shift: false, to: "", kot: "", deliver: false, lines: [] as string[], direct: false, rates: [] as KotRate[] };
  if (settle) {
    if (r.items !== undefined && (!Array.isArray(r.items) || r.items.length > 0)) return "A settlement has no items";
    const pm = clean(r.pm, 1);
    if (!pm || !/^[1-7]$/.test(pm)) return "Choose the payment mode";
    const pc = clean(r.pc, 4);
    if (pc === null || (pc !== "" && !/^[0-9A-Fa-f]{4}$/.test(pc))) return "Bad payment mode";
    // Room Credit: the room whose account takes the bill, and nothing else of a payment mode
    const croom = clean(r.croom, 4);
    if (croom === null || (croom !== "" && !KOT_ROOM_RE.test(croom))) return "Bad room number";
    if (pm === "5" ? !croom || pc !== "" : croom !== "") return pm === "5" ? "Choose the room for Room Credit" : "Bad payment mode";
    if (pm === "4" && pc === "") return "Choose the account for B.T.C.";
    // Cheque / DD: its number, and nothing else of a payment mode
    const chq = cleanText(r.chq, 16);
    if (chq === null) return "The Cheque / DD number is too long or has letters other than English";
    if (pm === "2" && (chq === "" || pc !== "")) return chq === "" ? "Type the Cheque / DD number" : "Bad payment mode";
    const noRef = pm === "1" || pm === "2" || pm === "4" || pm === "5";
    const txn = cleanText(r.txn, 16);
    const rrn = cleanText(r.rrn, 12);
    if (txn === null || rrn === null) return "The Transaction ID / RRN No. is too long or has letters other than English";
    const amt = clean(r.amt, 14);
    if (amt === null || (amt !== "" && !/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(amt))) return "Bad amount";
    // an allowance: taken off what is due, never the whole of it, and never without knowing what is due
    let allow = clean(r.allow, 14);
    if (allow === null || (allow !== "" && !/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(allow))) return "Bad allowance";
    if (allow !== "" && !(Number(allow) > 0)) allow = "";
    if (allow !== "") {
      if (amt === "") return "Open the table again and settle";
      if (Number(allow) > Number(amt) - 0.005) return "The allowance must be less than the amount due";
    }
    const net = Number(amt) - Number(allow || 0); // what is to be taken after the allowance
    // a part payment: less than the amount due, and never without knowing what is due
    let recv = clean(r.recv, 14);
    if (recv === null || (recv !== "" && !/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(recv))) return "Bad amount received";
    if (recv !== "") {
      if (!(Number(recv) > 0)) return "Bad amount received";
      if (amt === "") return "Open the table again and settle";
      if (Number(recv) > net + 0.004) return "The amount received cannot be more than the amount due";
      if (Number(recv) > net - 0.005) recv = ""; // all of it: an ordinary settlement
    }
    return {
      cid: r.cid, outlet, room: "", table: table.toUpperCase(), pax: "", bill: false, waiter, by, items: [], note: "",
      settle: true, pm, pc: pc.toUpperCase(), txn: noRef ? "" : txn, rrn: noRef ? "" : rrn, chq: pm === "2" ? chq : "", amt, recv, croom: croom.toUpperCase(),
      disc: "", gphone: "", gname: "", rates: [], allow, compl: false, hc: "", shift: false, to: "", kot: "", deliver: false, lines: [], guest: false, direct: false,
    };
  }
  if (deliver) {
    return { cid: r.cid, outlet, room, table: table.toUpperCase(), pax: "", bill: false, waiter, by, items: [], note: "", ...none, compl: false, kot: kotIn.toUpperCase(), deliver: true, lines, guest: false };
  }
  if (shift) {
    return { cid: r.cid, outlet, room: "", table: table.toUpperCase(), pax: "", bill: false, waiter, by, items: [], note: "", ...none, compl: false, shift: true, to: toIn.toUpperCase(), kot: kotIn.toUpperCase(), guest: false };
  }
  if (bill) {
    // a bill takes what is already on the table: it brings no items of its own
    if (r.items !== undefined && (!Array.isArray(r.items) || r.items.length > 0)) return "A bill has no items";
    let disc = clean(r.disc, 7);
    if (disc === null || (disc !== "" && !/^[0-9]{1,3}(\.[0-9]{1,2})?$/.test(disc))) return "Bad discount";
    if (disc !== "" && !(Number(disc) > 0)) disc = "";
    if (disc !== "" && Number(disc) > 100) return "Bad discount";
    // the guest's mobile number (ten digits, not one digit ten times) and name, where the hotel takes them from a phone
    const gphone = clean(r.gphone, 10);
    if (gphone === null || (gphone !== "" && (!/^[0-9]{10}$/.test(gphone) || /^(.)\1{9}$/.test(gphone)))) return "Type the guest's 10 digit mobile number";
    const gname = cleanText(r.gname, 30);
    if (gname === null) return "The guest's name is too long or has letters other than English";
    return { cid: r.cid, outlet, room: "", table: table.toUpperCase(), pax: "", bill: true, waiter, by, items: [], note: "", ...none, disc, gphone, gname, rates, compl: false, guest: false };
  }
  if (!Array.isArray(r.items) || r.items.length < 1 || r.items.length > 40) return "Between 1 and 40 items in one order";
  const items: KotItem[] = [];
  for (let i = 0; i < r.items.length; i++) {
    const it = r.items[i] as Record<string, unknown> | null;
    if (typeof it !== "object" || it === null || Array.isArray(it)) return `Item ${i + 1}: bad item`;
    const c = clean(it.c, 8);
    if (!c || !KOT_ID_RE.test(c)) return `Item ${i + 1}: bad item code`;
    if (typeof it.q !== "number" || !Number.isInteger(it.q) || it.q < 1 || it.q > 99) return `Item ${i + 1}: quantity must be 1 to 99`;
    const m = cleanText(it.m, 25);
    if (m === null) return `Item ${i + 1}: the remark is too long or has letters other than English`;
    items.push({ c, q: it.q, m });
  }
  // a complimentary KOT: of a room it is for that room; of a table it names the occupied room it is for
  const compl = r.compl === true;
  let croom = "";
  if (compl && table) {
    const c = clean(r.croom, 4);
    if (!c || !KOT_ROOM_RE.test(c)) return "Choose the room for the complimentary KOT";
    croom = c.toUpperCase();
  }
  if (hcIn !== "" && !table) return "A House Consumption KOT from the phone is for a table";
  if (direct) {
    // what a bill may carry: a discount %, the guest's mobile number and name
    let disc = clean(r.disc, 7);
    if (disc === null || (disc !== "" && !/^[0-9]{1,3}(\.[0-9]{1,2})?$/.test(disc))) return "Bad discount";
    if (disc !== "" && !(Number(disc) > 0)) disc = "";
    if (disc !== "" && Number(disc) > 100) return "Bad discount";
    const gphone = clean(r.gphone, 10);
    if (gphone === null || (gphone !== "" && (!/^[0-9]{10}$/.test(gphone) || /^(.)\1{9}$/.test(gphone)))) return "Type the guest's 10 digit mobile number";
    const gname = cleanText(r.gname, 30);
    if (gname === null) return "The guest's name is too long or has letters other than English";
    if (r.compl === true) return "Bad order";
    return { cid: r.cid, outlet, room: "", table: "", pax: "", bill: false, waiter, by, items, note, ...none, disc, gphone, gname, rates, compl: false, guest: false, direct: true };
  }
  return { cid: r.cid, outlet, room, table: table.toUpperCase(), pax, bill: false, waiter, by, items, note, ...none, compl, croom, hc: hcIn.toUpperCase(), guest: false };
}

const STATE_LISTS: [name: string, max: number, min: number, text?: number][] = [
  // [code, name, flags]: R = room KOT, T = table KOT, P = asks persons at a table, Q = persons compulsory, B = table bill from the phone,
  // S = bill settlement from the phone, X = transaction id + RRN compulsory in a settlement, A = a settlement may be a part payment,
  // C = a settlement may be Room Credit, D = a settlement may be B.T.C.,
  // E = a bill from the phone may carry a discount % (up to state.dmax), L = a settlement may give an allowance (up to state.amax),
  // M = a KOT from the phone may be complimentary (a table's names an occupied room),
  // H = a table's KOT from the phone may be a House Consumption KOT (in a name of state.hc),
  // F = a running table may be shifted to a free table from the phone,
  // K = one KOT of a running table may be shifted to another (free or running) table from the phone,
  // G = a bill from the phone may carry the guest's mobile number and name, N = that mobile number is compulsory on a bill,
  // W = the guest of a room may order from this outlet's menu to that room, from the link of state.gst (with R),
  // V = a phone may mark a waiting KOT of state.pend, or lines of it, as delivered (order clearance),
  // J = a direct bill outlet (with T and B): a phone may send items with no table; the hotel program takes a free table, saves the
  //     KOT and makes the bill at once (order "direct": true)
  ["outlets", 20, 2],
  ["groups", 200, 2], // [code, name]
  ["items", 6000, 4], // [outlet code, item code, name, rate, group code]
  ["rooms", 1500, 1], // [room no, guest name, pax]
  ["tables", 3000, 2], // [outlet code, table no, 0 free / 1 running / 2 bill made and not settled, amount]
  ["waiters", 600, 2], // [code, name, outlet code]: the stewards of outlets where one is compulsory
  ["btc", 1500, 2], // [account code, name]: the accounts a phone may bill a table's bill to (B.T.C.)
  ["kots", 1500, 4], // [outlet code, table no, KOT no, amount, time, items]: the running KOTs of tables (one may be shifted)
  ["hc", 300, 2], // [code, name]: the names (staff / owner) a House Consumption KOT may be made in
  // [outlet code, "T" table / "R" room, table or room no, KOT no, time "HH:MM", items "2 TEA|1 TOAST (butter)"]: the KOTs the kitchen
  // has not released yet, as the hotel's kitchen display lists them. A phone shows the ones it sent, how long each has been
  // waiting (on the hotel's clock, see clk) and sounds a tone when one is delayed (state.dly). Present, even empty, only when
  // the hotel program sends it. A seventh cell, where the hotel takes "delivered" from a phone (flag V): the id of each line,
  // in the same order, with a "d" after it once that line was delivered ("1204|1205d|1206").
  ["pend", 800, 5, 400],
  ["pay", 80, 3], // [kind "1" cash / "2" cheque or DD / "3" card / "6" bank transfer / "7" e-wallet, code, name]: payment modes a phone may settle a bill in
];

type StateSets = {
  outlets: Set<string>; rooms: Set<string>; tables: Set<string>; bills: Set<string>; settles: Set<string>; parts: Set<string>;
  rcredits: Set<string>; btcOk: Set<string>; btcs: Set<string>; items: Set<string>;
  discs: Set<string>; directs: Set<string>; gphones: Set<string>; allows: Set<string>; compls: Set<string>; houses: Set<string>; hcs: Set<string>; shifts: Set<string>; kshifts: Set<string>; kots: Set<string>; dmax: number; amax: number;
  delivers: Set<string>;
  gOutlets: Set<string>;
  tOutlets: Set<string>;
};

function cell(v: unknown): string {
  return String(v).trim();
}

/** Loose check of the state the hotel sends. Returns the lookup sets or an error text (no data in it). */
function checkState(s: Record<string, unknown>): StateSets | string {
  if (s.v !== 1) return "v must be 1";
  for (const k of ["hotel", "wdate"]) {
    const v = s[k];
    if (v !== undefined && (typeof v !== "string" || v.length > 80 || !ASCII_RE.test(v))) return `${k}: bad text`;
  }
  for (const [name, max, min, text] of STATE_LISTS) {
    const list = s[name];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return `${name}: must be a list`;
    if (list.length > max) return `${name}: more than ${max}`;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!Array.isArray(e) || e.length < min || e.length > 8) return `${name}[${i}]: bad entry`;
      for (const v of e) {
        if (typeof v === "string") {
          if (v.length > (text ?? 80) || !ASCII_RE.test(v)) return `${name}[${i}]: text too long or not printable ASCII`;
        } else if (typeof v !== "number" || !Number.isFinite(v)) {
          return `${name}[${i}]: bad value`;
        }
      }
    }
  }
  // dmax = highest discount % a phone may put on a bill, amax = highest allowance (Rs.) in a settlement; absent = none
  for (const [k, top] of [["dmax", 100], ["amax", 9999999]] as const) {
    const v = s[k];
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > top)) return `${k}: bad value`;
  }
  // dly = [minutes after which a KOT is "delayed", minutes after that for "repeat delay"]; absent or 0 = no delay alarm
  if (s.dly !== undefined) {
    const d = s.dly;
    if (!Array.isArray(d) || d.length !== 2 || d.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 999)) return "dly: bad value";
  }
  const col = (name: string) => (Array.isArray(s[name]) ? (s[name] as unknown[][]) : []);
  const flagged = (a: string, b: string) =>
    new Set(
      col("outlets")
        .filter((e) => typeof e[2] === "string" && e[2].toUpperCase().includes(a) && e[2].toUpperCase().includes(b))
        .map((e) => cell(e[0]))
    );
  return {
    gOutlets: flagged("R", "W"),
    tOutlets: flagged("T", "U"),
    discs: flagged("B", "E"),
    directs: flagged("B", "J"),
    gphones: flagged("B", "G"),
    allows: flagged("S", "L"),
    compls: flagged("M", "M"),
    houses: flagged("T", "H"),
    shifts: flagged("T", "F"),
    kshifts: flagged("T", "K"),
    delivers: flagged("V", "V"),
    kots: new Set(col("kots").map((e) => cell(e[0]) + "\n" + cell(e[1]).toUpperCase() + "\n" + cell(e[2]).toUpperCase())),
    hcs: new Set(col("hc").map((e) => cell(e[0]).toUpperCase())),
    dmax: typeof s.dmax === "number" ? s.dmax : 0,
    amax: typeof s.amax === "number" ? s.amax : 0,
    outlets: new Set(col("outlets").map((e) => cell(e[0]))),
    rooms: new Set(col("rooms").map((e) => cell(e[0]))),
    tables: new Set(col("tables").map((e) => cell(e[0]) + "\n" + cell(e[1]).toUpperCase())),
    bills: new Set(
      col("outlets")
        .filter((e) => typeof e[2] === "string" && e[2].toUpperCase().includes("B"))
        .map((e) => cell(e[0]))
    ),
    settles: new Set(
      col("outlets")
        .filter((e) => typeof e[2] === "string" && e[2].toUpperCase().includes("S"))
        .map((e) => cell(e[0]))
    ),
    parts: new Set(
      col("outlets")
        .filter((e) => typeof e[2] === "string" && e[2].toUpperCase().includes("S") && e[2].toUpperCase().includes("A"))
        .map((e) => cell(e[0]))
    ),
    rcredits: new Set(
      col("outlets")
        .filter((e) => typeof e[2] === "string" && e[2].toUpperCase().includes("S") && e[2].toUpperCase().includes("C"))
        .map((e) => cell(e[0]))
    ),
    btcOk: new Set(
      col("outlets")
        .filter((e) => typeof e[2] === "string" && e[2].toUpperCase().includes("S") && e[2].toUpperCase().includes("D"))
        .map((e) => cell(e[0]))
    ),
    btcs: new Set(col("btc").map((e) => cell(e[0]).toUpperCase())),
    items: new Set(col("items").map((e) => cell(e[0]) + "\n" + cell(e[1]))),
  };
}

/* ------------------------------------------------------------------ store */

function isOnline(h: Hotel, now: number): boolean {
  return h.polls.size > 0 || (h.lastSeen > 0 && now - h.lastSeen <= ONLINE_MS);
}

function dropState(h: Hotel) {
  h.state = null;
  h.hash = "";
  h.stateAt = 0;
  h.outlets = new Set();
  h.rooms = new Set();
  h.tables = new Set();
  h.bills = new Set();
  h.settles = new Set();
  h.parts = new Set();
  h.rcredits = new Set();
  h.btcOk = new Set();
  h.btcs = new Set();
  h.discs = new Set();
  h.directs = new Set();
  h.gphones = new Set();
  h.allows = new Set();
  h.compls = new Set();
  h.houses = new Set();
  h.shifts = new Set();
  h.delivers = new Set();
  h.kshifts = new Set();
  h.kots = new Set();
  h.hcs = new Set();
  h.dmax = 0;
  h.amax = 0;
  h.items = new Set();
  h.guests = new Map();
  h.gOutlets = new Set();
  h.gItems = new Set();
  h.gMenu = null;
  h.gHash = "";
  h.tblTok = new Map();
  h.tMenu = new Map();
  h.tItems = new Set();
}

function wake(h: Hotel) {
  for (const fn of [...h.polls]) fn();
}

/** Fails the orders nobody took and forgets the old results of one hotel. */
function expire(h: Hotel, now: number) {
  for (const [id, o] of h.pending) {
    if (now - o.at > PENDING_MS) {
      h.pending.delete(id);
      h.finished.set(id, { cid: o.cid, at: now, st: "fail", kot: "", msg: KOT_TIMEOUT_MSG, amt: "", tbl: "", auto: true, groom: o.guest ? o.room : "" });
    }
  }
  for (const [id, f] of h.finished) {
    if (now - f.at > RESULT_MS || h.finished.size > MAX_FINISHED_PER_HOTEL) {
      h.finished.delete(id);
      if (h.cids.get(f.cid) === id) h.cids.delete(f.cid);
    }
  }
  for (const [k, v] of h.kotDev) if (now - v.at > DEV_KOT_MS) h.kotDev.delete(k);
  for (const [k, v] of h.devs) if (now - Math.max(v.at, v.seen) > DEV_KEEP_MS) h.devs.delete(k);
  // a table guest's request nobody answered is closed; closed ones are forgotten after some hours
  for (const [id, r] of h.reqs) {
    if (r.st === "ask" && now - r.at > REQ_ASK_MS) {
      r.st = "old";
      r.endAt = now;
    } else if (r.st !== "ask" && now - r.endAt > REQ_KEEP_MS) {
      h.reqs.delete(id);
      if (h.rcids.get(r.cid) === id) h.rcids.delete(r.cid);
    }
  }
}

function sweep(now: number) {
  if (now - (g.__kotSweep ?? 0) < SWEEP_MS) return;
  g.__kotSweep = now;
  for (const [code, h] of store) {
    expire(h, now);
    if (h.state !== null && now - Math.max(h.lastSeen, h.stateAt) > STATE_MS) dropState(h);
    if (h.state === null && h.pending.size === 0 && h.finished.size === 0 && h.reqs.size === 0 && h.devs.size === 0 && h.polls.size === 0 && !isOnline(h, now)) {
      store.delete(code);
    }
  }
}

/** Least recently seen first; a code no hotel ever polled for goes before all of them. */
function seenRank(h: Hotel): number {
  return h.lastSeen > 0 ? h.lastSeen : h.created - 1e12;
}

/** Memory guard: caps the number (and total size) of held states and the number of hotels. */
function guard(keep: Hotel) {
  let states = 0;
  let bytes = 0;
  for (const h of store.values()) {
    if (h.state !== null) {
      states++;
      bytes += h.state.length;
    }
  }
  if (states > MAX_HOTELS_WITH_STATE || bytes > MAX_STATE_BYTES_TOTAL) {
    const byAge = [...store.values()].filter((h) => h.state !== null && h !== keep).sort((a, b) => seenRank(a) - seenRank(b));
    for (const h of byAge) {
      if (states <= MAX_HOTELS_WITH_STATE && bytes <= MAX_STATE_BYTES_TOTAL) break;
      states--;
      bytes -= h.state!.length;
      dropState(h);
    }
  }
  if (store.size > MAX_HOTELS) {
    const byAge = [...store.entries()].filter(([, h]) => h !== keep).sort((a, b) => seenRank(a[1]) - seenRank(b[1]));
    for (const [code, h] of byAge) {
      if (store.size <= MAX_HOTELS) break;
      store.delete(code);
      wake(h);
    }
  }
}

function hotel(code: string, now: number): Hotel {
  let h = store.get(code);
  if (!h) {
    h = {
      created: now, lastSeen: 0, state: null, stateAt: 0, hash: "",
      outlets: new Set(), rooms: new Set(), tables: new Set(), bills: new Set(), settles: new Set(), parts: new Set(), rcredits: new Set(), btcOk: new Set(), btcs: new Set(), discs: new Set(), directs: new Set(), gphones: new Set(), allows: new Set(), compls: new Set(), houses: new Set(), hcs: new Set(), shifts: new Set(), kshifts: new Set(), kots: new Set(), dmax: 0, amax: 0, items: new Set(),
      guests: new Map(), gOutlets: new Set(), gItems: new Set(), gMenu: null, gHash: "", gHits: new Map(),
      tblTok: new Map(), tMenu: new Map(), tItems: new Set(), reqs: new Map(), rcids: new Map(), tHits: new Map(),
      devs: new Map(), kotDev: new Map(), pend: [], dly: [0, 0], delivers: new Set(),
      pending: new Map(), finished: new Map(), cids: new Map(), polls: new Set(), clk: -1, clkAt: 0,
    };
    store.set(code, h);
    guard(h);
  }
  return h;
}

/* ------------------------------------------------------------------ hotel side */

/** PUT state: replaces the hotel's menu and rooms. Returns an error text when it is refused. */
export function kotPutState(code: string, parsed: unknown): string | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "The state must be a JSON object";
  // gst = [[room, guest token]]: the links the hotel gave its guests. Taken out here, so that the state the
  // staff phones are given never carries them.
  // tbq = [[outlet, table, token]]: the QR codes printed for the tables (a guest scans one and asks for an order). Taken out too.
  const { gst, tbq, ...rest } = parsed as Record<string, unknown>;
  const sets = checkState(rest);
  if (typeof sets === "string") return sets;
  const guests = new Map<string, string>();
  if (gst !== undefined) {
    if (!Array.isArray(gst) || gst.length > 1500) return "gst: bad list";
    for (const e of gst) {
      if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== "string" || typeof e[1] !== "string") return "gst: bad entry";
      const room = e[0].trim();
      if (!KOT_ROOM_RE.test(room) || !KOT_GTOKEN_RE.test(e[1])) return "gst: bad entry";
      if (sets.rooms.has(room)) guests.set(e[1], room);
    }
  }
  const tblTok = new Map<string, { o: string; t: string }>();
  if (tbq !== undefined) {
    if (!Array.isArray(tbq) || tbq.length > 3000) return "tbq: bad list";
    for (const e of tbq) {
      if (!Array.isArray(e) || e.length !== 3 || e.some((v) => typeof v !== "string")) return "tbq: bad entry";
      const o = (e[0] as string).trim();
      const t = (e[1] as string).trim().toUpperCase();
      if (!KOT_ID_RE.test(o) || !KOT_TABLE_RE.test(t) || !KOT_GTOKEN_RE.test(e[2] as string)) return "tbq: bad entry";
      if (sets.tOutlets.has(o) && sets.tables.has(o + "\n" + t)) tblTok.set(e[2] as string, { o, t });
    }
  }
  const text = JSON.stringify(rest);
  if (!ASCII_RE.test(text)) return "Only printable ASCII is taken";
  if (text.length > KOT_MAX_STATE_BODY) return "Too large";

  const now = Date.now();
  sweep(now);
  const h = hotel(code, now);
  h.state = text;
  h.stateAt = now;
  h.hash = createHash("sha256").update(text, "latin1").digest("hex").slice(0, 16);
  h.outlets = sets.outlets;
  h.rooms = sets.rooms;
  h.tables = sets.tables;
  h.bills = sets.bills;
  h.settles = sets.settles;
  h.parts = sets.parts;
  h.rcredits = sets.rcredits;
  h.btcOk = sets.btcOk;
  h.btcs = sets.btcs;
  h.discs = sets.discs;
  h.directs = sets.directs;
  h.gphones = sets.gphones;
  h.allows = sets.allows;
  h.compls = sets.compls;
  h.houses = sets.houses;
  h.shifts = sets.shifts;
  h.delivers = sets.delivers;
  h.kshifts = sets.kshifts;
  h.kots = sets.kots;
  h.hcs = sets.hcs;
  h.dmax = sets.dmax;
  h.amax = sets.amax;
  h.items = sets.items;
  h.guests = guests;
  h.gOutlets = sets.gOutlets;
  for (const t of h.gHits.keys()) if (!guests.has(t)) h.gHits.delete(t);
  // the guest menu: only the outlets a guest may order from, and only items that have a rate
  const col = (name: string) => (Array.isArray(rest[name]) ? (rest[name] as unknown[][]) : []);
  if (guests.size > 0 && sets.gOutlets.size > 0) {
    const gi = col("items").filter((e) => sets.gOutlets.has(cell(e[0])) && typeof e[3] === "number" && e[3] > 0);
    const used = new Set(gi.map((e) => cell(e[4] ?? "")));
    const menu = JSON.stringify({
      outlets: col("outlets").filter((e) => sets.gOutlets.has(cell(e[0]))).map((e) => [cell(e[0]), cell(e[1])]),
      groups: col("groups").filter((e) => used.has(cell(e[0]))),
      items: gi,
    });
    h.gItems = new Set(gi.map((e) => cell(e[0]) + "\n" + cell(e[1])));
    h.gMenu = menu;
    h.gHash = createHash("sha256").update(menu, "latin1").digest("hex").slice(0, 16);
  } else {
    h.gItems = new Set();
    h.gMenu = null;
    h.gHash = "";
  }
  // for the delay alarm of a phone whose app is closed (kotPushDue)
  h.pend = col("pend").map((e) => [cell(e[0]), cell(e[1]), cell(e[2]), cell(e[3]), cell(e[4])] as [string, string, string, string, string]);
  const dl = Array.isArray(rest.dly) ? (rest.dly as unknown[]) : [];
  h.dly = [Math.max(0, Number(dl[0]) || 0), Math.max(0, Number(dl[1]) || 0)];
  // the menu a table's guest sees: one outlet, only items that have a rate
  h.tblTok = tblTok;
  h.tMenu = new Map();
  h.tItems = new Set();
  for (const t of h.tHits.keys()) if (!tblTok.has(t)) h.tHits.delete(t);
  for (const o of new Set([...tblTok.values()].map((x) => x.o))) {
    const ti = col("items").filter((e) => cell(e[0]) === o && typeof e[3] === "number" && e[3] > 0);
    const used = new Set(ti.map((e) => cell(e[4] ?? "")));
    const orow = col("outlets").find((e) => cell(e[0]) === o);
    const name = orow ? cell(orow[1]) : o;
    const json = JSON.stringify({ outlets: [[o, name]], groups: col("groups").filter((e) => used.has(cell(e[0]))), items: ti });
    h.tMenu.set(o, { name, json, hash: createHash("sha256").update(json, "latin1").digest("hex").slice(0, 16) });
    for (const e of ti) h.tItems.add(o + "\n" + cell(e[1]));
  }
  h.lastSeen = now;
  guard(h);
  return null;
}

export type KotOrderOut = KotOrderIn & { id: string; age: number };

/** The hotel polled: marks it seen and returns what waits for it. */
export function kotOrders(code: string): { needState: boolean; orders: KotOrderOut[] } {
  const now = Date.now();
  sweep(now);
  const h = hotel(code, now);
  h.lastSeen = now;
  expire(h, now);
  const orders: KotOrderOut[] = [];
  for (const o of h.pending.values()) {
    orders.push({
      id: o.id, cid: o.cid, age: Math.max(0, Math.round((now - o.at) / 1000)),
      outlet: o.outlet, room: o.room, table: o.table, pax: o.pax, bill: o.bill, waiter: o.waiter, by: o.by, items: o.items, note: o.note,
      settle: o.settle, pm: o.pm, pc: o.pc, txn: o.txn, rrn: o.rrn, chq: o.chq, amt: o.amt, recv: o.recv, croom: o.croom, disc: o.disc, gphone: o.gphone, gname: o.gname, allow: o.allow, compl: o.compl, hc: o.hc, shift: o.shift, to: o.to, kot: o.kot, deliver: o.deliver, lines: o.lines, guest: o.guest, direct: o.direct, rates: o.rates,
    });
  }
  return { needState: h.state === null, orders };
}

/**
 * Long poll: resolves as soon as an order arrives for this hotel, when `ms` have passed or
 * when the request is aborted, whichever is first. No timer or listener is left behind.
 */
export function kotWaitForOrder(code: string, ms: number, signal: AbortSignal): Promise<void> {
  const h = hotel(code, Date.now());
  if (h.pending.size > 0 || signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      h.polls.delete(done);
      h.lastSeen = Date.now();
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    h.polls.add(done);
    // only a few held polls per hotel: the oldest gives way
    while (h.polls.size > MAX_POLLS_PER_HOTEL) {
      const first = h.polls.values().next().value;
      if (!first || first === done) break;
      first();
    }
  });
}

/**
 * The hotel computer's own clock ("HHMMSS"), sent with each poll. A KOT's time is written by that clock, so "how long has
 * this order been waiting" is counted on it and not on the phone's (the hotel's kitchen display does the same).
 */
export function kotSetClock(code: string, tm: string) {
  if (!/^[0-2][0-9][0-5][0-9][0-5][0-9]$/.test(tm)) return;
  const sec = Number(tm.slice(0, 2)) * 3600 + Number(tm.slice(2, 4)) * 60 + Number(tm.slice(4, 6));
  if (sec >= 86400) return;
  const now = Date.now();
  const h = hotel(code, now);
  h.clk = sec;
  h.clkAt = now;
}

/** tbl = for a direct bill: the table the hotel program put it on ("" otherwise) */
export type KotResultIn = { id: string; ok: boolean; kot: string; msg: string; amt: string; tbl: string; rate: KotNoRate[] };

/** Validates the results the hotel posts; returns the cleaned list or an error text. */
export function kotCleanResults(raw: unknown): KotResultIn[] | string {
  if (typeof raw !== "object" || raw === null) return "Bad body";
  const list = (raw as { results?: unknown }).results;
  if (!Array.isArray(list) || list.length > MAX_PENDING_PER_HOTEL) return "Bad results";
  const out: KotResultIn[] = [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i] as Record<string, unknown> | null;
    if (typeof r !== "object" || r === null) return `Result ${i + 1}: bad entry`;
    if (typeof r.id !== "string" || !/^[0-9a-f]{16}$/.test(r.id)) return `Result ${i + 1}: bad id`;
    if (typeof r.ok !== "boolean") return `Result ${i + 1}: ok must be true or false`;
    const kot = clean(r.kot, 40); // a long order is saved as several KOTs: "101,102,103"; for a bill, the bill number
    const msg = clean(r.msg, 120);
    if (kot === null || msg === null) return `Result ${i + 1}: text too long or not printable ASCII`;
    const amt = clean(r.amt, 14); // a bill's net amount, e.g. "1234.00"
    if (amt === null || (amt !== "" && !/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(amt))) return `Result ${i + 1}: bad amount`;
    const tbl = clean(r.tbl, 3);
    if (tbl === null || (tbl !== "" && !KOT_TABLE_RE.test(tbl))) return `Result ${i + 1}: bad table`;
    // a bill refused for items that have no rate: their codes, names and quantities, for the phone to ask the rates
    const rate: KotNoRate[] = [];
    if (r.rate !== undefined) {
      if (!Array.isArray(r.rate) || r.rate.length > 20) return `Result ${i + 1}: bad rate list`;
      for (const v of r.rate as unknown[]) {
        if (typeof v !== "object" || v === null || Array.isArray(v)) return `Result ${i + 1}: bad rate list`;
        const c = clean((v as { c?: unknown }).c, 8);
        const n = clean((v as { n?: unknown }).n, 40);
        const q = clean((v as { q?: unknown }).q, 10);
        if (!c || !KOT_ID_RE.test(c) || n === null || q === null || (q !== "" && !/^[0-9]{1,6}(\.[0-9]{1,3})?$/.test(q))) return `Result ${i + 1}: bad rate list`;
        rate.push({ c, n, q });
      }
    }
    out.push({ id: r.id, ok: r.ok, kot, msg, amt, tbl: tbl.toUpperCase(), rate: r.ok ? [] : rate });
  }
  return out;
}

/** The hotel saved (or refused) orders: they move from pending to finished. */
export function kotPutResults(code: string, results: KotResultIn[]) {
  const now = Date.now();
  sweep(now);
  const h = hotel(code, now);
  h.lastSeen = now;
  for (const r of results) {
    const o = h.pending.get(r.id);
    const old = h.finished.get(r.id);
    // an order this server gave up on, which the hotel did save after all: the hotel is right
    if (!o && !(old && old.auto)) continue;
    const cid = o ? o.cid : old!.cid;
    const groom = o ? (o.guest ? o.room : "") : old!.groom;
    // a KOT saved for a phone that takes notifications: remembered, for its delay alarm
    if (o && o.dev && r.ok && r.kot && !o.bill && !o.settle && !o.shift && !o.deliver && !o.direct && h.kotDev.size < 4000) {
      for (const k of r.kot.split(",")) {
        const no = kotNoKey(k);
        if (no) h.kotDev.set(o.outlet + "\n" + no, { dev: o.dev, at: now, lvl: 0, due: 0, dueAt: 0 });
      }
    }
    h.pending.delete(r.id);
    h.finished.delete(r.id);
    h.finished.set(r.id, { cid, at: now, st: r.ok ? "done" : "fail", kot: r.kot, msg: r.msg, amt: r.amt, tbl: r.tbl, auto: false, groom, ...(r.rate.length > 0 ? { rate: r.rate } : {}) });
  }
  expire(h, now);
}

/* ------------------------------------------------------------------ staff side */

/** For a phone: is the hotel online, and its state (JSON text) with the hash of it. */
export function kotGetState(code: string): { online: boolean; hash: string; state: string | null; clk: number } {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (!h) return { online: false, hash: "", state: null, clk: -1 };
  // the hotel computer's clock right now (seconds of its day): what it last said, moved on by the time since; -1 = not known
  const clk = h.clk >= 0 && now - h.clkAt < 6 * 60 * 60_000 ? Math.floor(h.clk + (now - h.clkAt) / 1000) % 86400 : -1;
  return { online: isOnline(h, now), hash: h.hash, state: h.state, clk };
}

/**
 * A phone posts an order. The same cid again gives the same id (no second order). When the
 * hotel's state is known, an outlet, room or item that is not in it is refused.
 */
export function kotPutOrder(code: string, o: KotOrderIn): { id: string } | { error: string; status: number } {
  const now = Date.now();
  sweep(now);
  const h = hotel(code, now);
  expire(h, now);
  const had = h.cids.get(o.cid);
  if (had) return { id: had };

  // a hotel program that does not know a complimentary KOT would save it as a billed one: never pass one on to it
  if (o.compl) {
    if (!h.compls.has(o.outlet)) {
      return { error: "A complimentary KOT cannot be made from the phone at this hotel. Ask the cashier.", status: 422 };
    }
    if (o.table && !h.rooms.has(o.croom)) return { error: `Room ${o.croom} is not in the hotel's occupied rooms now.`, status: 422 };
  }
  // the same for a House Consumption KOT, and only in a name the hotel has sent
  if (o.hc) {
    if (!h.houses.has(o.outlet)) {
      return { error: "A House Consumption KOT cannot be made from the phone at this hotel. Ask the cashier.", status: 422 };
    }
    if (!h.hcs.has(o.hc)) return { error: "This name is not in the hotel's House Consumption list now. Open the table again.", status: 422 };
  }
  // a hotel program that does not know a direct bill would refuse it for having no table: never pass one on to it
  if (o.direct && !h.directs.has(o.outlet)) {
    return { error: "A direct bill cannot be made from the phone in this outlet. Choose a table.", status: 422 };
  }
  // a hotel program that does not know a table shift would take it for an empty KOT: never pass one on to it
  if (o.shift) {
    if (!h.shifts.has(o.outlet)) {
      return { error: "A table cannot be shifted from the phone at this hotel. Ask the cashier.", status: 422 };
    }
    // one KOT: only where the hotel program knows it (it would shift the whole table otherwise), and only a KOT it has sent
    if (o.kot) {
      if (!h.kshifts.has(o.outlet)) {
        return { error: "A KOT cannot be shifted from the phone at this hotel. Ask the cashier.", status: 422 };
      }
      if (!h.kots.has(o.outlet + "\n" + o.table + "\n" + o.kot)) {
        return { error: `KOT ${o.kot} is not on Table ${o.table} now. Open the table again.`, status: 422 };
      }
    }
    if (!h.tables.has(o.outlet + "\n" + o.to)) return { error: `Table ${o.to} is not in this outlet's tables now.`, status: 422 };
  }
  // a hotel program that does not know "delivered" would take it for an empty KOT: never pass one on to it.
  // And only for a KOT the hotel lists as waiting, on that table / in that room
  if (o.deliver) {
    if (!h.delivers.has(o.outlet)) {
      return { error: "An order cannot be marked delivered from the phone at this hotel. Ask the cashier.", status: 422 };
    }
    const no = kotNoKey(o.kot);
    const place = (o.table || o.room).toUpperCase();
    if (!h.pend.some((e) => e[0] === o.outlet && kotNoKey(e[3]) === no && (e[1].toUpperCase() === "R") === !o.table && e[2].toUpperCase() === place)) {
      return { error: `KOT ${o.kot} is not waiting in the kitchen now. Open Status again.`, status: 422 };
    }
  }
  if (h.state !== null) {
    if (!h.outlets.has(o.outlet)) return { error: "This outlet is not in the hotel's list now. Reload the page.", status: 422 };
    if (o.bill && !h.bills.has(o.outlet)) {
      return { error: "Bills from the phone are switched off at the hotel. Ask the cashier.", status: 422 };
    }
    if (o.settle && !h.settles.has(o.outlet)) {
      return { error: "Bill settlement from the phone is switched off at the hotel. Ask the cashier.", status: 422 };
    }
    // a hotel program that does not know part payments would settle the whole bill: never pass one on to it
    if (o.settle && o.recv !== "" && !h.parts.has(o.outlet)) {
      return { error: "Only the full amount can be taken from the phone at this hotel.", status: 422 };
    }
    // a hotel program that does not know a discount / an allowance would make the bill / take the money without it
    if ((o.bill || o.direct) && o.disc !== "") {
      if (!h.discs.has(o.outlet) || !(h.dmax > 0)) {
        return { error: "A discount cannot be given from the phone at this hotel. Ask the cashier.", status: 422 };
      }
      if (Number(o.disc) > h.dmax + 0.0001) return { error: `The discount from the phone can be up to ${h.dmax} %.`, status: 422 };
    }
    // a hotel program that does not know the guest's mobile number / name would make the bill without them
    if ((o.bill || o.direct) && (o.gphone !== "" || o.gname !== "") && !h.gphones.has(o.outlet)) {
      return { error: "The guest's mobile number cannot be sent from the phone at this hotel. Ask the cashier.", status: 422 };
    }
    if (o.settle && o.allow !== "") {
      if (!h.allows.has(o.outlet) || !(h.amax > 0)) {
        return { error: "An allowance cannot be given from the phone at this hotel. Ask the cashier.", status: 422 };
      }
      if (Number(o.allow) > h.amax + 0.004) return { error: `The allowance from the phone can be up to Rs. ${h.amax}.`, status: 422 };
    }
    if (o.settle && o.pm === "5") {
      if (!h.rcredits.has(o.outlet)) {
        return { error: "Room Credit from the phone is not available at this hotel. Ask the cashier.", status: 422 };
      }
      if (!h.rooms.has(o.croom)) return { error: `Room ${o.croom} is not in the hotel's occupied rooms now.`, status: 422 };
    }
    if (o.settle && o.pm === "4") {
      if (!h.btcOk.has(o.outlet)) {
        return { error: "B.T.C. from the phone is not available at this hotel. Ask the cashier.", status: 422 };
      }
      if (!h.btcs.has(o.pc)) return { error: "This account is not in the hotel's B.T.C. list now. Open the table again.", status: 422 };
    }
    if (o.direct) {
      // no table of the phone's choosing
    } else if (o.table) {
      if (!h.tables.has(o.outlet + "\n" + o.table)) return { error: `Table ${o.table} is not in this outlet's tables now.`, status: 422 };
    } else if (!h.rooms.has(o.room)) {
      return { error: `Room ${o.room} is not in the hotel's occupied rooms now.`, status: 422 };
    }
    for (const it of o.items) {
      if (!h.items.has(o.outlet + "\n" + it.c)) {
        return { error: `Item ${it.c} is not on this outlet's menu now. Take it out and send again.`, status: 422 };
      }
    }
  }
  if (h.pending.size >= MAX_PENDING_PER_HOTEL) {
    return { error: "Too many orders are waiting for the hotel computer. Tell the kitchen directly.", status: 507 };
  }
  let total = 0;
  for (const x of store.values()) total += x.pending.size;
  if (total >= MAX_PENDING_TOTAL) return { error: "The server is busy. Tell the kitchen directly.", status: 507 };

  const id = randomBytes(8).toString("hex");
  h.pending.set(id, { ...o, id, at: now });
  h.cids.set(o.cid, id);
  wake(h);
  return { id };
}

export type KotStatus = { id: string; st: "wait" | "done" | "fail" | "lost"; kot: string; msg: string; amt: string; tbl: string; rate?: KotNoRate[] };

/** For a phone: what became of its orders. An id nobody knows (server restarted) is "lost". */
export function kotStatus(code: string, ids: string[]): { online: boolean; orders: KotStatus[] } {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (h) expire(h, now);
  const orders = ids.map((id): KotStatus => {
    const f = h?.finished.get(id);
    if (f) return { id, st: f.st, kot: f.kot, msg: f.msg, amt: f.amt, tbl: f.tbl, ...(f.rate ? { rate: f.rate } : {}) };
    if (h?.pending.has(id)) return { id, st: "wait", kot: "", msg: "", amt: "", tbl: "" };
    return { id, st: "lost", kot: "", msg: "", amt: "", tbl: "" };
  });
  return { online: h ? isOnline(h, now) : false, orders };
}

/* ------------------------------------------------------------------ guest side */

/**
 * The guest of a room, from the link the hotel sent at check-in: https://checkin.co.in/r/<CODE><TOKEN>.
 * TOKEN (8 chars) is made by the hotel program from its secret KEY and that stay (registration, room, arrival),
 * and listed in state.gst for as long as the room is occupied: it stops working at checkout. With it a phone can
 * read the menu of the outlets the hotel opened to guests (flag W) and send a KOT to ITS OWN room, nothing else:
 * no other room, no table, no bill, no guest names.
 */

const GUEST_ORDERS_PER_10MIN = 8;
export const KOT_GUEST_MAX_ITEMS = 20;
export const KOT_GUEST_MAX_QTY = 20;
export const KOT_GUEST_OFF_MSG = "This link is not active now. Please call the reception.";
export const KOT_GUEST_WAIT_MSG = "The hotel's menu is not available right now. Please try again in a minute or call the reception.";

export type KotGuestView =
  | { error: string; status: number }
  | { online: boolean; room: string; hotel: string; hash: string; menu: string | null };

/** What a guest's phone shows: the room and the menu (JSON text; null when the phone has the current one or there is none). */
export function kotGuestView(code: string, token: string, have: string): KotGuestView {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (!h || h.state === null) return { error: KOT_GUEST_WAIT_MSG, status: 503 };
  const room = h.guests.get(token);
  if (!room) return { error: KOT_GUEST_OFF_MSG, status: 403 };
  let hotelName = "";
  try {
    const st = JSON.parse(h.state) as { hotel?: unknown };
    if (typeof st.hotel === "string") hotelName = st.hotel;
  } catch {
    /* the state was checked when it came: nothing to do */
  }
  return {
    online: isOnline(h, now), room, hotel: hotelName, hash: h.gHash,
    menu: h.gMenu !== null && have !== h.gHash ? h.gMenu : null,
  };
}

/** The items of a guest's order: 1 to 20 different ones of the menu the guest was shown, quantity 1 to 20, no remark. */
function guestItems(list: unknown, onMenu: (c: string) => boolean): KotItem[] | { error: string; status: number } {
  if (!Array.isArray(list) || list.length < 1 || list.length > KOT_GUEST_MAX_ITEMS) {
    return { error: `Between 1 and ${KOT_GUEST_MAX_ITEMS} items in one order`, status: 422 };
  }
  const items: KotItem[] = [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i] as Record<string, unknown> | null;
    if (typeof it !== "object" || it === null || Array.isArray(it)) return { error: "Bad order", status: 422 };
    const c = clean(it.c, 8);
    if (!c || !KOT_ID_RE.test(c)) return { error: "Bad order", status: 422 };
    if (typeof it.q !== "number" || !Number.isInteger(it.q) || it.q < 1 || it.q > KOT_GUEST_MAX_QTY) {
      return { error: `Quantity must be 1 to ${KOT_GUEST_MAX_QTY}`, status: 422 };
    }
    if (!onMenu(c)) return { error: "An item of your order is not on the menu now. Please open the menu again.", status: 422 };
    if (items.some((x) => x.c === c)) return { error: "Bad order", status: 422 };
    items.push({ c, q: it.q, m: "" });
  }
  return items;
}

/** A guest's order: items of a guest outlet, to the room of the token. Returns the order id or an error. */
export function kotGuestOrder(code: string, token: string, raw: unknown): { id: string } | { error: string; status: number } {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (!h || h.state === null) return { error: KOT_GUEST_WAIT_MSG, status: 503 };
  const room = h.guests.get(token);
  if (!room) return { error: KOT_GUEST_OFF_MSG, status: 403 };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { error: "Bad order", status: 422 };
  const r = raw as Record<string, unknown>;
  if (typeof r.cid !== "string" || !/^[A-Za-z0-9-]{16,40}$/.test(r.cid)) return { error: "Bad order id", status: 422 };
  const had = h.cids.get(r.cid);
  if (had) return { id: had };
  const outlet = clean(r.outlet, 8);
  if (!outlet || !KOT_ID_RE.test(outlet) || !h.gOutlets.has(outlet)) {
    return { error: "This menu is not open for orders from the room now. Please call the reception.", status: 422 };
  }
  const items = guestItems(r.items, (c) => h.gItems.has(outlet + "\n" + c));
  if (!Array.isArray(items)) return items;
  const note = cleanText(r.note, 25);
  if (note === null) return { error: "The note is too long (25 letters) or has letters other than English", status: 422 };
  if (!isOnline(h, now)) {
    return { error: "The hotel is not taking orders from the phone right now. Please call the reception.", status: 503 };
  }
  // a few orders in ten minutes from one room's link
  const hits = (h.gHits.get(token) ?? []).filter((t) => now - t < 10 * 60_000);
  if (hits.length >= GUEST_ORDERS_PER_10MIN) {
    return { error: "Too many orders in a short time. Please wait a few minutes or call the reception.", status: 429 };
  }
  const res = kotPutOrder(code, {
    cid: r.cid, outlet, room, table: "", pax: "", bill: false, settle: false, pm: "", pc: "", txn: "", rrn: "", chq: "", amt: "", recv: "",
    croom: "", compl: false, shift: false, to: "", kot: "", deliver: false, lines: [], hc: "", disc: "", gphone: "", gname: "", allow: "",
    waiter: "", by: "GUEST", items, note, guest: true, direct: false, rates: [],
  });
  if ("id" in res) {
    hits.push(now);
    h.gHits.set(token, hits);
  }
  return res;
}

/** For a guest's phone: what became of its orders (only with a token that is active). */
export function kotGuestStatus(code: string, token: string, ids: string[]): { online: boolean; orders: KotStatus[] } | { error: string; status: number } {
  const h = store.get(code);
  if (!h || h.state === null) return { error: KOT_GUEST_WAIT_MSG, status: 503 };
  const room = h.guests.get(token);
  if (!room) return { error: KOT_GUEST_OFF_MSG, status: 403 };
  // only this room's own guest orders: any other id is answered as one nobody knows
  const own = ids.filter((id) => {
    const p = h.pending.get(id);
    if (p) return p.guest && p.room === room;
    return h.finished.get(id)?.groom === room;
  });
  const r = kotStatus(code, own);
  const by = new Map(r.orders.map((o) => [o.id, o]));
  return { online: r.online, orders: ids.map((id) => by.get(id) ?? { id, st: "lost", kot: "", msg: "", amt: "", tbl: "" }) };
}

/* ------------------------------------------------------------------ a table's guest (QR on the table) */

/**
 * A guest at a restaurant table scans the QR printed for that table: https://checkin.co.in/t/<CODE><TOKEN>.
 * TOKEN (8 chars) is made by the hotel program from its secret KEY, the outlet and the table, and listed in
 * state.tbq while the hotel keeps table QR on (outlet flag U). The QR is printed and stays on the table, so anyone
 * who has seen it can open it: what the guest sends is therefore only a REQUEST. A waiter's phone shows it
 * (kotReqList) and the waiter sends it on as the table's KOT, or declines it. Nothing reaches the kitchen unseen.
 */

const TABLE_ASKS_PER_10MIN = 6;
const TABLE_ASKS_OPEN = 3; // unanswered requests of one table at a time
const MAX_REQS_PER_HOTEL = 300;
export const KOT_TABLE_OFF_MSG = "This QR code is not active now. Please call the waiter.";
const KOT_TABLE_WAIT_MSG = "The menu is not available right now. Please try again in a minute or call the waiter.";

export type KotTableView =
  | { error: string; status: number }
  | { online: boolean; table: string; outlet: string; hotel: string; hash: string; menu: string | null };

/** What a table guest's phone shows: the table, the outlet's name and its menu (JSON text; null when the phone has it). */
export function kotTableView(code: string, token: string, have: string): KotTableView {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (!h || h.state === null) return { error: KOT_TABLE_WAIT_MSG, status: 503 };
  const t = h.tblTok.get(token);
  if (!t) return { error: KOT_TABLE_OFF_MSG, status: 403 };
  let hotelName = "";
  try {
    const st = JSON.parse(h.state) as { hotel?: unknown };
    if (typeof st.hotel === "string") hotelName = st.hotel;
  } catch {
    /* the state was checked when it came */
  }
  const m = h.tMenu.get(t.o);
  return {
    online: isOnline(h, now), table: t.t, outlet: m?.name ?? "", hotel: hotelName, hash: m?.hash ?? "",
    menu: m && have !== m.hash ? m.json : null,
  };
}

/** A table guest asks for an order. It waits for a waiter; returns the request's id or an error. */
export function kotTableAsk(code: string, token: string, raw: unknown): { id: string; fresh: boolean; table: string } | { error: string; status: number } {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (!h || h.state === null) return { error: KOT_TABLE_WAIT_MSG, status: 503 };
  const t = h.tblTok.get(token);
  if (!t) return { error: KOT_TABLE_OFF_MSG, status: 403 };
  expire(h, now);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { error: "Bad order", status: 422 };
  const r = raw as Record<string, unknown>;
  if (typeof r.cid !== "string" || !/^[A-Za-z0-9-]{16,40}$/.test(r.cid)) return { error: "Bad order id", status: 422 };
  const had = h.rcids.get(r.cid);
  if (had) return { id: had, fresh: false, table: t.t };
  const items = guestItems(r.items, (c) => h.tItems.has(t.o + "\n" + c));
  if (!Array.isArray(items)) return items;
  const note = cleanText(r.note, 25);
  if (note === null) return { error: "The note is too long (25 letters) or has letters other than English", status: 422 };
  if (!isOnline(h, now)) return { error: "Orders from the phone are not being taken right now. Please call the waiter.", status: 503 };
  const hits = (h.tHits.get(token) ?? []).filter((x) => now - x < 10 * 60_000);
  let open = 0;
  let all = 0;
  for (const q of h.reqs.values()) {
    if (q.st !== "ask") continue;
    all++;
    if (q.token === token) open++;
  }
  if (hits.length >= TABLE_ASKS_PER_10MIN || open >= TABLE_ASKS_OPEN) {
    return { error: "Your earlier order is still waiting for the waiter. Please call the waiter.", status: 429 };
  }
  if (all >= MAX_REQS_PER_HOTEL || h.reqs.size >= MAX_REQS_PER_HOTEL * 4) {
    return { error: "Too many orders are waiting. Please call the waiter.", status: 507 };
  }
  const id = randomBytes(8).toString("hex");
  h.reqs.set(id, { id, cid: r.cid, token, outlet: t.o, table: t.t, items, note, at: now, st: "ask", order: "", endAt: 0 });
  h.rcids.set(r.cid, id);
  hits.push(now);
  h.tHits.set(token, hits);
  return { id, fresh: true, table: t.t };
}

export type KotTableStatus = { id: string; st: "ask" | "wait" | "done" | "fail" | "no" | "old" | "lost"; kot: string; warn: boolean };

/** For a table guest's phone: what became of what it asked for (only its own table's requests). */
export function kotTableStatus(code: string, token: string, ids: string[]): { online: boolean; orders: KotTableStatus[] } {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (h) expire(h, now);
  const orders = ids.map((id): KotTableStatus => {
    const r = h?.reqs.get(id);
    if (!h || !r || r.token !== token) return { id, st: "lost", kot: "", warn: false };
    if (r.st !== "taken") return { id, st: r.st, kot: "", warn: false };
    const f = h.finished.get(r.order);
    if (f) return { id, st: f.st, kot: f.st === "done" ? f.kot : "", warn: f.st === "done" && f.msg !== "" };
    if (h.pending.has(r.order)) return { id, st: "wait", kot: "", warn: false };
    return { id, st: "fail", kot: "", warn: false };
  });
  return { online: h ? isOnline(h, now) : false, orders };
}

export type KotReqOut = { id: string; outlet: string; table: string; items: KotItem[]; note: string; age: number };

/** For a waiter's phone: the table guests' requests nobody has answered yet, oldest first. */
export function kotReqList(code: string): KotReqOut[] {
  const now = Date.now();
  sweep(now);
  const h = store.get(code);
  if (!h) return [];
  expire(h, now);
  const out: KotReqOut[] = [];
  for (const r of h.reqs.values()) {
    if (r.st === "ask") out.push({ id: r.id, outlet: r.outlet, table: r.table, items: r.items, note: r.note, age: Math.max(0, Math.round((now - r.at) / 1000)) });
  }
  return out;
}

/** A waiter declines a request. False when it is not waiting any more. */
export function kotReqDecline(code: string, id: string): boolean {
  const h = store.get(code);
  const r = h?.reqs.get(id);
  if (!r || r.st !== "ask") return false;
  r.st = "no";
  r.endAt = Date.now();
  return true;
}

/**
 * A waiter accepts a request: the phone posts the table's KOT as usual (the waiter may have changed the items) and
 * names the request. The first phone gets it; a second one is refused, so one request never makes two KOTs.
 */
export function kotPutOrderForReq(code: string, o: KotOrderIn, reqId: string): { id: string } | { error: string; status: number } {
  const now = Date.now();
  const h = store.get(code);
  const had = h?.cids.get(o.cid);
  if (had) return { id: had };
  if (h) expire(h, now);
  const r = h?.reqs.get(reqId);
  if (!h || !r) return { error: "This guest's order is not waiting any more. Open the guests' orders again.", status: 409 };
  if (r.st === "taken") {
    // sent on, but the hotel computer refused that KOT: it may be sent on again
    if (h.finished.get(r.order)?.st !== "fail") return { error: "Another phone has already taken this guest's order.", status: 409 };
  } else if (r.st !== "ask") {
    return { error: r.st === "no" ? "This guest's order was declined." : "This guest's order waited too long and was closed. Ask the guest again.", status: 409 };
  }
  if (o.outlet !== r.outlet || o.table.toUpperCase() !== r.table || o.bill || o.settle || o.shift || o.direct || o.items.length === 0) {
    return { error: `This guest's order is for Table ${r.table}. Open it again from the guests' orders.`, status: 422 };
  }
  const res = kotPutOrder(code, o);
  if ("id" in res) {
    r.st = "taken";
    r.order = res.id;
    r.endAt = now;
  }
  return res;
}

/* ------------------------------------------------------------------ the delay alarm while the app is closed */

/**
 * A phone whose Staff KOT app is closed (or whose screen is off) runs nothing, so it cannot sound the delay tone.
 * A waiter may let the phone take notifications instead: the app gives this server the phone's push token
 * (kotPushSet), each KOT it sends carries the phone's id (KotOrderIn.dev), and kotPushDue, called every few
 * seconds by lib/kot-push.ts, says which phones must be told that a KOT of theirs has become "Order Delay" or
 * "Repeat Delay" - counted exactly as the app counts it: on the hotel computer's clock, with the hotel's minutes.
 * A phone whose app is open is not told: the app sounds its own tone.
 * Everything here is in memory only; after a restart of this server a phone registers again when its app is opened.
 */

export const KOT_DEV_RE = /^[A-Za-z0-9]{16,32}$/;
const KOT_PUSH_TOKEN_RE = /^[A-Za-z0-9_:\-]{60,500}$/;

export function kotCleanDev(v: unknown): string {
  return typeof v === "string" && KOT_DEV_RE.test(v) ? v : "";
}

/** KOT numbers are compared as the app compares them: "007" = "7", letters in capitals. */
function kotNoKey(v: string): string {
  const t = v.trim().toUpperCase();
  return /^[0-9]+$/.test(t) ? String(Number(t)) : t;
}

export function kotPushTokenOk(token: string): boolean {
  return KOT_PUSH_TOKEN_RE.test(token);
}

/** A phone gives its push token (or, with null, takes it back). False = refused. */
export function kotPushSet(code: string, dev: string, token: string | null): boolean {
  const now = Date.now();
  if (token === null) {
    store.get(code)?.devs.delete(dev);
    return true;
  }
  if (!KOT_DEV_RE.test(dev) || !KOT_PUSH_TOKEN_RE.test(token)) return false;
  const h = hotel(code, now);
  if (!h.devs.has(dev) && h.devs.size >= MAX_DEVS_PER_HOTEL) return false;
  h.devs.set(dev, { token, at: now, seen: now });
  return true;
}

/** The push token this server holds for a phone, or null. Only for sending to it (lib/kot-push.ts). */
export function kotPushToken(code: string, dev: string): string | null {
  return store.get(code)?.devs.get(dev)?.token ?? null;
}

/** The app of this phone is open and asking for the state. True = its push token is held here. */
export function kotPushSeen(code: string, dev: string): boolean {
  const d = store.get(code)?.devs.get(dev);
  if (!d) return false;
  d.seen = Date.now();
  return true;
}

/**
 * What the delay alarm needs to outlive a restart of this server (a deploy): each hotel's phones [id, push token, at, seen]
 * and which phone sent which KOT [key, phone id, at, lvl, due, dueAt]. lib/kot-push.ts hands it from the process that
 * stops to the one that starts (lib/kot-push-keep.ts); it is never logged and never goes to the database.
 */
export type KotPushKeep = { v: 1; hotels: [string, [string, string, number, number][], [string, string, number, number, number, number][]][] };

/** Null = no phone takes notifications: nothing to hand over. */
export function kotPushDump(): KotPushKeep | null {
  const hotels: KotPushKeep["hotels"] = [];
  for (const [code, h] of store) {
    if (h.devs.size === 0) continue;
    hotels.push([
      code,
      [...h.devs].map(([d, v]): [string, string, number, number] => [d, v.token, v.at, v.seen]),
      [...h.kotDev].map(([k, v]): [string, string, number, number, number, number] => [k, v.dev, v.at, v.lvl, v.due, v.dueAt]),
    ]);
  }
  return hotels.length > 0 ? { v: 1, hotels } : null;
}

/** Takes back what kotPushDump() gave, checked as if it came from outside. A phone already known here is left as it is. */
export function kotPushRestore(raw: unknown, now = Date.now()): { phones: number; kots: number } {
  const out = { phones: 0, kots: 0 };
  const r = raw as { v?: unknown; hotels?: unknown } | null;
  if (typeof r !== "object" || r === null || r.v !== 1 || !Array.isArray(r.hotels)) return out;
  const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= now + 60_000;
  for (const e of r.hotels.slice(0, MAX_HOTELS)) {
    if (!Array.isArray(e) || typeof e[0] !== "string" || !KOT_CODE_RE.test(e[0]) || !Array.isArray(e[1])) continue;
    const devs: [string, Dev][] = [];
    for (const d of e[1] as unknown[]) {
      if (!Array.isArray(d) || typeof d[0] !== "string" || typeof d[1] !== "string" || !time(d[2]) || !time(d[3])) continue;
      if (!KOT_DEV_RE.test(d[0]) || !KOT_PUSH_TOKEN_RE.test(d[1]) || now - Math.max(d[2], d[3]) > DEV_KEEP_MS) continue;
      devs.push([d[0], { token: d[1], at: d[2], seen: d[3] }]);
    }
    if (devs.length === 0) continue;
    const h = hotel(e[0], now);
    for (const [id, v] of devs) {
      if (h.devs.has(id) || h.devs.size >= MAX_DEVS_PER_HOTEL) continue;
      h.devs.set(id, v);
      out.phones++;
    }
    for (const k of Array.isArray(e[2]) ? (e[2] as unknown[]) : []) {
      if (!Array.isArray(k) || typeof k[0] !== "string" || typeof k[1] !== "string" || !time(k[2]) || !time(k[5])) continue;
      if (k[0].length > 40 || k[0].split("\n").length !== 2 || !h.devs.has(k[1]) || now - k[2] > DEV_KOT_MS) continue;
      if (![0, 2, 3].includes(k[3] as number) || ![0, 2, 3].includes(k[4] as number)) continue;
      if (h.kotDev.has(k[0]) || h.kotDev.size >= 4000) continue;
      h.kotDev.set(k[0], { dev: k[1], at: k[2], lvl: k[3] as number, due: k[4] as number, dueAt: k[5] });
      out.kots++;
    }
  }
  return out;
}

export type KotPush = { code: string; dev: string; token: string; title: string; body: string; tag: string };

/** The delay notifications to send now. Each KOT is told once at "Order Delay" and once at "Repeat Delay". */
export function kotPushDue(now = Date.now()): KotPush[] {
  const out: KotPush[] = [];
  for (const [code, h] of store) {
    if (h.devs.size === 0 || h.kotDev.size === 0 || h.dly[0] <= 0 || h.pend.length === 0) continue;
    // the list of waiting KOTs and the clock are the hotel computer's: without it nothing is known
    if (h.state === null || !isOnline(h, now) || h.clk < 0 || now - h.clkAt > 10 * 60_000) continue;
    const nowMin = Math.floor((((h.clk + (now - h.clkAt) / 1000) % 86400) + 86400) % 86400 / 60);
    const [d, r] = h.dly;
    for (const [o, kind, place, no, tm] of h.pend) {
      const k = h.kotDev.get(o + "\n" + kotNoKey(no));
      if (!k) continue;
      const m = /^([0-9]{1,2}):([0-9]{2})/.exec(tm);
      if (!m) continue;
      let min = nowMin - (Number(m[1]) * 60 + Number(m[2]));
      if (min < -720) min += 1440; // ordered before midnight
      const lvl = min > d + r ? 3 : min > d ? 2 : 0;
      if (lvl <= k.lvl) continue;
      const dv = h.devs.get(k.dev);
      if (!dv) {
        k.lvl = lvl; // that phone takes no notifications (any more)
        continue;
      }
      if (k.due !== lvl) {
        k.due = lvl; // it has just become late
        k.dueAt = now;
      }
      if (dv.seen > k.dueAt) {
        k.lvl = lvl; // the app was open after that: it has sounded its own tone
      } else if (now - dv.seen > DEV_OPEN_MS) {
        k.lvl = lvl; // the app is closed: a notification
        out.push({
          code, dev: k.dev, token: dv.token,
          title: lvl >= 3 ? "Order delayed AGAIN" : "Order delayed",
          body: `${kind === "R" ? "Room" : "Table"} ${place} - KOT ${no} is waiting in the kitchen for ${min} minutes.`,
          tag: `kot-${o}-${kotNoKey(no)}`,
        });
      }
      // else: the app may be open (it asked a moment ago): looked at again on the next round
    }
  }
  return out;
}

/** The phones to tell that a guest asked for an order from a table's QR: every phone of the hotel whose app is closed. */
export function kotPushForAsk(code: string, table: string, now = Date.now()): KotPush[] {
  const h = store.get(code);
  if (!h) return [];
  const out: KotPush[] = [];
  for (const [dev, dv] of h.devs) {
    if (now - dv.seen <= DEV_OPEN_MS) continue; // its app is open: it shows the request with a tone itself
    out.push({ code, dev, token: dv.token, title: "A guest's order is waiting", body: `Table ${table} - open Staff KOT to accept it.`, tag: `req-${table}` });
  }
  return out;
}
