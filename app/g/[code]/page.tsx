import GuestSelfForm from "@/components/GuestSelfForm";
import GuestLinkInvalid from "@/components/GuestLinkInvalid";
import { GUEST_CODE_RE, cleanHotelName } from "@/lib/guest-fields";

/**
 * Guest self check-in: the page a guest's phone opens from the hotel's lobby QR,
 * https://checkin.co.in/g/<code>?h=<hotel name>. The guest fills in everybody of their party
 * (and can scan their own Aadhaar QR to fill a guest); the hotel's checkin.exe fetches the
 * details from /api/gci/<code> (lib/guest-relay.ts). The form itself is
 * components/GuestSelfForm.tsx.
 *
 * <code> is public (it is printed). The hotel's name comes from the link and is only shown as
 * text.
 */

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ h?: string | string[] }> };

export default async function GuestCheckinPage({ params, searchParams }: Props) {
  const code = (await params).code.toUpperCase();
  if (!GUEST_CODE_RE.test(code)) return <GuestLinkInvalid />;
  return <GuestSelfForm code={code} hotel={cleanHotelName((await searchParams).h)} />;
}
