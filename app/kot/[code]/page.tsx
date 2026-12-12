import KotStaffApp from "@/components/KotStaffApp";

/**
 * Mobile KOT (room and table orders) from the staff's phone: https://checkin.co.in/kot/<CODE>#s=<staff key>.
 * A waiter picks an occupied room and food items and sends the order; the hotel's checkin.exe
 * takes it from /api/kot/<code>/... (lib/kot-relay.ts), saves it as a KOT and prints it in the
 * kitchen. The page itself is components/KotStaffApp.tsx.
 *
 * <code> is public; the staff key is in the "#" part, which never reaches the server.
 */

const CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;

type Props = { params: Promise<{ code: string }> };

export default async function KotPage({ params }: Props) {
  const code = (await params).code.toUpperCase();
  return <KotStaffApp code={CODE_RE.test(code) ? code : ""} />;
}
