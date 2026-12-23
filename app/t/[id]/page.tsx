import GuestRoomApp from "@/components/GuestRoomApp";

/**
 * A restaurant table's page: https://checkin.co.in/t/<CODE><TOKEN> (12 + 8 letters), the QR the hotel prints for
 * each table (checkin.exe, Guest link > Print the table QR codes). The guest sees that outlet's menu and asks for an
 * order; a waiter confirms it on the Staff KOT app before it becomes the table's KOT.
 * The page itself is components/GuestRoomApp.tsx (kind "table"); the relay is lib/kot-relay.ts ("a table's guest").
 */

const ID_RE = /^[A-HJ-NP-Z2-9]{20}$/;

type Props = { params: Promise<{ id: string }> };

export default async function GuestTablePage({ params }: Props) {
  const id = (await params).id.toUpperCase();
  const ok = ID_RE.test(id);
  return <GuestRoomApp kind="table" code={ok ? id.slice(0, 12) : ""} token={ok ? id.slice(12) : ""} />;
}
