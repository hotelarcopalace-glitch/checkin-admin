import type { Metadata, Viewport } from "next";

// The guest's own page (/r/<code + token>): the hotel's menu and room orders. A private link: never indexed.
export const metadata: Metadata = {
  title: "Guest services",
  description: "Order food to your room",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#ef9f27",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function GuestRoomLayout({ children }: { children: React.ReactNode }) {
  return children;
}
