import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { GST_PERCENT, quoteNumber, quoteTerms, quoteTotals, rupees, type QuoteModule } from "./quote-catalog";

export type QuotePdfData = {
  id: number | string;
  date: string; // DD/MM/YYYY
  name: string;
  contactPerson: string;
  address: string;
  city: string;
  mobile: string;
  email: string;
  items: QuoteModule[];
};

// A4. The letterhead picture (header, watermark and footer) covers the whole first page.
const W = 595.28;
const H = 841.89;
const LEFT = 55;
const RIGHT = 540;
const COLS = [LEFT, 180, 450, RIGHT]; // Module | Options | Price
const SIZE = 10.5;
const LEAD = 12.8;
const PAD = 5;
const BOTTOM = 62; // keeps clear of the printed footer
const INK = rgb(0, 0, 0);

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    // A word wider than the column (a long e-mail address) is cut into pieces.
    while (font.widthOfTextAtSize(word, size) > width) {
      let n = word.length - 1;
      while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
      if (line) lines.push(line);
      lines.push(word.slice(0, n));
      line = "";
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export async function buildQuotePdf(q: QuotePdfData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Quotation ${quoteNumber(q.id)} - CHECKIN`);
  pdf.setAuthor("Informatic Tools");
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const letterhead = await pdf.embedJpg(await readFile(path.join(process.cwd(), "lib/quote-assets/letterhead.jpg")));

  let page: PDFPage = pdf.addPage([W, H]);
  page.drawImage(letterhead, { x: 0, y: 0, width: W, height: H });
  let y = H - 146; // baseline of the next line

  const text = (s: string, x: number, atY: number, f: PDFFont = font, size = SIZE) =>
    page.drawText(s, { x, y: atY, size, font: f, color: INK });
  const textRight = (s: string, atY: number, x = RIGHT, f: PDFFont = font) =>
    text(s, x - f.widthOfTextAtSize(s, SIZE), atY, f);
  const rule = (x1: number, y1: number, x2: number, y2: number) =>
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.6, color: INK });
  const newPage = () => {
    page = pdf.addPage([W, H]);
    y = H - 70;
  };

  textRight(`Date: ${q.date}`, y);
  textRight(`Quotation No.: ${quoteNumber(q.id)}`, y - LEAD);

  text("To,", LEFT, y);
  y -= LEAD;
  const to: [string, PDFFont][] = [
    [q.name, bold],
    [q.contactPerson ? `Attn: ${q.contactPerson}` : "", font],
    [q.address, font],
    [q.city, font],
    [`Mobile: ${q.mobile}`, font],
    [`E-mail: ${q.email}`, font],
  ];
  for (const [value, f] of to) {
    if (!value) continue;
    for (const line of wrap(value, f, SIZE, 320)) {
      text(line, LEFT, y, f);
      y -= LEAD;
    }
  }
  y -= 4;

  // One table row: the borders are drawn around whatever height the text needs.
  const row = (cells: { lines: string[]; font?: PDFFont; align?: "right" | "center" }[]) => {
    const height = Math.max(1, ...cells.map((c) => c.lines.length)) * LEAD + PAD;
    if (y - height < BOTTOM) newPage();
    const top = y;
    const bottom = top - height;
    cells.forEach((c, i) => {
      const f = c.font ?? font;
      c.lines.forEach((line, n) => {
        const width = f.widthOfTextAtSize(line, SIZE);
        const x =
          c.align === "right" ? COLS[i + 1] - PAD - width
          : c.align === "center" ? (COLS[i] + COLS[i + 1] - width) / 2
          : COLS[i] + PAD;
        text(line, x, top - LEAD * (n + 1) + 2, f);
      });
    });
    rule(LEFT, top, RIGHT, top);
    rule(LEFT, bottom, RIGHT, bottom);
    for (const x of COLS) rule(x, top, x, bottom);
    y = bottom;
  };

  row(["Module", "Options", "Price"].map((h) => ({ lines: [h], font: bold, align: "center" as const })));
  for (const m of q.items) {
    row([
      { lines: wrap(m.name, font, SIZE, COLS[1] - COLS[0] - 2 * PAD) },
      { lines: wrap(m.description, font, SIZE, COLS[2] - COLS[1] - 2 * PAD) },
      { lines: [] },
    ]);
  }
  const { total, gst, net } = quoteTotals(q.items);
  for (const [label, value, f] of [
    ["Total", total, font],
    [`GST ${GST_PERCENT}%`, gst, font],
    ["Net Total", net, bold],
  ] as [string, number, PDFFont][]) {
    row([{ lines: [label], font: f }, { lines: [] }, { lines: [rupees(value)], font: f, align: "right" }]);
  }

  y -= 24;
  for (const term of quoteTerms(q.date, total)) {
    const lines = wrap(term.text, font, SIZE, RIGHT - LEFT);
    if (y - LEAD * (lines.length + 1) < BOTTOM) newPage();
    text(term.heading, LEFT, y, bold, 11);
    y -= LEAD;
    for (const line of lines) {
      text(line, LEFT, y);
      y -= LEAD;
    }
    y -= 10;
  }

  return pdf.save();
}
