import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { createQuotation, readQuoteInput } from "@/lib/quotations";
import { clientIp, tooMany } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: a hotel or restaurant asks for a quotation. Saves it and returns the link to its PDF. */
export async function POST(req: Request) {
  if (!hasDatabase()) return NextResponse.json({ error: "Quotations are not available right now." }, { status: 503 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  // "website" is a hidden field that only form-filling robots fill in.
  if (body.website) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const read = readQuoteInput(body);
  if ("error" in read) return NextResponse.json({ error: read.error }, { status: 400 });

  if (await tooMany(`quote:ip:${clientIp(req)}`, 10, 3600)) {
    return NextResponse.json({ error: "Too many quotations from this connection. Please try after some time." }, { status: 429 });
  }

  try {
    const { token } = await createQuotation(read.input);
    return NextResponse.json({ ok: true, pdf: `/api/quote/${token}` });
  } catch (err) {
    console.error("quotation save failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not save your quotation. Please call us on 93514-49441." }, { status: 500 });
  }
}
