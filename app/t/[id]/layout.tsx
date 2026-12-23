import type { Metadata, Viewport } from "next";

// A restaurant table's page (/t/<code + token>, the QR on the table): the menu and an order for the waiter. Never indexed.
export const metadata: Metadata = {
  title: "Menu",
  description: "See the menu and order from your table",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#ef9f27",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function GuestTableLayout({ children }: { children: React.ReactNode }) {
  return children;
}
