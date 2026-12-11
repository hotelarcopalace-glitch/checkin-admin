import GuestQrStandee from "@/components/GuestQrStandee";
import GuestLinkInvalid from "@/components/GuestLinkInvalid";
import { GUEST_CODE_RE, cleanHotelName } from "@/lib/guest-fields";

/**
 * The lobby standee: https://checkin.co.in/g/<code>/qr?h=<hotel name>, an A4 portrait page with
 * a big QR code of the hotel's guest check-in link, to print and stand at the reception. The
 * page itself is components/GuestQrStandee.tsx.
 */

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ h?: string | string[] }> };

export const metadata = { title: "Guest check-in QR" };

export default async function GuestQrPage({ params, searchParams }: Props) {
  const code = (await params).code.toUpperCase();
  if (!GUEST_CODE_RE.test(code)) return <GuestLinkInvalid />;
  return <GuestQrStandee code={code} hotel={cleanHotelName((await searchParams).h)} />;
}
