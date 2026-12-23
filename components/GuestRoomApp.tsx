"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * The guest's own page: https://checkin.co.in/r/<CODE><TOKEN>, the link the hotel's checkin.exe sends to the
 * guest's mobile at check-in. Two buttons: Food & Beverages (the hotel's menu; an order goes to the kitchen as a
 * KOT of the guest's own room) and Housekeeping (not made yet).
 *
 * The token is one stay in one room: the relay (lib/kot-relay.ts, "guest side") answers with that room's number,
 * the hotel's name and the menu, and takes orders for that room only. It stops working at checkout.
 *
 * The same page serves a restaurant table (kind "table"): https://checkin.co.in/t/<CODE><TOKEN>, the QR the hotel
 * prints for each table. There is no home screen then: the outlet's menu opens at once, and what the guest sends is
 * a request that a waiter confirms on the Staff KOT app before it becomes the table's KOT ("a table's guest" in the relay).
 *
 * What the phone keeps (localStorage, per link): the orders sent from this phone in the last 24 hours (item
 * names, quantities, KOT number). No name and no mobile number is asked or kept here.
 */

const VIEW_EVERY_MS = 20_000;
const STATUS_EVERY_MS = 2_000;
const ASK_EVERY_MS = 4_000; // a table's request waits for a person: asked less often
const MAX_ROWS = 200; // item rows drawn at one time
const MAX_LINES = 20; // items in one order (the relay's limit)
const MAX_QTY = 20;
const MINE_MS = 24 * 60 * 60 * 1000;
const MINE_MAX = 30;

type Named = { c: string; n: string };
type Item = { o: string; c: string; n: string; r: number; g: string; s: string };
type Menu = { outlets: Named[]; groups: Named[]; items: Item[] };
type Line = { n: string; q: number; r: number };
/**
 * st: send = not yet at the server, wait = at the server, done = saved by the hotel as KOT `kot`, fail = not taken.
 * A table's request also: ask = waiting for a waiter, no = the waiter declined it, old = nobody answered in time.
 */
type Mine = { cid: string; id: string; at: number; o: string; lines: Line[]; note: string; st: "send" | "wait" | "done" | "fail" | "ask" | "no" | "old"; kot: string; warn: boolean };
type Gate = "load" | "ok" | "off" | "wait" | "net";

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").trim();

function toMenu(raw: unknown): Menu | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const list = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]).filter(Array.isArray) : []) as unknown[][];
  const outlets = list("outlets").map((e) => ({ c: str(e[0]), n: str(e[1]) || str(e[0]) })).filter((x) => x.c);
  const groups = list("groups").map((e) => ({ c: str(e[0]), n: str(e[1]) })).filter((x) => x.c && x.n);
  const items = list("items")
    .map((e) => ({ o: str(e[0]), c: str(e[1]), n: str(e[2]), r: typeof e[3] === "number" ? e[3] : 0, g: str(e[4]), s: str(e[2]).toLowerCase() }))
    .filter((x) => x.o && x.c && x.n && x.r > 0);
  if (outlets.length === 0 || items.length === 0) return null;
  return { outlets, groups, items };
}

function rs(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString("en-IN") : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** "MASALA DOSA" -> "Masala Dosa": the hotel's item names are typed in capitals. */
function nice(s: string): string {
  return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase()) : s;
}

function newCid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* below */
  }
  let s = "";
  for (let i = 0; i < 32; i++) s += "0123456789abcdef"[Math.floor(Math.random() * 16)];
  return s;
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function loadMine(key: string): Mine[] {
  try {
    const a = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(a)) return [];
    const now = Date.now();
    return (a as Mine[]).filter((m) => m && typeof m.cid === "string" && typeof m.at === "number" && now - m.at < MINE_MS && Array.isArray(m.lines)).slice(0, MINE_MAX);
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ pieces */

function Shell({ hotel, room, tag, back, title, children }: { hotel: string; room: string; tag?: string; back?: () => void; title?: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col bg-[#e4e7ed] text-[#241d12]">
      <header className="sticky top-0 z-20 bg-[#ef9f27] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] text-[#2b1d0e] shadow-sm">
        <div className="flex items-center gap-3">
          {back && (
            <button type="button" onClick={back} aria-label="Back" className="-ml-1 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#2b1d0e]/10 text-[20px] leading-none active:bg-[#2b1d0e]/20">
              &#8249;
            </button>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] font-semibold uppercase tracking-[0.08em] opacity-80">{hotel || "Welcome"}</p>
            <h1 className="truncate text-[18px] font-bold leading-tight">{title ?? "Guest services"}</h1>
          </div>
          {room && (
            <div className="shrink-0 rounded-xl bg-[#5f1c24] px-3 py-1.5 text-center text-[#ffd98a]">
              <p className="text-[9px] font-semibold uppercase tracking-[0.1em] opacity-90">{tag ?? "Room"}</p>
              <p className="text-[17px] font-bold leading-none tabular-nums">{room}</p>
            </div>
          )}
        </div>
      </header>
      {children}
    </div>
  );
}

function Notice({ tone, children }: { tone: "warn" | "bad" | "good"; children: React.ReactNode }) {
  const c = tone === "good" ? "bg-[#e3f3e8] text-[#1f6d33] ring-[#b9dfc4]" : tone === "bad" ? "bg-[#fdeceb] text-[#a11d22] ring-[#f3c2c0]" : "bg-[#fff1d1] text-[#7a4300] ring-[#e9b44c]";
  return <div className={`rounded-xl px-3.5 py-2.5 text-[13.5px] leading-snug ring-1 ${c}`}>{children}</div>;
}

function Stepper({ q, onMinus, onPlus, name }: { q: number; onMinus: () => void; onPlus: () => void; name: string }) {
  return (
    <div className="flex shrink-0 items-center overflow-hidden rounded-full bg-[#5f1c24] text-[#ffd98a]">
      <button type="button" onClick={onMinus} aria-label={`One less ${name}`} className="grid h-9 w-9 place-items-center text-[20px] font-semibold leading-none active:bg-black/20">
        &#8722;
      </button>
      <span className="min-w-6 text-center text-[15px] font-bold tabular-nums text-white">{q}</span>
      <button type="button" onClick={onPlus} disabled={q >= MAX_QTY} aria-label={`One more ${name}`} className="grid h-9 w-9 place-items-center text-[20px] font-semibold leading-none active:bg-black/20 disabled:opacity-40">
        +
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ the page */

export default function GuestRoomApp({ code, token, kind = "room" }: { code: string; token: string; kind?: "room" | "table" }) {
  const tbl = kind === "table"; // a restaurant table's QR: the order waits for a waiter
  const tag = tbl ? "Table" : "Room";
  const who = tbl ? "the waiter" : "the reception";
  const [gate, setGate] = useState<Gate>("load");
  const [gateMsg, setGateMsg] = useState("");
  const [hotel, setHotel] = useState("");
  const [room, setRoom] = useState("");
  const [online, setOnline] = useState(true);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [view, setView] = useState<"home" | "menu" | "cart" | "orders">(tbl ? "menu" : "home");
  const [outlet, setOutlet] = useState("");
  const [group, setGroup] = useState("");
  const [q, setQ] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({}); // "<outlet>\n<item code>" -> quantity
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [mine, setMine] = useState<Mine[]>([]);
  const [just, setJust] = useState(""); // cid of the order just placed (the orders screen opens on it)
  const hashRef = useRef("");
  const mineKey = `ck${kind}:${code}${token}`;

  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(`/api/${kind}/${code}${path}`, {
        ...init,
        cache: "no-store",
        headers: { ...(init?.headers ?? {}), "X-Guest-Token": token },
      });
      let body: Record<string, unknown> = {};
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch {
        /* not JSON */
      }
      return { status: res.status, body };
    },
    [code, token, kind]
  );

  /* ---- the room, the hotel and its menu */
  const refresh = useCallback(async () => {
    if (!code || !token) {
      setGate("off");
      return;
    }
    try {
      const { status, body } = await api(`/menu?h=${hashRef.current}`);
      if (status === 200 && body.ok === true) {
        setHotel(str(body.hotel));
        setRoom(str(tbl ? body.table : body.room));
        setOnline(body.online === true);
        const h = str(body.hash);
        if (body.menu !== undefined) {
          const m = toMenu(body.menu);
          setMenu(m);
          hashRef.current = m ? h : "";
        } else if (h === "") {
          setMenu(null);
          hashRef.current = "";
        }
        setGate("ok");
        setGateMsg("");
      } else if (status === 403 || status === 400) {
        setGate("off");
      } else if (status === 503) {
        setGate((g) => (g === "ok" ? g : "wait"));
        setGateMsg(str(body.error));
        if (status === 503) setOnline(false);
      } else {
        setGate((g) => (g === "ok" ? g : "net"));
      }
    } catch {
      setGate((g) => (g === "ok" ? g : "net"));
    }
  }, [api, code, token, tbl]);

  useEffect(() => {
    setMine(loadMine(mineKey));
    refresh();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, VIEW_EVERY_MS);
    const seen = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [refresh, mineKey]);

  const saveMine = useCallback(
    (fn: (a: Mine[]) => Mine[]) => {
      setMine((old) => {
        const next = fn(old).slice(0, MINE_MAX);
        try {
          localStorage.setItem(mineKey, JSON.stringify(next));
        } catch {
          /* private mode: the list lives until the page closes */
        }
        return next;
      });
    },
    [mineKey]
  );

  /* ---- what became of the orders that are with the server */
  const waiting = useMemo(() => mine.filter((m) => (m.st === "wait" || m.st === "ask") && m.id).map((m) => m.id).slice(0, 10).join(","), [mine]);
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const look = async () => {
      try {
        const { status, body } = await api(`/status?ids=${waiting}`);
        if (stop || status !== 200 || !Array.isArray(body.orders)) return;
        const got = new Map<string, { st: string; kot: string; warn: boolean }>();
        for (const o of body.orders as Record<string, unknown>[]) got.set(str(o.id), { st: str(o.st), kot: str(o.kot), warn: o.warn === true });
        saveMine((a) =>
          a.map((m) => {
            const g = m.st === "wait" || m.st === "ask" ? got.get(m.id) : undefined;
            if (!g || g.st === m.st) return m;
            if (g.st === "ask") return m; // never back from "accepted" to "waiting"
            if (g.st === "wait") return { ...m, st: "wait" }; // a waiter accepted it: it is on its way to the hotel computer
            if (g.st === "done") return { ...m, st: "done", kot: g.kot, warn: g.warn };
            if (g.st === "no" || g.st === "old") return { ...m, st: g.st };
            return { ...m, st: "fail" }; // "fail", or "lost" (the server was restarted before the hotel took it)
          })
        );
      } catch {
        /* the next round tries again */
      }
    };
    look();
    const t = setInterval(look, tbl ? ASK_EVERY_MS : STATUS_EVERY_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [waiting, api, saveMine, tbl]);

  /* ---- the menu of the chosen outlet */
  const curOutlet = menu ? (menu.outlets.some((o) => o.c === outlet) ? outlet : menu.outlets[0].c) : "";
  const outletItems = useMemo(() => (menu ? menu.items.filter((i) => i.o === curOutlet) : []), [menu, curOutlet]);
  const groups = useMemo(() => {
    if (!menu) return [];
    const used = new Set(outletItems.map((i) => i.g));
    return menu.groups.filter((g) => used.has(g.c));
  }, [menu, outletItems]);
  const curGroup = groups.some((g) => g.c === group) ? group : "";
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return outletItems.filter((i) => (!curGroup || i.g === curGroup) && words.every((w) => i.s.includes(w)));
  }, [outletItems, curGroup, q]);

  const lines = useMemo(
    () => outletItems.filter((i) => (cart[i.o + "\n" + i.c] ?? 0) > 0).map((i) => ({ item: i, q: cart[i.o + "\n" + i.c] })),
    [outletItems, cart]
  );
  const count = lines.reduce((a, l) => a + l.q, 0);
  const total = lines.reduce((a, l) => a + l.q * l.item.r, 0);

  const setQty = (i: Item, n: number) => {
    const k = i.o + "\n" + i.c;
    const v = Math.max(0, Math.min(MAX_QTY, n));
    if (v > 0 && cart[k] === undefined && lines.length >= MAX_LINES) {
      setErr(`One order can have ${MAX_LINES} different items. Place this order, then order the rest.`);
      return;
    }
    setErr("");
    setCart((c) => {
      const next = { ...c };
      if (v === 0) delete next[k];
      else next[k] = v;
      return next;
    });
  };

  /* ---- place the order */
  const place = async () => {
    if (busy || lines.length === 0) return;
    setBusy(true);
    setErr("");
    const cid = newCid();
    const rec: Mine = {
      cid, id: "", at: Date.now(), o: curOutlet, note: note.trim(), st: "send", kot: "", warn: false,
      lines: lines.map((l) => ({ n: l.item.n, q: l.q, r: l.item.r })),
    };
    try {
      const { status, body } = await api("/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cid, outlet: curOutlet, items: lines.map((l) => ({ c: l.item.c, q: l.q })), note: note.trim() }),
      });
      if (status === 200 && body.ok === true && str(body.id)) {
        saveMine((a) => [{ ...rec, id: str(body.id), st: tbl ? "ask" : "wait" }, ...a]);
        setCart((c) => {
          const next = { ...c };
          for (const l of lines) delete next[l.item.o + "\n" + l.item.c];
          return next;
        });
        setNote("");
        setAsk(false);
        setJust(cid);
        setView("orders");
      } else if (status === 403) {
        setGate("off");
      } else {
        setErr(str(body.error) || `The order could not be sent. Please try again or call ${who}.`);
        setAsk(false);
        if (status === 422 || status === 503) refresh();
      }
    } catch {
      setErr("No internet connection. The order was not sent. Please try again.");
      setAsk(false);
    }
    setBusy(false);
  };

  /* ------------------------------------------------------------------ screens */

  if (gate !== "ok") {
    return (
      <Shell hotel={hotel} room="">
        <main className="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
          {gate === "load" ? (
            <p className="text-[15px] text-[#5b6472]">Opening ...</p>
          ) : (
            <div className="w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/10">
              <div className="bg-[#5f1c24] px-5 py-3 text-[15px] font-semibold text-[#ffd98a]">
                {gate === "off" ? (tbl ? "This QR code is not active" : "This link is not active") : gate === "wait" ? "Please try again in a minute" : "No connection"}
              </div>
              <p className="px-5 py-4 text-[14px] leading-relaxed text-[#3d3527]">
                {gate === "off"
                  ? tbl
                    ? "Orders from this table's QR code are not being taken now. Please call the waiter."
                    : "The link works while you are staying in the room. If you are still in the hotel, please ask the reception for a new link."
                  : gate === "wait"
                    ? gateMsg || "The hotel's menu is not available right now."
                    : "The page could not reach the server. Check the internet on your phone."}
              </p>
              {gate !== "off" && (
                <div className="px-5 pb-5">
                  <button type="button" onClick={() => refresh()} className="w-full rounded-xl bg-[#ef9f27] py-3 text-[15px] font-bold text-[#2b1d0e] active:bg-[#dd8f1c]">
                    Try again
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </Shell>
    );
  }

  const active = mine.filter((m) => m.st === "send" || m.st === "wait" || m.st === "ask").length;
  const first: "home" | "menu" = tbl ? "menu" : "home";

  if (view === "home" && !tbl) {
    return (
      <Shell hotel={hotel} room={room} tag={tag}>
        <main className="flex-1 px-4 pb-10 pt-5">
          <p className="px-1 text-[15px] font-semibold">Welcome. What would you like?</p>
          <div className="mt-3 grid gap-3">
            <button
              type="button"
              onClick={() => setView("menu")}
              className="flex items-center gap-4 rounded-2xl bg-white p-4 text-left shadow-sm ring-1 ring-black/10 active:bg-[#fbf3e0]"
            >
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-[#ef9f27] text-[#2b1d0e]">
                <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 3v7a2 2 0 0 0 2 2h0a2 2 0 0 0 2-2V3M6 3v18M17 3c-1.7 1-3 3.2-3 6v4h3m0-10v18" />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-bold">Food &amp; Beverages</span>
                <span className="mt-0.5 block text-[13px] leading-snug text-[#5b6472]">See the menu and order to your room</span>
              </span>
              <span aria-hidden className="text-[26px] leading-none text-[#b08a4a]">&#8250;</span>
            </button>
            <div className="flex items-center gap-4 rounded-2xl bg-white/60 p-4 ring-1 ring-black/5">
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-[#d3d8e1] text-[#6b7482]">
                <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 18v-6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v6M3 15h18M6 9V7a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2M3 18v2M21 18v2" />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-bold text-[#6b7482]">Housekeeping</span>
                <span className="mt-0.5 block text-[13px] leading-snug text-[#7d8693]">Coming soon. For now, please call the reception.</span>
              </span>
            </div>
          </div>
          {mine.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setJust("");
                setView("orders");
              }}
              className="mt-5 flex w-full items-center justify-between rounded-2xl bg-[#5f1c24] px-4 py-3.5 text-left text-[#ffd98a] shadow-sm active:bg-[#4d151c]"
            >
              <span className="text-[15px] font-semibold">My orders</span>
              <span className="text-[13px]">{active > 0 ? `${active} being sent` : `${mine.length} today`} &#8250;</span>
            </button>
          )}
          <p className="mt-8 px-1 text-center text-[12px] leading-relaxed text-[#7d8693]">
            This page is for Room {room} and works during your stay.
          </p>
        </main>
      </Shell>
    );
  }

  if (view === "orders") {
    return (
      <Shell hotel={hotel} room={room} tag={tag} back={() => setView(first)} title="My orders">
        <main className="flex-1 px-4 pb-10 pt-4">
          {mine.length === 0 && <p className="mt-10 text-center text-[14px] text-[#5b6472]">No order from this phone yet.</p>}
          <ul className="grid gap-3">
            {mine.map((m) => {
              const sum = m.lines.reduce((a, l) => a + l.q * l.r, 0);
              return (
                <li key={m.cid} className={`overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ${m.cid === just ? "ring-2 ring-[#ef9f27]" : "ring-black/10"}`}>
                  <div
                    className={`flex items-baseline justify-between gap-2 px-4 py-2 text-[13px] font-semibold ${
                      m.st === "done" ? "bg-[#178a36] text-white" : m.st === "fail" || m.st === "no" || m.st === "old" ? "bg-[#c1272d] text-white" : "bg-[#ef9f27] text-[#2b1d0e]"
                    }`}
                  >
                    <span>
                      {m.st === "done"
                        ? tbl ? "Order confirmed" : "Order received"
                        : m.st === "fail"
                          ? "Order NOT received"
                          : m.st === "no" || m.st === "old"
                            ? "Order NOT taken"
                            : m.st === "ask"
                              ? "Waiting for the waiter ..."
                              : tbl ? "Confirmed - going to the kitchen ..." : "Sending to the hotel ..."}
                    </span>
                    <span className="tabular-nums opacity-90">{timeOf(m.at)}</span>
                  </div>
                  <div className="px-4 py-3">
                    <ul className="grid gap-1 text-[14px]">
                      {m.lines.map((l, i) => (
                        <li key={i} className="flex justify-between gap-3">
                          <span className="min-w-0">
                            <span className="font-semibold tabular-nums">{l.q} &times;</span> {nice(l.n)}
                          </span>
                          <span className="shrink-0 tabular-nums text-[#5b6472]">{rs(l.q * l.r)}</span>
                        </li>
                      ))}
                    </ul>
                    {m.note && <p className="mt-1.5 text-[12.5px] italic text-[#5b6472]">Note: {m.note}</p>}
                    <div className="mt-2 flex items-baseline justify-between border-t border-black/10 pt-2 text-[13.5px]">
                      <span className="text-[#5b6472]">{m.st === "done" && m.kot ? `Order no. ${m.kot}` : "Total"}</span>
                      <span className="font-bold tabular-nums">Rs {rs(sum)}</span>
                    </div>
                    {m.st === "done" && (
                      <p className="mt-2 text-[12.5px] leading-snug text-[#1f6d33]">
                        {m.warn
                          ? `The hotel has your order. To be sure the kitchen has seen it, please also tell ${who}.`
                          : tbl ? "The waiter has confirmed your order. It will be served at your table." : "The kitchen has your order. It will be brought to your room."}
                      </p>
                    )}
                    {m.st === "ask" && (
                      <p className="mt-2 text-[12.5px] leading-snug text-[#7a4300]">A waiter will check your order and confirm it. Please keep this page open.</p>
                    )}
                    {m.st === "fail" && (
                      <p className="mt-2 text-[12.5px] leading-snug text-[#a11d22]">The hotel could not take this order. Please order again or call {who}.</p>
                    )}
                    {m.st === "no" && <p className="mt-2 text-[12.5px] leading-snug text-[#a11d22]">The waiter could not take this order. Please call the waiter.</p>}
                    {m.st === "old" && <p className="mt-2 text-[12.5px] leading-snug text-[#a11d22]">No one confirmed this order in time. Please call the waiter.</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          <button type="button" onClick={() => setView("menu")} className="mt-5 w-full rounded-xl bg-[#ef9f27] py-3 text-[15px] font-bold text-[#2b1d0e] shadow-sm active:bg-[#dd8f1c]">
            Order something else
          </button>
          <p className="mt-4 text-center text-[12px] text-[#7d8693]">Taxes are extra as applicable.</p>
        </main>
      </Shell>
    );
  }

  if (!menu) {
    return (
      <Shell hotel={hotel} room={room} tag={tag} back={tbl ? undefined : () => setView("home")} title={tbl ? "Menu" : "Food & Beverages"}>
        <main className="flex-1 px-4 pt-6">
          <Notice tone="warn">The menu is not on the phone at this hotel right now. Please call {who} to order.</Notice>
        </main>
      </Shell>
    );
  }

  if (view === "cart") {
    return (
      <Shell hotel={hotel} room={room} tag={tag} back={() => { setAsk(false); setView("menu"); }} title="Your order">
        <main className="flex-1 px-4 pb-44 pt-4">
          {!online && (
            <div className="mb-3">
              <Notice tone="warn">The hotel is not taking orders from the phone right now. Please call {who}.</Notice>
            </div>
          )}
          {lines.length === 0 ? (
            <p className="mt-10 text-center text-[14px] text-[#5b6472]">Nothing in the order. Go back and add items.</p>
          ) : (
            <>
              <ul className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/10">
                {lines.map((l) => (
                  <li key={l.item.c} className="flex items-center gap-3 border-b border-black/5 px-4 py-3 last:border-b-0">
                    <div className="min-w-0 flex-1">
                      <p className="text-[14.5px] font-semibold leading-snug">{nice(l.item.n)}</p>
                      <p className="mt-0.5 text-[12.5px] tabular-nums text-[#5b6472]">
                        Rs {rs(l.item.r)} &times; {l.q} = <span className="font-semibold text-[#241d12]">Rs {rs(l.item.r * l.q)}</span>
                      </p>
                    </div>
                    <Stepper q={l.q} name={l.item.n} onMinus={() => setQty(l.item, l.q - 1)} onPlus={() => setQty(l.item, l.q + 1)} />
                  </li>
                ))}
              </ul>
              <label className="mt-4 block text-[13px] font-semibold text-[#3d3527]" htmlFor="gnote">
                Note for the kitchen (optional)
              </label>
              <input
                id="gnote"
                value={note}
                maxLength={25}
                onChange={(e) => setNote(e.target.value.replace(/[^\x20-\x7E]/g, "").replace(/["\\]/g, ""))}
                placeholder="e.g. less spicy"
                autoComplete="off"
                className="mt-1 w-full rounded-xl border-0 bg-white px-3.5 py-3 text-[15px] shadow-sm ring-1 ring-black/10 placeholder:text-[#9aa1ad] focus:outline-none focus:ring-2 focus:ring-[#ef9f27]"
              />
              <p className="mt-1 text-[11.5px] text-[#7d8693]">English letters, up to 25.</p>
            </>
          )}
          {err && (
            <div className="mt-4">
              <Notice tone="bad">{err}</Notice>
            </div>
          )}
        </main>
        {lines.length > 0 && (
          <div className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-xl bg-white px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3 shadow-[0_-4px_16px_rgba(0,0,0,0.12)]">
            <div className="flex items-baseline justify-between text-[14px]">
              <span className="text-[#5b6472]">
                {count} {count === 1 ? "item" : "items"} &middot; taxes extra
              </span>
              <span className="text-[18px] font-bold tabular-nums">Rs {rs(total)}</span>
            </div>
            {ask ? (
              <div className="mt-2.5">
                <p className="text-[13.5px] font-semibold">{tbl ? `Send this order for Table ${room}? A waiter will confirm it.` : `Send this order to the kitchen for Room ${room}?`}</p>
                <div className="mt-2 grid grid-cols-2 gap-2.5">
                  <button type="button" disabled={busy} onClick={() => setAsk(false)} className="rounded-xl bg-[#d3d8e1] py-3 text-[15px] font-semibold active:bg-[#c3c9d4] disabled:opacity-50">
                    Not yet
                  </button>
                  <button type="button" disabled={busy} onClick={place} className="rounded-xl bg-[#178a36] py-3 text-[15px] font-bold text-white active:bg-[#126e2b] disabled:opacity-60">
                    {busy ? "Sending ..." : "Yes, order"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!online}
                onClick={() => {
                  setErr("");
                  setAsk(true);
                }}
                className="mt-2.5 w-full rounded-xl bg-[#5f1c24] py-3.5 text-[16px] font-bold text-[#ffd98a] active:bg-[#4d151c] disabled:opacity-50"
              >
                Place order
              </button>
            )}
          </div>
        )}
      </Shell>
    );
  }

  /* ---- the menu */
  return (
    <Shell hotel={hotel} room={room} tag={tag} back={tbl ? undefined : () => setView("home")} title={tbl ? nice(menu.outlets.find((o) => o.c === curOutlet)?.n ?? "") || "Menu" : "Food & Beverages"}>
      <div className="sticky top-[calc(env(safe-area-inset-top)+3.75rem)] z-10 bg-[#e4e7ed] px-4 pb-2 pt-3">
        {menu.outlets.length > 1 && (
          <div className="mb-2.5 flex gap-1 rounded-xl bg-[#d3d8e1] p-1">
            {menu.outlets.map((o) => (
              <button
                key={o.c}
                type="button"
                onClick={() => {
                  setOutlet(o.c);
                  setGroup("");
                  setQ("");
                }}
                className={`min-w-0 flex-1 truncate rounded-lg px-2 py-2 text-[13.5px] font-semibold ${o.c === curOutlet ? "bg-[#5f1c24] text-[#ffd98a] shadow-sm" : "text-[#3d3527]"}`}
              >
                {nice(o.n)}
              </button>
            ))}
          </div>
        )}
        {tbl && mine.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setJust("");
              setView("orders");
            }}
            className="mb-2.5 flex w-full items-center justify-between rounded-xl bg-[#5f1c24] px-3.5 py-2.5 text-left text-[#ffd98a] shadow-sm active:bg-[#4d151c]"
          >
            <span className="text-[14px] font-semibold">My orders</span>
            <span className="text-[12.5px]">{active > 0 ? `${active} waiting` : `${mine.length} sent`} &#8250;</span>
          </button>
        )}
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search the menu"
          type="search"
          autoComplete="off"
          className="w-full rounded-xl border-0 bg-white px-3.5 py-2.5 text-[15px] shadow-sm ring-1 ring-black/10 placeholder:text-[#9aa1ad] focus:outline-none focus:ring-2 focus:ring-[#ef9f27]"
        />
        {groups.length > 1 && (
          <div className="-mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {[{ c: "", n: "All" }, ...groups].map((g) => (
              <button
                key={g.c || "all"}
                type="button"
                onClick={() => setGroup(g.c)}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-semibold ring-1 ${g.c === curGroup ? "bg-[#ef9f27] text-[#2b1d0e] ring-[#d98c1a]" : "bg-white text-[#3d3527] ring-black/10"}`}
              >
                {nice(g.n)}
              </button>
            ))}
          </div>
        )}
      </div>
      <main className={`flex-1 px-4 pt-1 ${count > 0 ? "pb-28" : "pb-10"}`}>
        {!online && (
          <div className="mb-3">
            <Notice tone="warn">The hotel is not taking orders from the phone right now. You can see the menu; to order, please call {who}.</Notice>
          </div>
        )}
        {err && (
          <div className="mb-3">
            <Notice tone="bad">{err}</Notice>
          </div>
        )}
        {shown.length === 0 ? (
          <p className="mt-10 text-center text-[14px] text-[#5b6472]">Nothing on the menu matches.</p>
        ) : (
          <ul className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/10">
            {shown.slice(0, MAX_ROWS).map((i) => {
              const n = cart[i.o + "\n" + i.c] ?? 0;
              return (
                <li key={i.c} className={`flex items-center gap-3 border-b border-black/5 px-4 py-3 last:border-b-0 ${n > 0 ? "bg-[#fff8e8]" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14.5px] font-semibold leading-snug">{nice(i.n)}</p>
                    <p className="mt-0.5 text-[13px] tabular-nums text-[#7a4300]">Rs {rs(i.r)}</p>
                  </div>
                  {n > 0 ? (
                    <Stepper q={n} name={i.n} onMinus={() => setQty(i, n - 1)} onPlus={() => setQty(i, n + 1)} />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setQty(i, 1)}
                      aria-label={`Add ${i.n}`}
                      className="shrink-0 rounded-full bg-white px-5 py-2 text-[13.5px] font-bold text-[#5f1c24] ring-1 ring-[#5f1c24]/40 active:bg-[#fbf3e0]"
                    >
                      Add
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {shown.length > MAX_ROWS && <p className="mt-3 text-center text-[12.5px] text-[#7d8693]">Showing the first {MAX_ROWS}. Search to find more.</p>}
        <p className="mt-4 text-center text-[12px] text-[#7d8693]">Rates are before taxes.</p>
      </main>
      {count > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-xl px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <button
            type="button"
            onClick={() => {
              setErr("");
              setView("cart");
            }}
            className="flex w-full items-center justify-between rounded-2xl bg-[#5f1c24] px-4 py-3.5 text-[#ffd98a] shadow-lg active:bg-[#4d151c]"
          >
            <span className="text-[14px] font-semibold">
              {count} {count === 1 ? "item" : "items"} &middot; <span className="tabular-nums">Rs {rs(total)}</span>
            </span>
            <span className="rounded-full bg-[#ef9f27] px-4 py-1.5 text-[14px] font-bold text-[#2b1d0e]">View order &#8250;</span>
          </button>
        </div>
      )}
    </Shell>
  );
}
