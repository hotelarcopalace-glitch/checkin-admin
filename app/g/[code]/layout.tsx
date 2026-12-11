import type { Metadata, Viewport } from "next";

// Guest self check-in (the hotel's lobby QR): /g/<code>, /g/<code>/list, /g/<code>/qr.
// <code> is one hotel's public code; the pages are not for search engines.
export const metadata: Metadata = {
  title: "Guest Check-in",
  description: "Fill in your details for the hotel's guest register",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function GuestCheckinLayout({ children }: { children: React.ReactNode }) {
  return children;
}
