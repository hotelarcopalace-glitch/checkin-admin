import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";
import { hasDatabase, query } from "@/lib/db";
import { QUOTE_STATUSES } from "@/lib/quotations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Full admin only.
async function requireSession() {
  const store = await cookies();
  const s = await verifySessionToken(store.get(SESSION_COOKIE)?.value);
  return !s || s.tag ? null : s;
}

const deny = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/** All quotations (newest first) with their follow-up notes. */
export async function GET() {
  if (!(await requireSession())) return deny();
  if (!hasDatabase()) return NextResponse.json({ error: "Database is not configured." }, { status: 503 });
  try {
    const quotations = await query(
      `SELECT q.id, q.token, q.name, q.contact_person, q.address, q.city, q.mobile, q.email, q.items,
              q.net::float AS net, q.status, to_char(q.follow_up_on, 'YYYY-MM-DD') AS follow_up_on,
              q.downloads, q.last_download_at, q.created_at,
              COALESCE((SELECT json_agg(json_build_object('note', n.note, 'by', n.created_by, 'at', n.created_at)
                                        ORDER BY n.id DESC)
                          FROM quotation_notes n WHERE n.quotation_id = q.id), '[]') AS notes
         FROM quotations q ORDER BY q.id DESC LIMIT 1000`
    );
    return NextResponse.json({ quotations });
  } catch (err) {
    if ((err as { code?: string }).code === "42P01") {
      return NextResponse.json({ error: "Tables are missing. Run the database setup." }, { status: 503 });
    }
    throw err;
  }
}

/** {"id", "status"?, "followUpOn"? ("YYYY-MM-DD" or ""), "note"?} */
export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return deny();
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = String(b?.id ?? "");
  if (!/^\d{1,18}$/.test(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });

  if (b?.status !== undefined) {
    if (!(QUOTE_STATUSES as readonly string[]).includes(String(b.status))) {
      return NextResponse.json({ error: "Bad status" }, { status: 400 });
    }
    await query(`UPDATE quotations SET status = $2 WHERE id = $1`, [id, String(b.status)]);
  }
  if (b?.followUpOn !== undefined) {
    const day = String(b.followUpOn);
    if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: "Bad date" }, { status: 400 });
    await query(`UPDATE quotations SET follow_up_on = $2 WHERE id = $1`, [id, day || null]);
  }
  const note = String(b?.note ?? "").trim().slice(0, 1000);
  if (note) {
    await query(`INSERT INTO quotation_notes (quotation_id, note, created_by) VALUES ($1, $2, $3)`, [
      id,
      note,
      session.username,
    ]);
  }
  return NextResponse.json({ ok: true });
}
