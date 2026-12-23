import GuestRoomApp from "@/components/GuestRoomApp";

/**
 * The guest's own page: https://checkin.co.in/r/<CODE><TOKEN> (12 + 8 letters), the link the hotel's
 * checkin.exe sends to the guest's mobile at check-in. <CODE> is the hotel's public Mobile KOT code;
 * <TOKEN> is one stay in one room and works until checkout. The page shows two buttons, Food & Beverages
 * (the hotel's menu; an order becomes a KOT of that room) and Housekeeping (not made yet).
 * The page itself is components/GuestRoomApp.tsx; the relay is lib/kot-relay.ts ("guest side").
 */

const ID_RE = /^[A-HJ-NP-Z2-9]{20}$/;

type Props = { params: Promise<{ id: string }> };

export default async function GuestRoomPage({ params }: Props) {
  const id = (await params).id.toUpperCase();
  const ok = ID_RE.test(id);
  return <GuestRoomApp code={ok ? id.slice(0, 12) : ""} token={ok ? id.slice(12) : ""} />;
}
