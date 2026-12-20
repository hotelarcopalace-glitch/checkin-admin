import { KotAppHome } from "@/components/KotAppStart";

/**
 * Staff KOT app: the page the home-screen icon opens (start_url of public/kot/manifest.webmanifest).
 * A phone that already works for a hotel is sent to /kot/<code>; otherwise it asks for the staff QR.
 * Nothing private is on this page: the hotel code and the staff key live only in the phone.
 */
export default function KotHomePage() {
  return <KotAppHome />;
}
