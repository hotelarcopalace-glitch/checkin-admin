"use client";

import { useCallback, useRef, useState } from "react";
import AadhaarQrScanner from "@/components/AadhaarQrScanner";
import type { AadhaarGuest } from "@/lib/aadhaar-parse";
import { DOC_TYPES, LIMITS, finishGuest, hasForeignLetters, isoDate, toAscii, type Guest } from "@/lib/guest-fields";

/**
 * Guest self check-in form, the page behind the hotel's lobby QR (/g/<code>?h=<hotel name>).
 * The guest fills in everybody of their party on their own phone and the details are posted to
 * POST /api/gci/<code>, where the hotel's checkin.exe fetches them (lib/guest-relay.ts: memory
 * only, 3 hours at most).
 *
 * The details are personal (ID numbers, addresses): they live only in this component's state
 * until they are sent and are wiped from it right after. Nothing goes to localStorage,
 * sessionStorage, the console or the address bar; the inputs have no `name` and sit in no
 * <form>, so the browser can neither submit them into a URL nor remember them.
 */

const MAX_GUESTS = 12;

type TextKey = "name" | "nation" | "co" | "addr" | "city" | "dist" | "state" | "docno";

type FormGuest = {
  key: number;
  name: string;
  sex: string;
  dobText: string; // as typed: DD-MM-YYYY
  age: string;
  mobile: string;
  email: string;
  nation: string;
  co: string;
  addr: string;
  city: string;
  pin: string;
  dist: string;
  state: string;
  doctp: string;
  docno: string;
  scanned: boolean; // filled from the guest's Aadhaar QR
};

function newGuest(key: number): FormGuest {
  return {
    key, name: "", sex: "", dobText: "", age: "", mobile: "", email: "", nation: "INDIA", co: "",
    addr: "", city: "", pin: "", dist: "", state: "", doctp: "", docno: "", scanned: false,
  };
}

/** Digits as typed -> "DD-MM-YYYY" (the dashes put themselves in). */
function dobTyped(v: string): string {
  const d = v.replace(/\D/g, "").slice(0, 8);
  return d.length > 4 ? `${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}-${d.slice(2)}` : d;
}

/** "DD-MM-YYYY" -> "YYYY-MM-DD", or "" when it is not a real date of birth. */
function dobIso(text: string): string {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text);
  return m ? isoDate(Number(m[3]), Number(m[2]), Number(m[1])) : "";
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** What is wrong with one guest, by field (the same rules as cleanGuest() on the server). */
function checkGuest(g: FormGuest, main: boolean): Partial<Record<string, string>> {
  const e: Partial<Record<string, string>> = {};
  const name = toAscii(g.name).trim();
  if (name.length < 2 || !/[A-Za-z]/.test(name)) e.name = "Please type the full name";
  if (!g.sex) e.sex = "Please choose one";
  if (g.dobText && !dobIso(g.dobText)) e.dobText = "Type it as DD-MM-YYYY, for example 15-08-1990";
  if (g.age && Number(g.age) > 120) e.age = "Please check the age";
  const digits = g.mobile.replace(/\D/g, "");
  if (main && !digits) e.mobile = "The main guest's mobile number is needed";
  else if (digits && (digits.length < 7 || digits.length > 15 || (digits.length < 10 && !g.mobile.includes("+")))) {
    e.mobile = "Please check the mobile number (10 digits; start with + and the country code if it is not an Indian number)";
  }
  if (main && g.email && !EMAIL_RE.test(g.email)) e.email = "Please check the email address";
  if (g.pin && !/^\d{6}$/.test(g.pin)) e.pin = "PIN code has 6 digits";
  return e;
}

/** The record that is posted for one guest. */
function toGuest(g: FormGuest, main: boolean): Guest {
  const dob = dobIso(g.dobText);
  const plus = g.mobile.trim().startsWith("+") ? "+" : "";
  const docno = toAscii(g.docno).replace(/ {2,}/g, " ").trim();
  return finishGuest({
    name: g.name,
    sex: g.sex,
    dob,
    age: dob ? "" : g.age,
    mobile: (plus + g.mobile.replace(/\D/g, "")).slice(0, LIMITS.mobile),
    email: main ? g.email : "",
    nation: g.nation,
    addr: g.addr,
    city: g.city,
    dist: g.dist,
    state: g.state,
    pin: g.pin,
    doctp: docno ? g.doctp || "OTHER" : "",
    docno,
    co: g.co,
    room: "",
  });
}

const INPUT =
  "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 outline-none placeholder:text-slate-400 placeholder:normal-case focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200";
const INPUT_BAD = " border-red-500 ring-2 ring-red-100";

function Field({
  id,
  label,
  required,
  error,
  hint,
  children,
  className,
}: {
  id: string;
  label: string;
  required?: boolean;
  error?: string;
  hint?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
        {required && <span className="text-red-600"> *</span>}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs font-medium text-amber-700">Please type in English letters</p>}
      {error && (
        <p role="alert" className="mt-1 text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

export default function GuestSelfForm({ code, hotel }: { code: string; hotel: string }) {
  const keyRef = useRef(1); // next guest key (0 is the first card)
  const [guests, setGuests] = useState<FormGuest[]>(() => [newGuest(0)]);
  const [errors, setErrors] = useState<Record<string, string>>({}); // "<guest key>:<field>" -> message
  const [hint, setHint] = useState<string | null>(null); // "<guest key>:<field>" with the English-letters hint
  const [topError, setTopError] = useState<string | null>(null);
  const [badGuest, setBadGuest] = useState<number | null>(null); // key of the guest the server refused
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<number | null>(null); // how many guests were sent (nothing else is kept)
  const [scanFor, setScanFor] = useState<number | null>(null); // key of the guest whose Aadhaar is being scanned
  const rootRef = useRef<HTMLDivElement>(null);

  const patch = useCallback((key: number, p: Partial<FormGuest>) => {
    setGuests((list) => list.map((g) => (g.key === key ? { ...g, ...p } : g)));
  }, []);

  const clearError = useCallback((id: string) => {
    setErrors((e) => {
      if (!(id in e)) return e;
      const rest = { ...e };
      delete rest[id];
      return rest;
    });
  }, []);

  /** A text field: English letters only (anything else is dropped, with a hint under the field). */
  const onText = useCallback(
    (key: number, field: TextKey, value: string) => {
      const id = `${key}:${field}`;
      setHint((h) => (hasForeignLetters(value) ? id : h === id ? null : h));
      patch(key, { [field]: toAscii(value).replace(/^ +/, "").slice(0, LIMITS[field]) } as Partial<FormGuest>);
      clearError(id);
    },
    [patch, clearError]
  );

  const focusField = useCallback((key: number, field: string) => {
    // after the next paint: the field may only just have been drawn
    setTimeout(() => {
      const el = rootRef.current?.querySelector<HTMLElement>(`#g${key}-${field}`);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.focus({ preventScroll: true });
    }, 50);
  }, []);

  const addGuest = useCallback(() => {
    const g = newGuest(keyRef.current++);
    setGuests((list) => (list.length >= MAX_GUESTS ? list : [...list, g]));
    focusField(g.key, "name");
  }, [focusField]);

  const removeGuest = useCallback((g: FormGuest, n: number) => {
    const filled = g.name || g.mobile || g.addr || g.docno;
    if (filled && !window.confirm(`Remove guest ${n}?`)) return;
    setGuests((list) => (list.length > 1 ? list.filter((x) => x.key !== g.key) : list));
    setBadGuest((b) => (b === g.key ? null : b));
  }, []);

  /** The scanner read an Aadhaar card: fill that guest (what the card does not have stays as typed). */
  const onScanned = useCallback(
    (a: AadhaarGuest) => {
      const key = scanFor;
      setScanFor(null);
      if (key === null) return;
      setGuests((list) =>
        list.map((g) => {
          if (g.key !== key) return g;
          const dobText = a.dob ? `${a.dob.slice(8, 10)}-${a.dob.slice(5, 7)}-${a.dob.slice(0, 4)}` : "";
          return {
            ...g,
            name: a.name || g.name,
            sex: a.sex || g.sex,
            dobText: dobText || (a.age ? "" : g.dobText),
            age: dobText ? "" : a.age || g.age,
            nation: a.nation || g.nation,
            co: a.co || g.co,
            addr: a.addr || g.addr,
            city: a.city || g.city,
            dist: a.dist || g.dist,
            state: a.state || g.state,
            pin: a.pin || g.pin,
            doctp: a.doctp,
            docno: a.docno,
            scanned: true,
          };
        })
      );
      setErrors((e) => Object.fromEntries(Object.entries(e).filter(([id]) => !id.startsWith(`${key}:`))));
      setHint(null);
      setBadGuest((b) => (b === key ? null : b));
      const first = guests[0]?.key === key;
      focusField(key, first && !guests[0].mobile ? "mobile" : "name");
    },
    [scanFor, guests, focusField]
  );

  const closeScanner = useCallback(() => setScanFor(null), []);

  const submit = useCallback(async () => {
    if (sending) return;
    setTopError(null);
    setBadGuest(null);
    const found: Record<string, string> = {};
    let firstBad: { key: number; field: string } | null = null;
    for (let i = 0; i < guests.length; i++) {
      const g = guests[i];
      for (const [field, msg] of Object.entries(checkGuest(g, i === 0))) {
        if (!msg) continue;
        found[`${g.key}:${field}`] = msg;
        if (!firstBad) firstBad = { key: g.key, field };
      }
    }
    setErrors(found);
    if (firstBad) {
      setTopError("Please fill in what is marked in red.");
      focusField(firstBad.key, firstBad.field);
      return;
    }

    setSending(true);
    try {
      const body = JSON.stringify({ src: "self", group: "", guests: guests.map((g, i) => toGuest(g, i === 0)) });
      const res = await fetch(`/api/gci/${code}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        cache: "no-store",
      });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; guest?: number } | null;
      if (res.ok && j?.ok) {
        const n = guests.length;
        // sent: nothing of it stays on the page
        setGuests([newGuest(keyRef.current++)]);
        setErrors({});
        setHint(null);
        setSent(n);
        window.scrollTo(0, 0);
        return;
      }
      const msg = (typeof j?.error === "string" && j.error) || "The details could not be sent. Please try again, or give them at the reception.";
      setTopError(msg);
      const bad = typeof j?.guest === "number" ? guests[j.guest - 1] : undefined;
      if (bad) {
        setBadGuest(bad.key);
        focusField(bad.key, "name");
      }
    } catch {
      setTopError("The details could not be sent. Check the internet on your phone and press Send again.");
    } finally {
      setSending(false);
    }
  }, [sending, guests, code, focusField]);

  const head = (
    <header className="text-center">
      <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Guest Check-in</p>
      <h1 className="mt-1 break-words text-2xl font-semibold text-slate-900">{hotel || "Welcome"}</h1>
    </header>
  );

  if (sent !== null) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-4">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          {head}
          <div aria-hidden className="mx-auto mt-6 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-3xl text-emerald-700">
            &#10003;
          </div>
          <h2 className="mt-4 text-xl font-semibold text-emerald-800">Details sent</h2>
          <p className="mt-2 text-base text-slate-700">Please tell the reception your name / mobile number.</p>
          <p lang="hi" className="mt-2 text-sm text-slate-600">
            जानकारी भेज दी गई है। कृपया रिसेप्शन पर अपना नाम / मोबाइल नंबर बताएँ।
          </p>
          <p className="mt-4 text-xs text-slate-500">
            {sent} {sent === 1 ? "guest" : "guests"} sent. Nothing is kept on this phone.
          </p>
          <button
            type="button"
            onClick={() => setSent(null)}
            className="mt-6 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
          >
            Send details of more guests
          </button>
        </section>
      </main>
    );
  }

  return (
    <main ref={rootRef} className="mx-auto max-w-xl p-4 pb-16">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        {head}
        <p className="mt-3 text-center text-sm text-slate-600">
          Your details go only to the hotel reception, for the guest register and the police record.
        </p>
        <p lang="hi" className="mt-2 text-center text-sm text-slate-600">
          अपनी और साथ आए सभी लोगों की जानकारी अंग्रेज़ी अक्षरों में भरें। आधार कार्ड का QR स्कैन करने पर जानकारी अपने आप भर जाती है।
        </p>
      </div>

      {guests.map((g, i) => {
        const main = i === 0;
        const id = (f: string) => `g${g.key}-${f}`;
        const err = (f: string) => errors[`${g.key}:${f}`];
        const cls = (f: string, extra = "") => INPUT + extra + (err(f) ? INPUT_BAD : "");
        const textProps = (f: TextKey) => ({
          id: id(f),
          value: g[f],
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onText(g.key, f, e.target.value),
          className: cls(f, " uppercase"),
          autoComplete: "off",
          autoCapitalize: "characters",
          autoCorrect: "off",
          spellCheck: false,
        });
        return (
          <section
            key={g.key}
            aria-label={`Guest ${i + 1}`}
            className={`mt-4 rounded-2xl border bg-white p-5 shadow-sm ${badGuest === g.key ? "border-red-500 ring-2 ring-red-100" : "border-slate-200"}`}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900">
                Guest {i + 1}
                {main && <span className="ml-2 text-xs font-medium text-slate-500">main guest</span>}
              </h2>
              {guests.length > 1 && !main && (
                <button type="button" onClick={() => removeGuest(g, i + 1)} className="rounded-lg px-2 py-1 text-sm font-medium text-red-600">
                  Remove
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setScanFor(g.key)}
              className="mt-3 block w-full rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-center text-sm font-semibold text-indigo-700 active:bg-indigo-100"
            >
              Scan Aadhaar QR to fill this guest
            </button>
            {g.scanned && (
              <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                Filled from the Aadhaar card. Please check it{main ? " and add your mobile number" : ""}.
              </p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-4">
              <Field id={id("name")} label="Full name" required error={err("name")} hint={hint === `${g.key}:name`} className="col-span-2">
                <input type="text" {...textProps("name")} placeholder="As on the ID card" />
              </Field>

              <div className="col-span-2">
                <span className="block text-sm font-medium text-slate-700">
                  Gender<span className="text-red-600"> *</span>
                </span>
                <div role="group" aria-label="Gender" className="mt-1 grid grid-cols-3 gap-2">
                  {[
                    ["M", "Male"],
                    ["F", "Female"],
                    ["O", "Other"],
                  ].map(([v, label], bi) => (
                    <button
                      key={v}
                      id={bi === 0 ? id("sex") : undefined}
                      type="button"
                      aria-pressed={g.sex === v}
                      onClick={() => {
                        patch(g.key, { sex: v });
                        clearError(`${g.key}:sex`);
                      }}
                      className={`rounded-lg border px-3 py-2.5 text-base font-medium ${
                        g.sex === v ? "border-indigo-600 bg-indigo-600 text-white" : err("sex") ? "border-red-500 bg-white text-slate-700" : "border-slate-300 bg-white text-slate-700"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {err("sex") && (
                  <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                    {err("sex")}
                  </p>
                )}
              </div>

              <Field id={id("dobText")} label="Date of birth" error={err("dobText")}>
                <input
                  id={id("dobText")}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="DD-MM-YYYY"
                  value={g.dobText}
                  onChange={(e) => {
                    const dobText = dobTyped(e.target.value);
                    patch(g.key, dobText ? { dobText, age: "" } : { dobText });
                    clearError(`${g.key}:dobText`);
                  }}
                  className={cls("dobText")}
                />
              </Field>
              <Field id={id("age")} label="or Age (years)" error={err("age")}>
                <input
                  id={id("age")}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={g.dobText ? "" : "If date not known"}
                  disabled={!!g.dobText}
                  value={g.dobText ? "" : g.age}
                  onChange={(e) => {
                    patch(g.key, { age: e.target.value.replace(/\D/g, "").slice(0, 3) });
                    clearError(`${g.key}:age`);
                  }}
                  className={cls("age", " disabled:bg-slate-100")}
                />
              </Field>

              <Field id={id("mobile")} label="Mobile number" required={main} error={err("mobile")} className="col-span-2">
                <input
                  id={id("mobile")}
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  placeholder={main ? "10-digit mobile number" : "Optional"}
                  value={g.mobile}
                  onChange={(e) => {
                    patch(g.key, { mobile: e.target.value.replace(/[^0-9+ -]/g, "").slice(0, 16) });
                    clearError(`${g.key}:mobile`);
                  }}
                  className={cls("mobile")}
                />
              </Field>

              {main && (
                <Field id={id("email")} label="Email" error={err("email")} className="col-span-2">
                  <input
                    id={id("email")}
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="Optional"
                    value={g.email}
                    onChange={(e) => {
                      patch(g.key, { email: toAscii(e.target.value).replace(/\s/g, "").slice(0, LIMITS.email) });
                      clearError(`${g.key}:email`);
                    }}
                    className={cls("email")}
                  />
                </Field>
              )}

              <Field id={id("nation")} label="Nationality" hint={hint === `${g.key}:nation`} className="col-span-2">
                <input type="text" {...textProps("nation")} />
              </Field>

              <Field id={id("co")} label="Father's / husband's name" hint={hint === `${g.key}:co`} className="col-span-2">
                <input type="text" {...textProps("co")} />
              </Field>

              <Field id={id("addr")} label="Address" hint={hint === `${g.key}:addr`} className="col-span-2">
                <textarea rows={2} {...textProps("addr")} placeholder="House no., street, area" />
              </Field>

              <Field id={id("city")} label="City / town / village" hint={hint === `${g.key}:city`}>
                <input type="text" {...textProps("city")} />
              </Field>
              <Field id={id("pin")} label="PIN code" error={err("pin")}>
                <input
                  id={id("pin")}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="6 digits"
                  value={g.pin}
                  onChange={(e) => {
                    patch(g.key, { pin: e.target.value.replace(/\D/g, "").slice(0, 6) });
                    clearError(`${g.key}:pin`);
                  }}
                  className={cls("pin")}
                />
              </Field>

              <Field id={id("dist")} label="District" hint={hint === `${g.key}:dist`}>
                <input type="text" {...textProps("dist")} />
              </Field>
              <Field id={id("state")} label="State" hint={hint === `${g.key}:state`}>
                <input type="text" {...textProps("state")} />
              </Field>

              <Field id={id("doctp")} label="ID type">
                <select id={id("doctp")} value={g.doctp} onChange={(e) => patch(g.key, { doctp: e.target.value })} className={INPUT} autoComplete="off">
                  <option value="">Choose</option>
                  {DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id={id("docno")} label="ID number" hint={hint === `${g.key}:docno`}>
                <input type="text" {...textProps("docno")} />
              </Field>
            </div>
          </section>
        );
      })}

      {guests.length < MAX_GUESTS ? (
        <button
          type="button"
          onClick={addGuest}
          className="mt-4 block w-full rounded-xl border border-dashed border-slate-400 bg-white px-4 py-3 text-center text-base font-semibold text-slate-700 active:bg-slate-50"
        >
          + Add another guest
        </button>
      ) : (
        <p className="mt-4 text-center text-sm text-slate-600">
          {MAX_GUESTS} guests at a time. Send these first, then fill in the others.
        </p>
      )}

      {topError && (
        <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {topError}
        </p>
      )}

      <button
        type="button"
        onClick={() => void submit()}
        disabled={sending}
        className="mt-4 block w-full rounded-xl bg-indigo-600 px-4 py-3.5 text-center text-base font-semibold text-white active:bg-indigo-700 disabled:opacity-60"
      >
        {sending ? "Sending ..." : guests.length === 1 ? "Send to reception" : `Send ${guests.length} guests to reception`}
      </button>
      <p className="mt-3 text-center text-xs leading-relaxed text-slate-500">
        Fields marked * are needed. The details are sent to the hotel and are not kept on this phone.
      </p>

      {scanFor !== null && (
        <AadhaarQrScanner
          title={`Guest ${guests.findIndex((g) => g.key === scanFor) + 1}: the QR code printed on the Aadhaar card`}
          onResult={onScanned}
          onClose={closeScanner}
        />
      )}
    </main>
  );
}
