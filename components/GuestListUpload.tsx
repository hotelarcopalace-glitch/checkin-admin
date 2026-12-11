"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { GROUP_MAX, toAscii } from "@/lib/guest-fields";
import { LIST_FIELDS, buildGuests, guessMapping, parseDelimited, sampleCsv, type FieldKey, type ListRow } from "@/lib/rooming-list";
import { XLSX_OLD_XLS, readXlsx } from "@/lib/xlsx-lite";

/**
 * Group rooming list upload (/g/<code>/list), for hotel staff and tour operators: a whole
 * group's guests from an .xlsx or .csv file, or from rows copied in Excel and pasted here.
 *
 * The file is read in this browser (lib/xlsx-lite.ts, lib/rooming-list.ts) and never uploaded
 * as a file: after the user has checked the columns and the cleaned rows, the guests are
 * posted to POST /api/gci/<code> in chunks of 50 (src "list"), one after the other, where the
 * hotel's checkin.exe fetches them (lib/guest-relay.ts: memory only, 3 hours at most).
 *
 * The list is personal data: it is kept only in this component's state, wiped once it has been
 * sent, and never written to localStorage, sessionStorage, the console or the address bar.
 */

const CHUNK = 50;
const MAX_FILE = 20 * 1024 * 1024;
const SHOW_ROWS = 300;

type Table = { rows: string[][]; source: string };

/** A .csv file's bytes as text: UTF-8 (Excel's "CSV UTF-8"), UTF-16 ("Unicode text") or the old Windows code page. */
function decodeText(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(b);
    } catch {
      return new TextDecoder().decode(b);
    }
  }
}

function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export default function GuestListUpload({ code, hotel }: { code: string; hotel: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [table, setTable] = useState<Table | null>(null);
  const [hasHead, setHasHead] = useState(true); // the first row is headings
  const [mapping, setMapping] = useState<(FieldKey | "")[]>([]);
  const [group, setGroup] = useState("");
  const [paste, setPaste] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [onlyBad, setOnlyBad] = useState(false);
  const [sentRows, setSentRows] = useState<Set<number>>(() => new Set()); // sheet row numbers already sent
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [finished, setFinished] = useState<number | null>(null); // guests sent (the list itself is gone by then)

  const load = useCallback((rows: string[][], source: string) => {
    // empty rows above the list are dropped; those inside it stay, so "Row" matches the sheet
    const first = rows.findIndex((r) => r.some((c) => c.trim() !== ""));
    if (first < 0) {
      setLoadError("No rows were found. The list must have a heading row and one row for each guest.");
      return;
    }
    const used = rows.slice(first);
    const guess = guessMapping(used[0]);
    const known = guess.some((f) => f !== "");
    setTable({ rows: used, source });
    setHasHead(known);
    setMapping(known ? guess : used[0].map(() => ""));
    setSentRows(new Set());
    setSendError(null);
    setFinished(null);
    setOnlyBad(false);
    setLoadError(
      known
        ? null
        : "The first row has no headings this page knows (Name, Gender, Mobile ...). Choose what each column is, in the boxes above the columns."
    );
  }, []);

  const onFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      setLoadError(null);
      setReading(true);
      try {
        if (file.size > MAX_FILE) throw new Error("This file is too big. Keep only the guest list in it and try again.");
        const b = new Uint8Array(await file.arrayBuffer());
        const name = file.name.toLowerCase();
        let rows: string[][];
        if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b) {
          rows = await readXlsx(b); // a zip: .xlsx
        } else if ((b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) || name.endsWith(".xls")) {
          throw new Error(XLSX_OLD_XLS);
        } else {
          const utf16 = b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff));
          if (!utf16 && b.subarray(0, 2000).includes(0)) {
            throw new Error("This file is not a list this page can read. Save the file as .xlsx or .csv and try again.");
          }
          rows = parseDelimited(decodeText(b));
        }
        load(rows, "the file");
      } catch (err) {
        setTable(null);
        setLoadError(err instanceof Error && err.message ? err.message : "The file could not be read. Save it as .xlsx or .csv and try again.");
      } finally {
        setReading(false);
      }
    },
    [load]
  );

  const onPaste = useCallback(() => {
    setLoadError(null);
    if (!paste.trim()) {
      setLoadError("Copy the rows in Excel (with the heading row), click in the box and paste them first.");
      return;
    }
    load(parseDelimited(paste), "the pasted rows");
    setPaste("");
  }, [paste, load]);

  const downloadSample = useCallback(() => {
    const url = URL.createObjectURL(new Blob([sampleCsv()], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "rooming-list-sample.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, []);

  const headings = useMemo(
    () => (table ? (hasHead ? table.rows[0] : table.rows[0].map((_, i) => `Column ${colName(i)}`)) : []),
    [table, hasHead]
  );
  const built: ListRow[] = useMemo(
    () => (table ? buildGuests(hasHead ? table.rows.slice(1) : table.rows, mapping, hasHead ? table.rows[0] : [], hasHead ? 2 : 1) : []),
    [table, hasHead, mapping]
  );
  const ready = useMemo(() => built.filter((r) => r.errors.length === 0), [built]);
  const pending = useMemo(() => ready.filter((r) => !sentRows.has(r.rowNo)), [ready, sentRows]);
  const skipped = built.length - ready.length;
  const warned = ready.filter((r) => r.warnings.length > 0).length;
  const alreadySent = ready.length - pending.length;
  const shown = useMemo(() => {
    const list = onlyBad ? built.filter((r) => r.errors.length > 0 || r.warnings.length > 0) : built;
    return list.slice(0, SHOW_ROWS);
  }, [built, onlyBad]);
  const doubled = useMemo(() => {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const f of mapping) {
      if (!f || f === "name" || f === "addr") continue;
      if (seen.has(f)) twice.add(LIST_FIELDS.find((x) => x.key === f)?.label ?? f);
      seen.add(f);
    }
    return [...twice];
  }, [mapping]);

  const reset = useCallback(() => {
    setTable(null);
    setMapping([]);
    setSentRows(new Set());
    setSendError(null);
    setLoadError(null);
    setProgress(null);
  }, []);

  const send = useCallback(async () => {
    if (progress || pending.length === 0) return;
    setSendError(null);
    const total = ready.length;
    let done = total - pending.length;
    const sentNow = new Set(sentRows);
    const groupName = toAscii(group).replace(/ {2,}/g, " ").trim().slice(0, GROUP_MAX);
    try {
      for (let i = 0; i < pending.length; i += CHUNK) {
        const chunk = pending.slice(i, i + CHUNK);
        setProgress({ done, total });
        let res: Response;
        try {
          res = await fetch(`/api/gci/${code}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ src: "list", group: groupName, guests: chunk.map((r) => r.guest) }),
            cache: "no-store",
          });
        } catch {
          setSendError(`Could not reach the website (${done} of ${total} guests sent so far). Check the internet and press Send again: only the remaining guests are sent.`);
          return;
        }
        const j = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; guest?: number } | null;
        if (!res.ok || !j?.ok) {
          let msg = (typeof j?.error === "string" && j.error) || `The website answered ${res.status}.`;
          const bad = typeof j?.guest === "number" ? chunk[j.guest - 1] : undefined;
          if (bad) msg = `Row ${bad.rowNo} (${bad.guest.name}): ${msg.replace(/^Guest \d+:\s*/, "")}`;
          setSendError(`${msg} Stopped: ${done} of ${total} guests were sent before this. Correct it and press Send again: only the remaining guests are sent.`);
          return;
        }
        for (const r of chunk) sentNow.add(r.rowNo);
        done += chunk.length;
        setSentRows(new Set(sentNow));
      }
      // all sent: nothing of the list stays on the page
      setFinished(done);
      setTable(null);
      setMapping([]);
      setSentRows(new Set());
      setGroup("");
    } finally {
      setProgress(null);
    }
  }, [progress, pending, ready, sentRows, group, code]);

  const card = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
  const btn = "rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white active:bg-indigo-700 disabled:opacity-60";
  const btn2 = "rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 disabled:opacity-60";

  return (
    <main className="mx-auto max-w-6xl p-4 pb-16">
      <header className={card}>
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Group rooming list</p>
        <h1 className="mt-1 break-words text-2xl font-semibold text-slate-900">{hotel || "Guest Check-in"}</h1>
        <p className="mt-2 text-sm text-slate-600">
          For a group or tour: send the details of all its guests to the hotel reception in one go, from an Excel
          file. The first row must be the headings (Name, Gender, Date of Birth or Age, Mobile, Address, City, State,
          ID Type, ID No, Room No ...), then one row for each guest. The file is read on this computer; only the
          guest details you see below are sent, to the hotel, for its guest register and the police record.
        </p>
        <button type="button" onClick={downloadSample} className="mt-2 text-sm font-semibold text-indigo-700 underline underline-offset-2">
          Download sample file
        </button>
      </header>

      {finished !== null && !table && (
        <section role="status" className={`${card} mt-4 border-emerald-300 bg-emerald-50`}>
          <h2 className="text-lg font-semibold text-emerald-800">
            {finished} {finished === 1 ? "guest" : "guests"} sent.
          </h2>
          <p className="mt-1 text-sm text-emerald-900">
            At the hotel: open the guest list in CHECKIN to receive them (within 3 hours).
          </p>
        </section>
      )}

      {!table && (
        <section className={`${card} mt-4`}>
          <h2 className="text-base font-semibold text-slate-900">1. Give the list</h2>
          <div className="mt-3 grid gap-5 md:grid-cols-2">
            <div>
              <p className="text-sm font-medium text-slate-700">Choose an Excel (.xlsx) or .csv file</p>
              <button type="button" onClick={() => fileRef.current?.click()} disabled={reading} className={`${btn} mt-2`}>
                {reading ? "Reading the file ..." : "Choose file"}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.csv,.txt,.tsv,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain"
                onChange={(e) => void onFile(e)}
                className="hidden"
              />
              <p className="mt-2 text-xs text-slate-500">
                The first sheet of the file is read. An old .xls file must be saved as .xlsx or .csv first (File &gt; Save As).
              </p>
            </div>
            <div>
              <label htmlFor="gl-paste" className="text-sm font-medium text-slate-700">
                Or paste rows copied from Excel
              </label>
              <textarea
                id="gl-paste"
                rows={5}
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Select the rows in Excel with the heading row, copy (Ctrl+C), click here and paste (Ctrl+V)"
                className="mt-2 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
              />
              <button type="button" onClick={onPaste} className={`${btn2} mt-2`}>
                Read the pasted rows
              </button>
            </div>
          </div>
        </section>
      )}

      {loadError && (
        <p role="alert" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          {loadError}
        </p>
      )}

      {table && (
        <>
          <section className={`${card} mt-4`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900">2. Check the columns</h2>
              <button type="button" onClick={reset} disabled={!!progress} className={btn2}>
                Choose another list
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              {built.length} {built.length === 1 ? "row" : "rows"} read from {table.source}. The box above each column says what it
              is taken as; change it if it is wrong, or set it to &quot;ignore&quot;.
            </p>
            <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={hasHead} onChange={(e) => setHasHead(e.target.checked)} disabled={!!progress} />
              The first row is headings
            </label>
            <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-slate-100">
                    {headings.map((_, i) => (
                      <th key={i} className="border-b border-slate-200 p-1.5 font-normal">
                        <select
                          aria-label={`Column ${colName(i)} is`}
                          value={mapping[i] ?? ""}
                          disabled={!!progress}
                          onChange={(e) => {
                            const v = e.target.value as FieldKey | "";
                            setMapping((m) => headings.map((_h, k) => (k === i ? v : m[k] ?? "")));
                          }}
                          className={`w-full min-w-28 rounded-md border px-1.5 py-1 text-xs ${mapping[i] ? "border-indigo-400 bg-indigo-50 font-semibold text-indigo-900" : "border-slate-300 bg-white text-slate-500"}`}
                        >
                          <option value="">ignore</option>
                          {LIST_FIELDS.map((f) => (
                            <option key={f.key} value={f.key}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </th>
                    ))}
                  </tr>
                  <tr>
                    {headings.map((h, i) => (
                      <th key={i} className="whitespace-nowrap border-b border-slate-200 px-2 py-1.5 font-semibold text-slate-800">
                        {h || <span className="font-normal text-slate-400">(no heading)</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(hasHead ? table.rows.slice(1, 4) : table.rows.slice(0, 3)).map((r, ri) => (
                    <tr key={ri} className="text-slate-600">
                      {headings.map((_, i) => (
                        <td key={i} className="max-w-56 truncate whitespace-nowrap border-b border-slate-100 px-2 py-1">
                          {r[i] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {doubled.length > 0 && (
              <p className="mt-2 text-xs font-medium text-amber-700">
                More than one column is set to {doubled.join(", ")}: for each guest the first of them that is filled in is used.
              </p>
            )}
          </section>

          <section className={`${card} mt-4`}>
            <h2 className="text-base font-semibold text-slate-900">3. Check the guests</h2>
            <p className="mt-1 text-sm text-slate-600">
              <strong className="text-emerald-700">{ready.length} guests ready to send.</strong>{" "}
              {skipped > 0 && <strong className="text-red-700">{skipped} rows cannot be sent and will be skipped (red). </strong>}
              {warned > 0 && <span className="text-amber-700">{warned} rows have a value that was left out or cut (yellow). </span>}
              This is how the hotel will receive them.
            </p>
            {(skipped > 0 || warned > 0) && (
              <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={onlyBad} onChange={(e) => setOnlyBad(e.target.checked)} />
                Show only the rows with a problem
              </label>
            )}
            <div className="mt-3 max-h-[28rem] overflow-auto rounded-lg border border-slate-200">
              <table className="min-w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-slate-100">
                  <tr>
                    <th className="border-b border-slate-200 px-2 py-1.5">Row</th>
                    <th className="border-b border-slate-200 px-2 py-1.5">Check</th>
                    {LIST_FIELDS.map((f) => (
                      <th key={f.key} className="whitespace-nowrap border-b border-slate-200 px-2 py-1.5">
                        {f.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const bad = r.errors.length > 0;
                    const isSent = sentRows.has(r.rowNo);
                    return (
                      <tr key={r.rowNo} className={bad ? "bg-red-50" : isSent ? "bg-emerald-50" : ""}>
                        <td className="border-b border-slate-100 px-2 py-1 tabular-nums text-slate-500">{r.rowNo}</td>
                        <td className={`min-w-44 border-b border-slate-100 px-2 py-1 ${bad ? "font-semibold text-red-700" : r.warnings.length ? "text-amber-700" : "text-emerald-700"}`}>
                          {bad ? `Skipped: ${r.errors.join("; ")}` : isSent ? "Sent" : r.warnings.length ? r.warnings.join("; ") : "OK"}
                        </td>
                        {LIST_FIELDS.map((f) => (
                          <td
                            key={f.key}
                            className={`max-w-64 truncate whitespace-nowrap border-b border-slate-100 px-2 py-1 ${r.bad.includes(f.key) ? (bad && f.key === "name" ? "bg-red-100" : "bg-amber-100") : ""}`}
                            title={r.guest[f.key]}
                          >
                            {r.guest[f.key]}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={LIST_FIELDS.length + 2} className="px-2 py-3 text-center text-slate-500">
                        No rows.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {(onlyBad ? built.filter((r) => r.errors.length > 0 || r.warnings.length > 0).length : built.length) > SHOW_ROWS && (
              <p className="mt-2 text-xs text-slate-500">
                Only the first {SHOW_ROWS} rows are shown here; all {ready.length} ready guests are sent.
              </p>
            )}
          </section>

          <section className={`${card} mt-4`}>
            <h2 className="text-base font-semibold text-slate-900">4. Send to the hotel</h2>
            <label htmlFor="gl-group" className="mt-3 block text-sm font-medium text-slate-700">
              Group / tour name
            </label>
            <input
              id="gl-group"
              type="text"
              value={group}
              maxLength={GROUP_MAX}
              autoComplete="off"
              spellCheck={false}
              disabled={!!progress}
              onChange={(e) => setGroup(toAscii(e.target.value).replace(/^ +/, "").slice(0, GROUP_MAX))}
              placeholder="For example: SHARMA TRAVELS 14 DEC"
              className="mt-1 block w-full max-w-md rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base uppercase text-slate-900 outline-none placeholder:normal-case placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
            />
            <p className="mt-1 text-xs text-slate-500">The hotel sees this name with the list. English letters only.</p>

            {sendError && (
              <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
                {sendError}
              </p>
            )}
            {progress && (
              <div role="status" className="mt-3">
                <p className="text-sm font-medium text-slate-700">
                  Sending ... {progress.done} of {progress.total} guests sent
                </p>
                <div className="mt-1 h-2 w-full max-w-md overflow-hidden rounded-full bg-slate-200">
                  <div className="h-full bg-indigo-600 transition-all" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
                </div>
              </div>
            )}
            <button type="button" onClick={() => void send()} disabled={!!progress || pending.length === 0} className={`${btn} mt-4 px-6 py-3 text-base`}>
              {progress
                ? "Sending ..."
                : alreadySent > 0
                  ? `Send the remaining ${pending.length} guests`
                  : `Send ${pending.length} ${pending.length === 1 ? "guest" : "guests"} to hotel`}
            </button>
            {ready.length === 0 && (
              <p className="mt-2 text-sm text-red-700">No guest can be sent yet: set one column to &quot;Name&quot; above.</p>
            )}
            {ready.length > 1500 && (
              <p className="mt-2 text-sm text-amber-700">
                The hotel&apos;s list holds 1500 guests at a time: with more, sending stops when it is full.
              </p>
            )}
          </section>
        </>
      )}
    </main>
  );
}
