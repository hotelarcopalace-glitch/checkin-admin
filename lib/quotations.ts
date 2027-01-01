import { randomBytes } from "node:crypto";
import { query } from "./db";
import { QUOTE_MODULES, quoteTotals, type QuoteModule } from "./quote-catalog";

export const QUOTE_STATUSES = ["new", "contacted", "demo", "won", "lost"] as const;

export type QuoteInput = {
  name: string;
  contactPerson: string;
  address: string;
  city: string;
  mobile: string;
  email: string;
  items: QuoteModule[];
};

// The PDF's built-in font has English letters only.
function clean(value: unknown, max: number): string | null {
  const s = String(value ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return /^[\x20-\x7E]*$/.test(s) && s.length <= max ? s : null;
}

export function readQuoteInput(body: Record<string, unknown>): { input: QuoteInput } | { error: string } {
  const name = clean(body.name, 80);
  const contactPerson = clean(body.contactPerson, 60);
  const address = clean(body.address, 200);
  const city = clean(body.city, 50);
  const email = clean(body.email, 100);
  if (name === null || contactPerson === null || address === null || city === null || email === null) {
    return { error: "Please type in English letters only, and keep each field short." };
  }
  if (name.length < 2) return { error: "Please enter the name of your hotel or restaurant." };
  if (address.length < 3) return { error: "Please enter the address." };
  if (city.length < 2) return { error: "Please enter the city." };

  let mobile = String(body.mobile ?? "").replace(/\D/g, "");
  if (mobile.length === 12 && mobile.startsWith("91")) mobile = mobile.slice(2);
  if (mobile.length === 11 && mobile.startsWith("0")) mobile = mobile.slice(1);
  if (!/^[1-9]\d{9}$/.test(mobile)) return { error: "Please enter a 10 digit contact number." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Please enter a valid e-mail address." };

  const chosen = Array.isArray(body.modules) ? body.modules.map(String) : [];
  const items = QUOTE_MODULES.filter((m) => chosen.includes(m.key));
  if (!items.length) return { error: "Please tick at least one module." };
  return { input: { name, contactPerson, address, city, mobile, email, items } };
}

export async function createQuotation(q: QuoteInput): Promise<{ id: string; token: string }> {
  const token = randomBytes(18).toString("base64url");
  const { total, gst, net } = quoteTotals(q.items);
  const rows = await query<{ id: string }>(
    `INSERT INTO quotations (token, name, contact_person, address, city, mobile, email, items, total, gst, net)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [token, q.name, q.contactPerson, q.address, q.city, q.mobile, q.email, JSON.stringify(q.items), total, gst, net]
  );
  return { id: rows[0].id, token };
}
