/**
 * Group rooming list (/g/<code>/list): from a table of text cells (an .xlsx or .csv file, or
 * rows pasted from Excel) to guests for POST /api/gci/<code>.
 *
 *   parseDelimited()  CSV / tab-separated text -> rows of cells
 *   guessMapping()    the heading row -> which column is which guest field
 *   buildGuests()     the rows -> cleaned guests, each with what was wrong with its row
 *
 * Pure functions, no DOM, erasable TypeScript only (a Node test can run it).
 */

import { DOC_TYPES, LIMITS, blankGuest, hasForeignLetters, isoDate, tidy, type Guest } from "./guest-fields";

export type FieldKey = keyof Guest;

/** The fields a column can be, in the order the pages show them. */
export const LIST_FIELDS: { key: FieldKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "sex", label: "Gender" },
  { key: "dob", label: "Date of birth" },
  { key: "age", label: "Age" },
  { key: "mobile", label: "Mobile" },
  { key: "email", label: "Email" },
  { key: "nation", label: "Nationality" },
  { key: "co", label: "Father / husband" },
  { key: "addr", label: "Address" },
  { key: "city", label: "City" },
  { key: "pin", label: "PIN" },
  { key: "dist", label: "District" },
  { key: "state", label: "State" },
  { key: "doctp", label: "ID type" },
  { key: "docno", label: "ID number" },
  { key: "room", label: "Room no." },
];

export const SAMPLE_HEADINGS = [
  "Name", "Gender", "Date of Birth", "Age", "Mobile", "Email", "Nationality", "Father / Husband Name",
  "Address", "City", "PIN", "District", "State", "ID Type", "ID No", "Room No",
];

/** Two made-up guests, for the "Download sample file" link. */
export const SAMPLE_ROWS = [
  ["RAMESH KUMAR SAMPLE", "Male", "15/08/1985", "", "9800000001", "ramesh.sample@example.com", "INDIA", "S/O MOHAN LAL SAMPLE",
    "12 SAMPLE NAGAR, STATION ROAD", "JAIPUR", "302001", "JAIPUR", "RAJASTHAN", "Aadhaar Card", "999900001111", "101"],
  ["SUNITA DEVI SAMPLE", "Female", "", "36", "9800000002", "", "INDIA", "W/O RAMESH KUMAR SAMPLE",
    "12 SAMPLE NAGAR, STATION ROAD", "JAIPUR", "302001", "JAIPUR", "RAJASTHAN", "Voter ID", "ABC1234567", "101"],
];

function csvCell(s: string): string {
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function sampleCsv(): string {
  return [SAMPLE_HEADINGS, ...SAMPLE_ROWS].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** "," ";" or tab: whichever the first lines use most (Excel writes ";" in some regions). */
export function guessDelimiter(text: string): string {
  const head = text.split(/\r?\n/).slice(0, 5).join("\n").replace(/"[^"]*"/g, "");
  let best = ",";
  let bestN = 0;
  for (const d of ["\t", ",", ";"]) {
    const n = head.split(d).length - 1;
    if (n > bestN) {
      best = d;
      bestN = n;
    }
  }
  return best;
}

/**
 * CSV or tab-separated text -> rows of cells. Quoted cells may hold the separator, line breaks
 * and doubled quotes (Excel quotes such cells when copying, too). Empty lines are dropped and
 * every row gets the same width.
 */
export function parseDelimited(text: string, delimiter?: string, maxRows = 5000): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const d = delimiter ?? guessDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false; // this cell began with a quote
  const endRow = () => {
    row.push(cell);
    cell = "";
    started = false;
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length && rows.length < maxRows; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "" && !started) {
      quoted = true;
      started = true;
    } else if (c === d) {
      row.push(cell);
      cell = "";
      started = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRow();
    } else cell += c;
  }
  if ((cell !== "" || row.length > 0) && rows.length < maxRows) endRow();
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  for (const r of rows) while (r.length < width) r.push("");
  return rows;
}

/** A heading as compared: lower case, letters and digits only, single spaces. */
function normHead(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const ID_WORDS = "id|ids|identity|document|doc|proof|aadhaar|aadhar|adhar|adhaar|uid|uidai|passport|licence|license|dl|voter|epic|pan";

/** Which guest field a heading means ("" = none of them). */
export function guessField(heading: string): FieldKey | "" {
  const h = normHead(heading);
  if (!h) return "";
  const has = (re: RegExp) => re.test(h);
  // "D.O.B" before "D/O": both come out as "d o ..."
  if (has(/\b(dob|d o b|date of birth|birth ?date|birthday|birth|born)\b/)) return "dob";
  if (has(/\b(father|fathers|husband|husbands|guardian|care of|careof|son of|wife of|daughter of|s o|d o|w o|c o)\b/)) return "co";
  if (has(/\be ?mail\b/)) return "email";
  if (has(/\b(mobile|mob|phone|contact|cell|whatsapp|tel|telephone)\b/)) return "mobile";
  if (has(/\bage\b/)) return "age";
  if (has(/\b(gender|sex)\b/) || h === "m f") return "sex";
  if (has(/\b(nationality|nation|country|citizenship)\b/)) return "nation";
  if (has(/\b(pin|pincode|zip|zipcode|postal code|post code|postcode)\b/)) return "pin";
  if (has(/\b(district|dist|distt)\b/)) return "dist";
  if (has(/\b(state|province)\b/)) return "state";
  if (has(/\b(room|rm)\b/)) return has(/\b(type|category|rate|tariff|plan|nights?|rent)\b/) ? "" : "room";
  const idWord = new RegExp(`\\b(${ID_WORDS})\\b`).test(h);
  if (idWord && has(/\b(no|nos|number|num)\b/)) return "docno";
  if (has(/\b(id|identity|document|doc)\b.*\b(type|kind|name|proof)\b/) || has(/\b(type|kind) of (id|identity|document|doc|proof)\b/) || has(/^(id )?proof$/)) return "doctp";
  if (idWord) return "docno";
  if (has(/\b(address|addr|add|residence)\b/)) return "addr";
  if (has(/\b(city|town|village|vtc|place)\b/)) return "city";
  if (has(/\b(name|guest|guests|pax|passenger|traveller|traveler|tourist)\b/)) return has(/\b(group|tour|hotel|agent|company)\b/) ? "" : "name";
  return "";
}

/** A heading like "Aadhaar No" says what kind of ID its column holds. */
export function docTypeOf(text: string): string {
  const h = normHead(text);
  if (!h) return "";
  if (/aadh|adhar|adhaar|\buid\b|\buidai\b/.test(h)) return "AADHAAR CARD";
  if (/\bdl\b|licen[cs]e|driving/.test(h)) return "DRIVING LICENCE";
  if (/voter|\bepic\b|election/.test(h)) return "VOTER ID CARD";
  if (/passport/.test(h)) return "PASSPORT";
  if (/\bpan\b|\bpancard\b/.test(h)) return "PAN CARD";
  return "";
}

/**
 * The heading row -> one field (or "") per column. A field is given to the first column that
 * asks for it, except that a name or an address may be spread over columns ("First name",
 * "Last name"; "Address 1", "Address 2"), which buildGuests() joins.
 */
export function guessMapping(headings: string[]): (FieldKey | "")[] {
  const used = new Set<FieldKey>();
  return headings.map((h) => {
    const f = guessField(h);
    if (!f) return "";
    if (used.has(f)) {
      const n = normHead(h);
      const split =
        (f === "name" && /\b(first|middle|last|sur|surname|family|given)\b/.test(n)) ||
        (f === "addr" && /\b(1|2|3|line|street|area|locality|landmark)\b/.test(n));
      if (!split) return "";
    }
    used.add(f);
    return f;
  });
}

export function normGender(v: string): string {
  const s = v.toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return "";
  if (["m", "male", "man", "boy", "gent", "gents", "mr", "purush"].includes(s)) return "M";
  if (["f", "female", "woman", "girl", "lady", "ladies", "mrs", "ms", "miss", "mahila"].includes(s)) return "F";
  if (["o", "other", "others", "t", "tg", "trans", "transgender", "third", "thirdgender", "x"].includes(s)) return "O";
  return "?";
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function fullYear(y: number, digits: number, now: Date): number {
  if (digits > 2) return y;
  // two digits: a birth year is never in the future
  return 2000 + y > now.getFullYear() ? 1900 + y : 2000 + y;
}

/**
 * A date-of-birth cell -> { dob: "YYYY-MM-DD" } or { year } (only a year was given) or {}
 * (not understood). Takes an Excel serial number (32874 = 01-01-1990), 15/08/1990,
 * 15-08-1990, 15.08.90, 1990-08-15, 15 Aug 1990, Aug 15 1990; day first, as in India (a
 * "month" above 12 swaps the two).
 */
export function normDob(v: string, now: Date = new Date()): { dob?: string; year?: number } {
  let s = v.trim().toLowerCase();
  if (!s) return {};
  s = s.replace(/[t ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(am|pm|z)?$/, "").trim(); // a time after the date
  s = s.replace(/(\d)(st|nd|rd|th)\b/g, "$1"); // 15th August 1990
  if (/^\d{4}$/.test(s)) {
    const y = Number(s);
    return y >= 1900 && y <= now.getFullYear() ? { year: y } : {};
  }
  if (/^\d{3,5}(\.\d+)?$/.test(s)) {
    // Excel serial: days since 30 Dec 1899 (valid as such from 1 Mar 1900 on)
    const n = Math.floor(Number(s));
    if (n < 61) return {};
    const t = new Date(Date.UTC(1899, 11, 30) + n * 86_400_000);
    const dob = isoDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), now);
    return dob ? { dob } : {};
  }
  if (/^\d{8}$/.test(s)) {
    // 15081990 or 19900815
    const a = isoDate(Number(s.slice(4)), Number(s.slice(2, 4)), Number(s.slice(0, 2)), now);
    if (a) return { dob: a };
    const b = isoDate(Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6)), now);
    return b ? { dob: b } : {};
  }
  const parts = s.split(/[^a-z0-9]+/).filter(Boolean);
  if (parts.length !== 3) return {};
  const mon = (p: string) => (/^[a-z]{3,}$/.test(p) ? MONTHS.indexOf(p.slice(0, 3)) + 1 : 0);
  const num = (p: string) => (/^\d{1,4}$/.test(p) ? Number(p) : NaN);
  let y: number;
  let m: number;
  let d: number;
  if (/^\d{4}$/.test(parts[0])) {
    // year first
    y = Number(parts[0]);
    m = mon(parts[1]) || num(parts[1]);
    d = num(parts[2]);
  } else if (mon(parts[0])) {
    // Aug 15 1990
    m = mon(parts[0]);
    d = num(parts[1]);
    y = fullYear(num(parts[2]), parts[2].length, now);
  } else {
    d = num(parts[0]);
    m = mon(parts[1]) || num(parts[1]);
    y = fullYear(num(parts[2]), parts[2].length, now);
    if (!mon(parts[1]) && m > 12 && d <= 12) [d, m] = [m, d]; // month first after all
  }
  const dob = isoDate(y, m, d, now);
  return dob ? { dob } : {};
}

/** Free text -> one of the six ID types ("" when it names none of them). */
export function normDocType(v: string): string {
  const t = tidy(v).toUpperCase();
  if (!t) return "";
  if ((DOC_TYPES as readonly string[]).includes(t)) return t;
  return docTypeOf(v) || (/^other/i.test(t) ? "OTHER" : "");
}

/** Digits only; India's 91 / 0 in front of a ten-digit number is dropped. */
export function normMobile(v: string): string {
  let s = v.replace(/\D/g, "");
  if (s.length === 12 && s.startsWith("91") && /^[6-9]/.test(s.slice(2))) s = s.slice(2);
  else if (s.length === 11 && s.startsWith("0")) s = s.slice(1);
  return s;
}

export type ListRow = {
  rowNo: number; // the row's number in the sheet (the heading row is 1)
  guest: Guest;
  errors: string[]; // the row cannot be sent
  warnings: string[]; // a value was left out or changed; the row is still sent
  bad: FieldKey[]; // the fields those are about
};

/**
 * The data rows -> guests. `mapping[i]` is the field of column i ("" = ignore),
 * `headings[i]` its heading (an "Aadhaar No" heading tells the ID type when no column does),
 * `firstRowNo` the sheet row number of rows[0].
 */
export function buildGuests(
  rows: string[][],
  mapping: (FieldKey | "")[],
  headings: string[] = [],
  firstRowNo = 2,
  now: Date = new Date()
): ListRow[] {
  const out: ListRow[] = [];
  const cols = (f: FieldKey) => mapping.map((m, i) => (m === f ? i : -1)).filter((i) => i >= 0);
  const byField = {} as Record<FieldKey, number[]>;
  for (const k of Object.keys(LIMITS) as FieldKey[]) byField[k] = cols(k);

  rows.forEach((row, ri) => {
    if (row.every((c) => (c ?? "").trim() === "")) return;
    const g = blankGuest();
    const errors: string[] = [];
    const warnings: string[] = [];
    const bad: FieldKey[] = [];
    const warn = (f: FieldKey, msg: string) => {
      warnings.push(msg);
      bad.push(f);
    };
    let foreign = false;
    /** The row's raw text for a field: its columns joined (name, address) or the first one filled. */
    const raw = (f: FieldKey): string => {
      const vals = byField[f].map((i) => (row[i] ?? "").trim()).filter(Boolean);
      if (vals.some(hasForeignLetters)) foreign = true;
      if (f === "name") return vals.join(" ");
      if (f === "addr") return vals.join(", ");
      return vals[0] ?? "";
    };
    /** Upper-case text cut to the field's size. */
    const text = (f: FieldKey, label: string): string => {
      const v = tidy(raw(f)).toUpperCase();
      if (v.length <= LIMITS[f]) return v;
      warn(f, `${label} cut to ${LIMITS[f]} letters`);
      return v.slice(0, LIMITS[f]).trim();
    };

    g.name = text("name", "Name");
    if (g.name.length < 2 || !/[A-Z]/.test(g.name)) {
      errors.push(byField.name.length === 0 ? "No Name column chosen" : raw("name") ? "Name must be in English letters" : "Name is missing");
      bad.push("name");
    }

    const sex = normGender(tidy(raw("sex")));
    if (sex === "?") warn("sex", "Gender not understood - left blank");
    else g.sex = sex;

    const dobRaw = tidy(raw("dob"));
    if (dobRaw) {
      const r = normDob(dobRaw, now);
      if (r.dob) g.dob = r.dob;
      else if (r.year) g.age = String(now.getFullYear() - r.year);
      else warn("dob", "Date of birth not understood - left blank");
    }
    const ageRaw = tidy(raw("age"));
    if (ageRaw) {
      const m = /^(\d{1,3})(\.\d+)?\s*(y|yr|yrs|year|years)?\.?$/i.exec(ageRaw);
      if (m && Number(m[1]) <= 120) g.age = String(Number(m[1]));
      else warn("age", "Age not understood - left blank");
    }
    if (g.dob) g.age = ""; // the date says it all

    const mobRaw = tidy(raw("mobile"));
    if (mobRaw) {
      const first = mobRaw.split(/[,;/]| or /i)[0]; // "98xxx / 97xxx": the first number
      const mob = normMobile(first);
      if (/\de[+-]?\d/i.test(mobRaw)) warn("mobile", "Mobile number damaged by Excel (format the column as Text) - left blank");
      else if (mob.length < 7 || mob.length > 15) warn("mobile", "Mobile number not understood - left blank");
      else g.mobile = mob;
    }

    const email = tidy(raw("email")).replace(/ /g, "");
    if (email) {
      if (email.length <= LIMITS.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) g.email = email.toLowerCase();
      else warn("email", "Email not understood - left blank");
    }

    let nation = tidy(raw("nation")).toUpperCase();
    if (nation === "INDIAN" || nation === "IND" || nation === "IN" || nation === "BHARAT") nation = "INDIA";
    if (nation.length > LIMITS.nation) {
      warn("nation", `Nationality cut to ${LIMITS.nation} letters`);
      nation = nation.slice(0, LIMITS.nation).trim();
    }
    g.nation = nation || "INDIA";

    g.co = text("co", "Father / husband");
    g.addr = text("addr", "Address");
    g.city = text("city", "City");
    g.dist = text("dist", "District");
    g.state = text("state", "State");

    const pinRaw = tidy(raw("pin"));
    if (pinRaw) {
      const pin = pinRaw.replace(/\.0+$/, "").replace(/[\s-]/g, "");
      if (/^\d{6}$/.test(pin)) g.pin = pin;
      else warn("pin", "PIN is not 6 digits - left blank");
    }

    let docno = tidy(raw("docno")).toUpperCase();
    const tpRaw = tidy(raw("doctp"));
    let doctp = normDocType(tpRaw);
    if (docno) {
      if (!doctp && !tpRaw) {
        // no type given: the ID column's own heading may say it ("Aadhaar No")
        const col = byField.docno.find((i) => (row[i] ?? "").trim() !== "");
        doctp = (col !== undefined && docTypeOf(headings[col] ?? "")) || "OTHER";
      } else if (!doctp) doctp = "OTHER";
      if (doctp === "AADHAAR CARD" || doctp === "PAN CARD") docno = docno.replace(/[\s-]/g, "");
      if (/^\d(\.\d+)?E\+?\d+$/.test(docno)) {
        warn("docno", "ID number damaged by Excel (format the column as Text) - left blank");
        docno = "";
        doctp = "";
      } else if (docno.length > LIMITS.docno) {
        warn("docno", `ID number cut to ${LIMITS.docno} letters`);
        docno = docno.slice(0, LIMITS.docno).trim();
      }
    }
    g.docno = docno;
    g.doctp = doctp;

    const room = tidy(raw("room")).toUpperCase().replace(/\.0+$/, "");
    if (room.length > LIMITS.room) warn("room", `Room no. longer than ${LIMITS.room} letters - left blank`);
    else g.room = room;

    if (foreign && errors.length === 0) warnings.push("Letters other than English were removed");
    out.push({ rowNo: firstRowNo + ri, guest: g, errors, warnings, bad });
  });
  return out;
}
