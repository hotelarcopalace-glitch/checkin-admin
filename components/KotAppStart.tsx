"use client";

import { useCallback, useEffect, useState } from "react";
import KotQrScanner from "@/components/KotQrScanner";

/**
 * Staff KOT as an app on the phone (Android and iPhone): the installable side of Mobile KOT.
 *
 * - /kot is the app's start page (public/kot/manifest.webmanifest: start_url and scope "/kot").
 *   A phone that already holds a hotel's staff key goes straight to /kot/<code>; a new phone (or the
 *   icon on an iPhone's home screen, which keeps its own storage) gets this start screen: scan the
 *   staff QR that CHECKIN shows on the hotel computer, or paste the link.
 * - The staff QR is the same link as before, https://checkin.co.in/kot/<CODE>#s=<staff key>. It is
 *   read here in the browser and handed to the order page in the "#" part, which the server never sees.
 *
 * What the phone keeps (localStorage): "ckkot:<code>" the staff key (components/KotStaffApp.tsx)
 * and "ckkot:last" the hotel this phone last worked for.
 */

const CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;
const SKEY_RE = /^[A-HJ-NP-Z2-9]{16}$/;
const LINK_RE = /^(?:https?:\/\/([^/?#]+))?\/?kot\/([A-Za-z0-9]{12})\/?(?:\?[^#]*)?#(?:[^#]*&)?s=([A-Za-z0-9]{16})(?:&[^#]*)?$/i;
const HOSTS = ["checkin.co.in", "www.checkin.co.in"];
export const KOT_LAST = "ckkot:last";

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
    /* private mode: the key then lives for this visit only */
  }
}

/** The hotel code and staff key of a staff link (the text of the staff QR), or null when it is something else. */
export function parseStaffLink(raw: string): { code: string; key: string } | null {
  const m = LINK_RE.exec(raw.trim());
  if (!m) return null;
  const host = (m[1] ?? "").toLowerCase();
  if (host && !HOSTS.includes(host) && host !== window.location.host.toLowerCase()) return null;
  const code = m[2].toUpperCase();
  const key = m[3].toUpperCase();
  return CODE_RE.test(code) && SKEY_RE.test(key) ? { code, key } : null;
}

type InstallEvent = Event & { prompt: () => Promise<void> };

/** "Install" on Android (the browser offers it); on an iPhone, how to put the app on the home screen. Nothing inside the installed app. */
export function KotInstallHint() {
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
        type="button"
        onClick={() => {
          void evt.prompt();
          setEvt(null);
        }}
        className="mt-5 block w-full rounded-xl bg-[#5f1c24] px-4 py-3 text-center text-[15px] font-semibold text-white active:opacity-90"
      >
        Install Staff KOT as an app on this phone
      </button>
    );
  }
  if (ios) {
    return (
      <p className="mt-5 rounded-xl bg-white px-4 py-3 text-left text-[13px] leading-snug text-[#5f5544] ring-1 ring-black/5">
        To keep Staff KOT as an app on this iPhone: open this page in Safari, tap <b>Share</b> and then <b>Add to Home Screen</b>. The app on the home
        screen asks for the staff QR once.
      </p>
    );
  }
  return null;
}

/**
 * The start screen: scan the staff QR or paste the link. `code` = the hotel whose order page is
 * showing this because the phone has no (or no longer a valid) key for it.
 */
export default function KotAppStart({ code = "" }: { code?: string }) {
  const [scan, setScan] = useState(false);
  const [paste, setPaste] = useState(false);
  const [link, setLink] = useState("");
  const [err, setErr] = useState("");

  /** Takes a staff link: "" when it was one (the order page opens), else why not. */
  const take = useCallback((text: string): string => {
    const got = parseStaffLink(text);
    if (!got) return "This is not the staff QR of CHECKIN Mobile KOT";
    lsSet(KOT_LAST, got.code);
    // the key goes to the order page in the "#" part, as from the phone's own QR reader
    window.location.replace(`/kot/${got.code}#s=${got.key}`);
    return "";
  }, []);

  return (
    <main className="flex min-h-dvh flex-col justify-center bg-[#e4e7ed] p-5 text-[#241d12]">
      <section className="mx-auto w-full max-w-md rounded-2xl bg-white p-6 text-center shadow-sm ring-1 ring-black/5">
        <div className="-mx-6 -mt-6 mb-5 rounded-t-2xl bg-[#ef9f27] px-6 py-5 text-[#2b1d0e]">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#5f1c24]">CHECKIN</p>
          <h1 className="mt-1 text-2xl font-semibold">Staff KOT</h1>
        </div>
        <p className="text-[15px] leading-relaxed text-[#5f5544]">
          {code
            ? "This phone has no valid key for this hotel. Scan the staff QR shown on the hotel computer."
            : "Room and table orders from your phone to the kitchen. To start, scan the staff QR shown on the hotel computer."}
        </p>
        <p className="mt-1 text-[13px] text-[#7a6f5c]">CHECKIN &gt; Alt+I &gt; Mobile KOT &gt; QR</p>

        <button
          type="button"
          onClick={() => {
            setErr("");
            setScan(true);
          }}
          className="mt-5 block w-full rounded-xl bg-[#ef9f27] px-4 py-3.5 text-center text-[17px] font-semibold text-[#2b1d0e] shadow-sm active:bg-[#d98c1a]"
        >
          Scan the staff QR
        </button>

        {paste ? (
          <form
            className="mt-4 text-left"
            onSubmit={(e) => {
              e.preventDefault();
              setErr(take(link));
            }}
          >
            <input
              type="text"
              value={link}
              onChange={(e) => {
                setLink(e.target.value);
                setErr("");
              }}
              placeholder="Paste the link here"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="block h-12 w-full rounded-xl border border-[#d9cdb8] bg-white px-4 text-[15px] outline-none placeholder:text-[#a2977f] focus:border-[#e39a1b] focus:ring-2 focus:ring-[#f3d49a]"
            />
            <button type="submit" disabled={!link.trim()} className="mt-2 block w-full rounded-xl border border-[#d9cdb8] bg-white px-4 py-3 text-center text-base font-semibold active:bg-[#fbf3e0] disabled:opacity-50">
              Open
            </button>
          </form>
        ) : (
          <button type="button" onClick={() => setPaste(true)} className="mt-3 text-[14px] font-medium text-[#8a5a0c] underline underline-offset-2">
            or paste the link (F6 = Copy link on the hotel computer)
          </button>
        )}
        {err && <p className="mt-3 rounded-xl bg-[#fbe9e7] px-3 py-2 text-[14px] text-[#8c2f1f]">{err}</p>}

        <KotInstallHint />
      </section>
      <p className="mx-auto mt-4 max-w-md text-center text-[12px] leading-snug text-[#7a6f5c]">Only for the hotel&apos;s own staff. The phone remembers the hotel after the first scan.</p>

      {scan && <KotQrScanner onText={take} onClose={() => setScan(false)} />}
    </main>
  );
}

/** /kot : the app's start page. A phone that remembers a hotel goes to it; "?scan" asks for another hotel's QR. */
export function KotAppHome() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const last = lsGet(KOT_LAST) ?? "";
    const again = new URLSearchParams(window.location.search).has("scan");
    if (!again && CODE_RE.test(last) && SKEY_RE.test(lsGet(`ckkot:${last}`) ?? "")) {
      window.location.replace(`/kot/${last}`);
      return;
    }
    setReady(true);
  }, []);
  if (!ready) return <main className="min-h-dvh bg-[#e4e7ed]" />;
  return <KotAppStart />;
}
