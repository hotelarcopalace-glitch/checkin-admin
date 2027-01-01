"use client";

import { useState } from "react";
import { GST_PERCENT, QUOTE_MODULES, quoteTotals, rupees } from "@/lib/quote-catalog";

const FIELDS = [
  { key: "name", label: "Hotel / Restaurant name", required: true, max: 80, auto: "organization", wide: true },
  { key: "contactPerson", label: "Contact person", required: false, max: 60, auto: "name", wide: false },
  { key: "mobile", label: "Contact no.", required: true, max: 15, auto: "tel", wide: false, type: "tel" },
  { key: "address", label: "Address", required: true, max: 200, auto: "street-address", wide: true },
  { key: "city", label: "City", required: true, max: 50, auto: "address-level2", wide: false },
  { key: "email", label: "E-mail ID", required: true, max: 100, auto: "email", wide: false, type: "email" },
] as const;

const box = "rounded-2xl border border-[#E8D9BC] bg-white p-5 shadow-sm";
const gold =
  "inline-block w-full rounded-xl bg-[#E0952A] px-5 py-3 text-center font-bold text-[#431016] transition hover:bg-[#EF9F27] disabled:opacity-60";

export default function QuoteForm() {
  const [values, setValues] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<string | null>(null);

  const items = QUOTE_MODULES.filter((m) => picked.includes(m.key));
  const { total, gst, net } = quoteTotals(items);

  // Anything changed after a quotation was made: that PDF is no longer what is on screen.
  const set = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setPdf(null);
  };
  const toggle = (key: string) => {
    setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));
    setPdf(null);
  };

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!items.length) return setError("Please tick at least one module.");
    setBusy(true);
    setError(null);
    try {
      const website = new FormData(e.currentTarget).get("website");
      const res = await fetch("/api/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...values, modules: picked, website }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
      setPdf(data.pdf);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-5">
      <div className={`${box} grid gap-4 sm:grid-cols-2`}>
        {FIELDS.map((f) => (
          <label key={f.key} className={`block text-sm font-semibold ${f.wide ? "sm:col-span-2" : ""}`}>
            {f.label}
            {f.required && <span className="text-[#b3261e]"> *</span>}
            <input
              type={"type" in f ? f.type : "text"}
              required={f.required}
              maxLength={f.max}
              autoComplete={f.auto}
              value={values[f.key] ?? ""}
              onChange={(e) => set(f.key, e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#d9c9a8] bg-white px-3 py-2.5 text-base font-normal outline-none focus:border-[#E0952A] focus:ring-2 focus:ring-[#F1CB86]"
            />
          </label>
        ))}
        <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" />
      </div>

      <fieldset className={box}>
        <legend className="sr-only">Modules</legend>
        <h2 className="font-serif text-xl font-semibold text-[#5E1B22]">Tick the modules you need</h2>
        <div className="mt-3 space-y-2">
          {QUOTE_MODULES.map((m) => {
            const on = picked.includes(m.key);
            return (
              <label
                key={m.key}
                className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${
                  on ? "border-[#E0952A] bg-[#FDF3DF]" : "border-[#E8D9BC]"
                }`}
              >
                <input type="checkbox" checked={on} onChange={() => toggle(m.key)} className="mt-1 h-5 w-5 accent-[#5E1B22]" />
                <span className="flex-1">
                  <span className="flex flex-wrap justify-between gap-x-3">
                    <span className="font-bold text-[#431016]">{m.name}</span>
                    <span className="font-bold whitespace-nowrap text-[#431016]">{rupees(m.price)}</span>
                  </span>
                  <span className="mt-1 block text-sm text-[#6b5a4e]">{m.description}</span>
                </span>
              </label>
            );
          })}
        </div>

        <dl className="mt-4 space-y-1 border-t border-[#E8D9BC] pt-3">
          <div className="flex justify-between">
            <dt>Total</dt>
            <dd>{rupees(total)}</dd>
          </div>
          <div className="flex justify-between">
            <dt>GST {GST_PERCENT}%</dt>
            <dd>{rupees(gst)}</dd>
          </div>
          <div className="flex justify-between text-lg font-bold text-[#5E1B22]">
            <dt>Net Total</dt>
            <dd>{rupees(net)}</dd>
          </div>
        </dl>
      </fieldset>

      {error && (
        <p role="alert" className="rounded-xl border border-[#f1c4c4] bg-[#fdecea] p-3 text-[#b3261e]">
          {error}
        </p>
      )}

      {pdf ? (
        <div className={`${box} text-center`}>
          <p className="mb-3 font-semibold text-[#198754]">Your quotation is ready.</p>
          <a href={pdf} className={gold}>
            Download quotation (PDF)
          </a>
        </div>
      ) : (
        <button type="submit" disabled={busy} className={gold}>
          {busy ? "Please wait..." : "Create my quotation"}
        </button>
      )}
    </form>
  );
}
