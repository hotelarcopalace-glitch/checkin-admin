import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";
import { hasDatabase, query } from "@/lib/db";
import { quoteNumber, type QuoteModule } from "@/lib/quote-catalog";
import { buildQuotePdf } from "@/lib/quote-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = {
  id: string;
  quote_date: string;
  name: string;
  contact_person: string;
  address: string;
  city: string;
  mobile: string;
  email: string;
  items: QuoteModule[];
};

/** The quotation as a PDF. The long random token in the address is what allows it. */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!hasDatabase() || !/^[A-Za-z0-9_-]{24}$/.test(token)) return new NextResponse("Not found", { status: 404 });

  const rows = await query<Row>(
    `SELECT id, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'DD/MM/YYYY') AS quote_date,
            name, contact_person, address, city, mobile, email, items
       FROM quotations WHERE token = $1`,
    [token]
  );
  const q = rows[0];
  if (!q) return new NextResponse("Not found", { status: 404 });

  const pdf = await buildQuotePdf({ ...q, date: q.quote_date, contactPerson: q.contact_person });

  // The record of "did the customer download it": our own admins opening it do not count.
  const store = await cookies();
  if (!(await verifySessionToken(store.get(SESSION_COOKIE)?.value))) {
    await query(`UPDATE quotations SET downloads = downloads + 1, last_download_at = NOW() WHERE id = $1`, [q.id]);
  }

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="CHECKIN-Quotation-${quoteNumber(q.id)}.pdf"`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
