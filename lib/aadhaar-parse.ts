/**
 * Reads the QR printed on an Aadhaar card, in the browser, for the guest self check-in form
 * (/g/<code>): the guest scans their OWN card and the form fills itself. Nothing is sent
 * anywhere by this file.
 *
 * A port of AADHARPARSE (D:\CHECKIN\AADHAR.PRG) and EVGFROMAADHAAR (D:\CHECKIN\EVISIT.PRG);
 * keep the three in step. Two formats:
 *
 *  1. Old XML:  <PrintLetterBarcodeData uid= name= gender= yob= dob= co= house= street= lm=
 *               loc= vtc= po= dist= subdist= state= pc= />     (full 12-digit number)
 *  2. Secure QR: one decimal number of thousands of digits -> bytes (1F 8B ..) -> gunzip ->
 *               fields separated by byte 255:
 *                 [V2] indicator, reference id (first 4 digits = last 4 of the Aadhaar number),
 *                 name, dob DD-MM-YYYY, gender, care of, district, landmark, house, location,
 *                 pincode, post office, state, street, sub-district, vtc, then photo / signature.
 *               The Aadhaar number itself is not in it: "XXXXXXXX" + last 4.
 *
 * The signature is not checked (this is only a convenience for typing).
 *
 * Pure functions, no DOM (BigInt + DecompressionStream, both in browsers and in Node), and
 * erasable TypeScript only, so a Node test runs this file as it is.
 */

export type AadhaarRec = {
  type: "XML" | "SECURE";
  uid: string;
  uid4: string;
  name: string;
  dob: string; // YYYY-MM-DD or ""
  yob: string;
  gender: string; // M / F / T / ""
  co: string;
  house: string;
  street: string;
  lm: string;
  loc: string;
  vtc: string;
  po: string;
  subdist: string;
  dist: string;
  state: string;
  pc: string;
};

/** The guest-form fields an Aadhaar QR can fill (EVGFROMAADHAAR). */
export type AadhaarGuest = {
  name: string;
  sex: string; // M / F / O / ""
  dob: string; // YYYY-MM-DD or ""
  age: string; // only when the card has a year of birth and no date
  nation: string;
  addr: string;
  city: string;
  dist: string;
  state: string;
  pin: string;
  doctp: string;
  docno: string;
  co: string;
};

/** Shaped like an Aadhaar QR at all (old XML, or the all-digits secure QR)? */
export function looksLikeAadhaarQr(text: string): boolean {
  return /PrintLetterBarcodeData/i.test(text) || /^\s*\d[\d\s]{299,}$/.test(text);
}

function newRec(type: "XML" | "SECURE"): AadhaarRec {
  return {
    type, uid: "", uid4: "", name: "", dob: "", yob: "", gender: "", co: "", house: "", street: "",
    lm: "", loc: "", vtc: "", po: "", subdist: "", dist: "", state: "", pc: "",
  };
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

/** Old XML QR: the value of one attribute (XmlAttr). */
export function xmlAttr(xml: string, name: string): string {
  const m = new RegExp("[ \\t\\r\\n]" + name + "[ \\t]*=[ \\t]*[\"']([^\"']*)[\"']", "i").exec(xml);
  return m ? unescapeXml(m[1]).trim() : "";
}

/** "DD-MM-YYYY" / "DD/MM/YYYY" / "YYYY-MM-DD" -> "YYYY-MM-DD" ("" when it is not a real date) (AadDate). */
export function aadDate(c: string): string {
  const s = c.trim();
  let y = 0;
  let mo = 0;
  let d = 0;
  let m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  if (m) {
    d = Number(m[1]);
    mo = Number(m[2]);
    y = Number(m[3]);
  } else {
    m = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(s);
    if (!m) return "";
    y = Number(m[1]);
    mo = Number(m[2]);
    d = Number(m[3]);
  }
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  const t = new Date(Date.UTC(2000, mo - 1, d));
  t.setUTCFullYear(y);
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return "";
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** First letter, M / F / T, else "" (AadGender). */
export function aadGender(c: string): string {
  const g = c.trim().slice(0, 1).toUpperCase();
  return g && "MFT".includes(g) ? g : "";
}

/** A decimal number of any length -> its bytes, most significant first (AADH_DEC2BIN). */
export function decimalToBytes(digits: string): Uint8Array {
  let hex = BigInt(digits).toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * gunzip. Only the first `want` bytes matter (the text fields; the photo follows), so what was
 * read before an error (a bad checksum at the very end, say) is still returned.
 */
async function gunzipHead(data: Uint8Array, want: number): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    // Not awaited: with a small stream buffer the write only settles once the output is read.
    const copy = new Uint8Array(data.length);
    copy.set(data);
    writer.write(copy).catch(() => {});
    writer.close().catch(() => {});
    const reader = ds.readable.getReader();
    while (total < want) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    reader.cancel().catch(() => {});
  } catch {
    /* keep what was read */
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** The raw QR text -> the card's fields, or null (not an Aadhaar QR, or it could not be read). */
export async function parseAadhaarQr(raw: string): Promise<AadhaarRec | null> {
  if (typeof raw !== "string") return null;

  // ---- 1. old XML QR ----
  if (/PRINTLETTERBARCODEDATA/i.test(raw)) {
    const h = newRec("XML");
    h.uid = xmlAttr(raw, "uid");
    h.uid4 = h.uid.slice(-4);
    h.name = xmlAttr(raw, "name");
    h.gender = aadGender(xmlAttr(raw, "gender"));
    h.yob = xmlAttr(raw, "yob");
    h.dob = aadDate(xmlAttr(raw, "dob"));
    h.co = xmlAttr(raw, "co");
    h.house = xmlAttr(raw, "house");
    h.street = xmlAttr(raw, "street");
    h.lm = xmlAttr(raw, "lm");
    h.loc = xmlAttr(raw, "loc");
    h.vtc = xmlAttr(raw, "vtc");
    h.po = xmlAttr(raw, "po");
    h.subdist = xmlAttr(raw, "subdist");
    h.dist = xmlAttr(raw, "dist");
    h.state = xmlAttr(raw, "state");
    h.pc = xmlAttr(raw, "pc");
    if (!h.yob && h.dob) h.yob = h.dob.slice(0, 4);
    return h.name ? h : null;
  }

  // ---- 2. secure QR: digits only ----
  let dig = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c >= "0" && c <= "9") dig += c;
    else if (c !== " " && c !== "\r" && c !== "\n" && c !== "\t") return null; // anything else: not a secure QR
  }
  if (dig.length < 300 || dig.length > 20000) return null;

  const bin = decimalToBytes(dig);
  if (bin.length < 20 || bin[0] !== 0x1f || bin[1] !== 0x8b) return null; // gzip mark
  const txt = await gunzipHead(bin, 2000);
  if (!txt || txt.length < 30) return null;

  // the text fields at the start are separated by byte 255; after them the photo / signature
  const head = txt.subarray(0, 2000);
  const f: string[] = [];
  let cur = "";
  for (let i = 0; i < head.length; i++) {
    if (head[i] === 255) {
      f.push(cur);
      cur = "";
    } else cur += String.fromCharCode(head[i]); // ISO-8859-1
  }
  f.push(cur);
  if (f.length < 16) return null;
  // "V2" / "V3": the newer format has one extra field in front, the version
  const b = f[0].slice(0, 1).toUpperCase() === "V" && f[0].length <= 3 ? 1 : 0;
  if (f.length < b + 16) return null;
  const at = (n: number) => f[b + n - 1].trim(); // 1-based, as in AADHAR.PRG

  const h = newRec("SECURE");
  h.uid4 = at(2).slice(0, 4);
  h.uid = "XXXXXXXX" + h.uid4; // the whole number is simply not in this QR
  h.name = at(3);
  const d = at(4);
  h.dob = aadDate(d);
  h.yob = h.dob ? h.dob.slice(0, 4) : d.length === 4 ? d : "";
  h.gender = aadGender(at(5));
  h.co = at(6);
  h.dist = at(7);
  h.lm = at(8);
  h.house = at(9);
  h.loc = at(10);
  h.pc = at(11);
  h.po = at(12);
  h.state = at(13);
  h.street = at(14);
  h.subdist = at(15);
  h.vtc = at(16);
  return h.name ? h : null;
}

/** Upper case, printable ASCII only (other characters are dropped), single spaces. */
function up(s: string, max: number): string {
  return s
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/ {2,}/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, max)
    .trim();
}

/** The parts joined with ", ", empty ones and repeats left out (JoinParts). */
function joinParts(parts: string[]): string {
  const seen: string[] = [];
  const out: string[] = [];
  for (const p of parts) {
    const x = up(p, 200);
    if (x && !seen.includes(x)) {
      seen.push(x);
      out.push(x);
    }
  }
  return out.join(", ");
}

/**
 * The card's fields as the guest form wants them (EVGFROMAADHAAR). `now` is only used to turn
 * a bare year of birth into an age.
 */
export function aadhaarToGuest(h: AadhaarRec, now: Date = new Date()): AadhaarGuest {
  let addr = joinParts([h.house, h.street, h.lm, h.loc, h.vtc, h.po, h.subdist]);
  if (addr.length > 150) {
    // too long for the field: stop at the last whole part that fits
    addr = addr.slice(0, 151);
    const cut = addr.lastIndexOf(",");
    addr = (cut > 0 ? addr.slice(0, cut) : addr.slice(0, 150)).trim();
  }
  const dob = /^(19|20)\d\d-/.test(h.dob) ? h.dob : "";
  let age = "";
  if (!dob && /^(19|20)\d\d$/.test(h.yob)) {
    const a = now.getFullYear() - Number(h.yob);
    if (a >= 0 && a <= 130) age = String(a);
  }
  const pin = up(h.pc, 10);
  return {
    name: up(h.name, 40),
    sex: h.gender === "T" ? "O" : h.gender,
    dob,
    age,
    nation: "INDIA",
    addr,
    city: up(h.vtc, 40),
    dist: up(h.dist, 30),
    state: up(h.state, 40),
    pin: /^\d{6}$/.test(pin) ? pin : "",
    doctp: "AADHAAR CARD",
    docno: up(h.uid, 23).replace(/ /g, ""),
    co: up(h.co, 40),
  };
}
