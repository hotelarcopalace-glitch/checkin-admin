import type { Metadata, Viewport } from "next";

// Staff KOT (room and table orders from the staff's phone): /kot is the installable app's start
// page, /kot/<code> one hotel's order page. <code> is one hotel's public code and the staff key
// comes in the "#" part of the link, so the pages themselves carry nothing private.
export const metadata: Metadata = {
  title: "Staff KOT",
  description: "Send a room or table order to the hotel's kitchen",
  manifest: "/kot/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Staff KOT" },
  icons: { icon: "/kot-192.png", apple: "/kot-apple-180.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#1c1710",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function KotLayout({ children }: { children: React.ReactNode }) {
  return children;
}
