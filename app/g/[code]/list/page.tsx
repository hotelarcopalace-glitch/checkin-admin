import GuestListUpload from "@/components/GuestListUpload";
import GuestLinkInvalid from "@/components/GuestLinkInvalid";
import { GUEST_CODE_RE, cleanHotelName } from "@/lib/guest-fields";

/**
 * Group rooming list: https://checkin.co.in/g/<code>/list?h=<hotel name>. Hotel staff or a
 * tour operator give a whole group's list (an .xlsx or .csv file, or rows pasted from Excel);
 * it is read in the browser, shown for checking and posted to /api/gci/<code> as guests
 * (src "list"), where the hotel's checkin.exe fetches them. The page itself is
 * components/GuestListUpload.tsx.
 */

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ h?: string | string[] }> };

export const metadata = { title: "Group rooming list" };

export default async function GuestListPage({ params, searchParams }: Props) {
  const code = (await params).code.toUpperCase();
  if (!GUEST_CODE_RE.test(code)) return <GuestLinkInvalid />;
  return <GuestListUpload code={code} hotel={cleanHotelName((await searchParams).h)} />;
}
