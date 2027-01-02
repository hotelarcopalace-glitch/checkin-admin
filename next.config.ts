import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // db/*.sql is read at runtime by the db-setup route, so keep it in the bundle.
  outputFileTracingIncludes: {
    "/api/admin/db-setup": ["./db/**"],
    "/api/quote/[token]": ["./lib/quote-assets/**"],
  },
  // checkin.co.in shows the marketing site; the guest login lives on it as a
  // widget (public/guest-widget.js). Admin-guess URLs go home.
  async rewrites() {
    return [
      { source: "/", destination: "/index.html" },
      // The demo video page (a link the owner sends on WhatsApp).
      { source: "/demo", destination: "/demo.html" },
      { source: "/demo-hindi", destination: "/demo.html" },
      // The guest SMS-notifications view has its own URL; it renders on the same
      // page (the widget opens the SMS view when the path is /sms).
      { source: "/sms", destination: "/index.html" },
      // Magic-link landing (thank-you + notification opt-in) — same page, the
      // widget shows the welcome view when the path is /welcome.
      { source: "/welcome", destination: "/index.html" },
    ];
  },
  // Baseline hardening for everything Next serves (pages, admin, APIs). The same
  // headers are in netlify.toml for the static files the CDN serves directly.
  async headers() {
    const base = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Strict-Transport-Security", value: "max-age=31536000" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
    ];
    return [
      { source: "/:path*", headers: base },
      // Admin and API responses carry private data: never cache, never index.
      {
        source: "/mng-x7k9/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
      // The Aadhaar QR scan page (/s/<code>) is the one page that needs the camera, so it
      // overrides the site-wide "camera=()" above. It is a private pairing link: no cache, no index.
      {
        source: "/s/:path*",
        headers: [
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // Guest self check-in (/g/<code>, lobby QR): the form can scan the guest's own Aadhaar QR,
      // so it needs the camera too. No cache, no index.
      {
        source: "/g/:path*",
        headers: [
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // Staff KOT (/kot the app's start page, /kot/<code> one hotel's order page): the staff key arrives
      // in the "#" part of the link (never sent to us). The camera is for scanning the staff QR
      // inside the app. No cache, no index.
      {
        source: "/kot/:path*",
        headers: [
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // The guest's own page (/r/<code + token>, the link sent at check-in): a private link. No cache, no index,
      // and the address is never handed to another site.
      {
        source: "/r/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // A restaurant table's page (/t/<code + token>, the QR printed for the table): the same rules.
      {
        source: "/t/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // UPI payment request page: the request is in the "#" part of the link (never sent to us).
      // Keep it out of search engines and do not hand the address to other sites.
      // Owner phone app: the hotel's key may arrive in the "#" part of the link (never sent to us).
      {
        source: "/owner",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        source: "/pay",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
  async redirects() {
    return [
      { source: "/admin", destination: "/", permanent: false },
      { source: "/admin/:path*", destination: "/", permanent: false },
      { source: "/login", destination: "/", permanent: false },
    ];
  },
};

export default nextConfig;
