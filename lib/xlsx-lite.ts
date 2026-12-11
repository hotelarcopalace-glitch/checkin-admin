/**
 * A very small .xlsx reader for the rooming-list upload (/g/<code>/list): the first worksheet
 * as rows of strings. No dependency: an .xlsx file is a zip of XML files, the browser inflates
 * the entries itself (DecompressionStream "deflate-raw") and the XML is simple enough for a
 * tolerant regex reader.
 *
 * Read: xl/workbook.xml + its rels (which file is the first sheet; else the lowest-numbered
 * xl/worksheets/sheet*.xml), xl/sharedStrings.xml, that sheet. Cells: shared strings (t="s"),
 * inline strings (t="inlineStr"), formula strings (t="str"), booleans, numbers (as written; a
 * date is its serial number, the caller knows which column is a date), rich-text runs joined,
 * phonetic runs left out. Styles, merged cells, formulas, other sheets: not looked at.
 *
 * The file is read in the browser only and never uploaded as a file.
 *
 * Pure functions, no DOM, erasable TypeScript only (a Node test runs this file as it is).
 */

export const XLSX_NOT_XLSX = "This is not an .xlsx file. Save the file as .xlsx or .csv and try again.";
export const XLSX_OLD_XLS = "This is an old .xls file (or it has a password). Save the file as .xlsx or .csv and try again.";

const MAX_ENTRY = 40 * 1024 * 1024; // unpacked size of one XML file we are willing to read
const MAX_ROWS = 5000;
const MAX_COLS = 200;

type Entry = { name: string; method: number; csize: number; usize: number; offset: number };

function u16(b: Uint8Array, p: number): number {
  return b[p] | (b[p + 1] << 8);
}
function u32(b: Uint8Array, p: number): number {
  return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
}

/** The zip's list of files (its "central directory", at the end of the file). */
export function zipEntries(b: Uint8Array): Entry[] {
  if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) throw new Error(XLSX_OLD_XLS);
  if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4b) throw new Error(XLSX_NOT_XLSX);
  // "end of central directory" record: in the last 22 + 65535 bytes
  let eocd = -1;
  for (let p = b.length - 22, stop = Math.max(0, b.length - 22 - 65535); p >= stop; p--) {
    if (b[p] === 0x50 && b[p + 1] === 0x4b && b[p + 2] === 0x05 && b[p + 3] === 0x06) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) throw new Error(XLSX_NOT_XLSX);
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error("This file is too big to read here. Save a smaller .xlsx or a .csv and try again.");
  const out: Entry[] = [];
  const td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) break;
    const n = u16(b, p + 28);
    const name = td.decode(b.subarray(p + 46, p + 46 + n));
    out.push({ name, method: u16(b, p + 10), csize: u32(b, p + 20), usize: u32(b, p + 24), offset: u32(b, p + 42) });
    p += 46 + n + u16(b, p + 30) + u16(b, p + 32);
  }
  return out;
}

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot open .xlsx files. Save the file as .csv, or copy the rows and paste them below.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(data.length);
  copy.set(data);
  // Not awaited: the write only settles once the output is being read.
  writer.write(copy).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      reader.cancel().catch(() => {});
      throw new Error("This sheet is too big to read here. Keep only the guest list in the file and try again.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** One file of the zip, unpacked. */
export async function zipRead(b: Uint8Array, e: Entry): Promise<Uint8Array> {
  const p = e.offset;
  if (p + 30 > b.length || u32(b, p) !== 0x04034b50) throw new Error(XLSX_NOT_XLSX);
  const start = p + 30 + u16(b, p + 26) + u16(b, p + 28);
  if (start + e.csize > b.length) throw new Error("The file is cut short. Save it again and try again.");
  if (e.usize > MAX_ENTRY) throw new Error("This sheet is too big to read here. Keep only the guest list in the file and try again.");
  const data = b.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new Error(XLSX_NOT_XLSX);
  try {
    return await inflateRaw(data, MAX_ENTRY);
  } catch (err) {
    if (err instanceof Error && /too big|cannot open/.test(err.message)) throw err;
    throw new Error("The file is damaged and could not be read. Save it again as .xlsx or .csv and try again.");
  }
}

/** &amp; &#10; &#x41; ... and Excel's own _x000D_ escapes. */
function unescapeXml(s: string): string {
  if (s.includes("_x")) {
    s = s.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => {
      const c = parseInt(h, 16);
      return c === 0x5f ? "_" : c < 32 ? " " : String.fromCharCode(c);
    });
  }
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9A-Fa-f]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e: string) => {
    switch (e) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
    }
    const c = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!Number.isFinite(c) || c > 0x10ffff) return m;
    return c < 32 && c !== 9 && c !== 10 && c !== 13 ? " " : String.fromCodePoint(c);
  });
}

/** An attribute of a start tag ('r="B2" t="s"'), namespace prefix or not. */
function attr(tag: string, name: string): string {
  const m = new RegExp("(?:^|[\\s:])" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')").exec(tag);
  return m ? unescapeXml(m[1] ?? m[2] ?? "") : "";
}

/** The text of a string item (<si> or <is>): every <t>, runs joined, phonetic runs left out. */
function richText(xml: string): string {
  const body = xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "");
  let out = "";
  const re = /<(?:\w+:)?t(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g;
  for (let m = re.exec(body); m; m = re.exec(body)) out += unescapeXml(m[1] ?? "");
  return out;
}

export function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const re = /<(?:\w+:)?si(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(m[1] ? richText(m[1]) : "");
  return out;
}

/** "B" -> 1, "AA" -> 26 (from a cell reference like "AA12"). -1 when there is none. */
function colOf(ref: string): number {
  let n = 0;
  let i = 0;
  for (; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32;
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return i === 0 ? -1 : n - 1;
}

/** A number as Excel wrote it -> as a person would write it (no "E+", no float noise). */
function numText(v: string): string {
  const s = v.trim();
  if (s === "" || /^-?\d+$/.test(s)) return s;
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  if (Number.isInteger(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return String(n);
  if (/e/i.test(s) || s.replace(/[-.]/g, "").length > 15) return String(Number(n.toPrecision(15)));
  return s;
}

export function parseSheet(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<(?:\w+:)?row(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
  const cellRe = /<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
  for (let rm = rowRe.exec(xml); rm; rm = rowRe.exec(xml)) {
    if (rows.length >= MAX_ROWS) break;
    const row: string[] = [];
    const body = rm[1] ?? "";
    let next = 0;
    cellRe.lastIndex = 0;
    for (let cm = cellRe.exec(body); cm; cm = cellRe.exec(body)) {
      const tag = cm[1] ?? "";
      const inner = cm[2] ?? "";
      let col = colOf(attr(tag, "r"));
      if (col < 0) col = next;
      next = col + 1;
      if (col >= MAX_COLS) continue;
      const t = attr(tag, "t");
      let text = "";
      if (t === "inlineStr") {
        text = richText(inner);
      } else {
        const vm = /<(?:\w+:)?v(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?v>)/.exec(inner);
        const v = vm ? unescapeXml(vm[1] ?? "") : "";
        if (t === "s") text = shared[Number(v)] ?? "";
        else if (t === "b") text = v === "1" ? "TRUE" : v === "0" ? "FALSE" : v;
        else if (t === "e") text = "";
        else if (t === "str" || t === "d") text = v;
        else if (!vm && /<(?:\w+:)?is\b/.test(inner)) text = richText(inner);
        else text = numText(v);
      }
      if (text === "") continue;
      while (row.length < col) row.push("");
      row[col] = text;
    }
    rows.push(row);
  }
  // drop the empty rows after the last used one, make every row the same width
  while (rows.length && rows[rows.length - 1].every((c) => c.trim() === "")) rows.pop();
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  for (const r of rows) while (r.length < width) r.push("");
  return rows;
}

/** The path inside the zip of the workbook's first sheet. */
function firstSheetPath(names: string[], workbook: string, rels: string): string | null {
  const sm = /<(?:\w+:)?sheet\s[^>]*>/.exec(workbook);
  const rid = sm ? attr(sm[0], "id") : "";
  if (rid) {
    const re = /<(?:\w+:)?Relationship\s[^>]*>/g;
    for (let m = re.exec(rels); m; m = re.exec(rels)) {
      if (attr(m[0], "Id") !== rid) continue;
      let target = attr(m[0], "Target").replace(/\\/g, "/");
      target = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
      const hit = names.find((n) => n.toLowerCase() === target.toLowerCase());
      if (hit && /worksheets\//i.test(hit)) return hit;
    }
  }
  let best: string | null = null;
  let bestNo = Infinity;
  for (const n of names) {
    const m = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(n);
    if (m && Number(m[1]) < bestNo) {
      bestNo = Number(m[1]);
      best = n;
    }
  }
  return best;
}

/** The first worksheet of an .xlsx file as rows of strings (all rows the same width). */
export async function readXlsx(file: ArrayBuffer | Uint8Array): Promise<string[][]> {
  const b = file instanceof Uint8Array ? file : new Uint8Array(file);
  const entries = zipEntries(b);
  const names = entries.map((e) => e.name);
  const td = new TextDecoder();
  const text = async (name: string): Promise<string> => {
    const e = entries.find((x) => x.name.toLowerCase() === name.toLowerCase());
    return e ? td.decode(await zipRead(b, e)) : "";
  };
  if (!names.some((n) => /^xl\//i.test(n))) throw new Error(XLSX_NOT_XLSX);
  const sheet = firstSheetPath(names, await text("xl/workbook.xml"), await text("xl/_rels/workbook.xml.rels"));
  if (!sheet) throw new Error("No worksheet was found in this file. Save it again as .xlsx or .csv and try again.");
  const shared = parseSharedStrings(await text("xl/sharedStrings.xml"));
  return parseSheet(await text(sheet), shared);
}
