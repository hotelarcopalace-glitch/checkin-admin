"use client";

import { useCallback, useEffect, useState } from "react";
import { quoteNumber, rupees, type QuoteModule } from "@/lib/quote-catalog";

type Quotation = {
  id: string;
  token: string;
  name: string;
  contact_person: string;
  address: string;
  city: string;
  mobile: string;
  email: string;
  items: QuoteModule[];
  net: number;
  status: string;
  follow_up_on: string | null;
  downloads: number;
  last_download_at: string | null;
  created_at: string;
  notes: { note: string; by: string; at: string }[];
};

const STATUS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  demo: "Demo given",
  won: "Won",
  lost: "Lost",
};

const when = (s: string) =>
  new Date(s).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const isDue = (q: Quotation) => !!q.follow_up_on && q.follow_up_on <= today() && q.status !== "won" && q.status !== "lost";

const field = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm";
const button = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50";

export default function QuotationsManager() {
  const [list, setList] = useState<Quotation[] | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/quotations", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load.");
      setList(data.quotations);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(id: string, change: Record<string, string>) {
    const res = await fetch("/api/admin/quotations", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, ...change }),
    });
    if (!res.ok) {
      setError(((await res.json().catch(() => ({}))) as { error?: string }).error || "Could not save.");
      return false;
    }
    await load();
    return true;
  }

  if (!list) return <p className="text-sm text-slate-500">{error ?? "Loading..."}</p>;

  const needle = search.trim().toLowerCase();
  const shown = list.filter(
    (q) =>
      (filter === "all" || (filter === "due" ? isDue(q) : q.status === filter)) &&
      (!needle ||
        [q.name, q.contact_person, q.city, q.mobile, q.email, quoteNumber(q.id)].some((v) => v.toLowerCase().includes(needle)))
  );
  const due = list.filter(isDue).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${field} min-w-56 flex-1`}
          placeholder="Search name, city, mobile, email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className={field} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All ({list.length})</option>
          <option value="due">Follow-up due ({due})</option>
          {Object.entries(STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className={button} onClick={() => void load()}>
          Refresh
        </button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {!shown.length && <p className="text-sm text-slate-500">No quotations here yet.</p>}
      {shown.map((q) => (
        <Card key={q.id} q={q} save={save} />
      ))}
    </div>
  );
}

function Card({ q, save }: { q: Quotation; save: (id: string, change: Record<string, string>) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const firstName = q.contact_person || q.name;

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true);
    if (await save(q.id, { note })) setNote("");
    setBusy(false);
  }

  return (
    <div className={`rounded-2xl border bg-white p-4 shadow-sm ${isDue(q) ? "border-amber-400" : "border-slate-200"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-slate-800">
            {q.name} <span className="font-normal text-slate-400">· {q.city}</span>
          </p>
          <p className="text-sm text-slate-500">
            {q.contact_person && <>{q.contact_person} · </>}
            {q.address}
          </p>
        </div>
        <div className="text-right">
          <p className="font-semibold text-slate-800">{rupees(q.net)}</p>
          <p className="text-xs text-slate-400">
            {quoteNumber(q.id)} · {when(q.created_at)}
          </p>
        </div>
      </div>

      <p className="mt-2 text-sm text-slate-700">{q.items.map((m) => m.name).join(", ")}</p>
      <p className="mt-1 text-xs text-slate-500">
        {q.downloads
          ? `Downloaded ${q.downloads} time${q.downloads > 1 ? "s" : ""}, last on ${when(q.last_download_at!)}`
          : "Not downloaded yet"}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <a className={button} href={`tel:+91${q.mobile}`}>
          Call {q.mobile}
        </a>
        <a
          className={button}
          target="_blank"
          rel="noopener"
          href={`https://wa.me/91${q.mobile}?text=${encodeURIComponent(
            `Hello ${firstName}, this is CHECKIN (Informatic Tools) about your quotation ${quoteNumber(q.id)}.`
          )}`}
        >
          WhatsApp
        </a>
        <a className={button} href={`mailto:${q.email}?subject=${encodeURIComponent(`CHECKIN quotation ${quoteNumber(q.id)}`)}`}>
          {q.email}
        </a>
        <a className={button} href={`/api/quote/${q.token}`}>
          PDF
        </a>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 text-sm">
        <label>
          Status{" "}
          <select className={field} value={q.status} onChange={(e) => void save(q.id, { status: e.target.value })}>
            {Object.entries(STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Follow up on{" "}
          <input
            type="date"
            className={field}
            value={q.follow_up_on ?? ""}
            onChange={(e) => void save(q.id, { followUpOn: e.target.value })}
          />
        </label>
        {isDue(q) && <span className="font-semibold text-amber-600">Follow-up due</span>}
      </div>

      <form onSubmit={addNote} className="mt-3 flex gap-2">
        <input
          className={`${field} flex-1`}
          placeholder="Follow-up note (kya baat hui)"
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button className={button} disabled={busy}>
          Add note
        </button>
      </form>
      {q.notes.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm text-slate-600">
          {q.notes.map((n, i) => (
            <li key={i}>
              <span className="text-xs text-slate-400">
                {when(n.at)} · {n.by}:
              </span>{" "}
              {n.note}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
