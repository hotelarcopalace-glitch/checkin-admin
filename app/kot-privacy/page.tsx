import type { Metadata } from "next";

// Privacy policy of the Staff KOT app (the Android app in.co.checkin.staffkot and the web app at
// /kot). The Play Store listing links here, so it stays a public, plain page. Every statement
// below describes what the code and the server really do (lib/kot-relay.ts, lib/kot-http.ts,
// components/KotStaffApp.tsx, nginx logs): change the text when one of those changes.
export const metadata: Metadata = {
  title: "Privacy Policy - CHECKIN Staff KOT",
  description: "What the CHECKIN Staff KOT app does with data: no account, no ads, no tracking.",
};

const EFFECTIVE = "20 December 2026";

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="mt-8 text-[19px] font-semibold text-[#1c1710]">{children}</h2>;
}
function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-[15.5px] leading-7 text-[#3d362a]">{children}</p>;
}
function L({ children }: { children: React.ReactNode }) {
  return <ul className="mt-3 list-disc space-y-2 pl-6 text-[15.5px] leading-7 text-[#3d362a]">{children}</ul>;
}

export default function KotPrivacyPage() {
  return (
    <main className="min-h-dvh bg-[#f6f2ea] px-5 py-10">
      <article className="mx-auto max-w-2xl rounded-2xl bg-white px-6 py-8 shadow-sm ring-1 ring-black/5 sm:px-10">
        <p className="text-[12px] font-semibold uppercase tracking-[0.2em] text-[#b07a12]">CHECKIN</p>
        <h1 className="mt-1 text-[28px] font-semibold leading-tight text-[#1c1710]">Staff KOT - Privacy Policy</h1>
        <p className="mt-2 text-sm text-[#7a6f5c]">Effective from {EFFECTIVE}</p>

        <P>
          CHECKIN Staff KOT is a work tool for the staff of hotels and restaurants that use the CHECKIN hotel
          software. A waiter or room-service attendant uses it to send a food order (a KOT, kitchen order ticket)
          for a room or a table to the hotel&apos;s own computer, where the order is saved and printed in the
          kitchen. This policy covers the Android app &quot;Staff KOT&quot; (package in.co.checkin.staffkot) and
          the same app opened in a browser at checkin.co.in/kot. The app is made by Informatic Tools, Jaipur,
          India (&quot;we&quot;).
        </P>

        <H>In short</H>
        <L>
          <li>No account, no sign-up, no password. The app works only after you scan the staff QR code of your hotel.</li>
          <li>No advertising, no analytics and no tracking of any kind.</li>
          <li>The app does not read your location, contacts, files, messages or microphone.</li>
          <li>We do not sell data and we do not use it for anything except passing orders to your hotel.</li>
        </L>

        <H>Camera</H>
        <P>
          The app asks for the camera only when you press &quot;Scan the staff QR&quot;. The camera picture (or a
          photo you take instead) is read on your phone to find the QR code. It is not uploaded, not saved and
          not sent to us or to anyone else. You can refuse the camera and paste the staff link instead.
        </P>

        <H>What is kept on your phone</H>
        <P>To open your hotel without scanning again, the app keeps a few things in the browser storage of your phone:</P>
        <L>
          <li>the code and the staff key of your hotel (from the staff QR);</li>
          <li>the name you picked on the &quot;Who are you?&quot; screen and the outlet you used last;</li>
          <li>
            a short list of the orders you sent recently, so that you can see their KOT numbers and how they stand
            in the kitchen;
          </li>
          <li>whether the delay tone is switched on.</li>
        </L>
        <P>
          This stays on the phone and is not sent to us, except the staff key and your name, which go with each
          request so that the hotel knows the phone and the sender. You remove it by clearing the site data of
          checkin.co.in in your browser (Chrome &gt; Settings &gt; Site settings &gt; All sites &gt; checkin.co.in &gt;
          Clear).
        </P>

        <H>What passes through our server</H>
        <P>
          The phone and the hotel&apos;s computer talk to each other through our server at checkin.co.in. Through
          it the app receives, from your hotel: the hotel&apos;s name, its outlets, menu items and rates, table
          numbers, the names of the waiters, the occupied rooms with the guest&apos;s name and the number of
          guests, and the orders still waiting in the kitchen (table or room, KOT number, time and items). It sends, to your hotel: the orders you enter (room or table, items, quantities, notes), your
          name as the sender, and bill or settlement requests with the amount and the way it was settled (for
          example cash, card, room credit; a cheque or reference number if you type one). Where the hotel has
          switched it on, a bill request can also carry the guest&apos;s mobile number and name that you type;
          they go to the hotel&apos;s computer for that bill and are not saved on the phone. The app does not take
          payments and never asks for card numbers, UPI PINs or bank details.
        </P>
        <P>
          Our server only relays this information. It is held in the server&apos;s memory for a short time (a
          few hours at most, finished order results up to 12 hours) and is lost when the server restarts. It is
          not written to a database, to a disk or to a log file. The lasting record of an order is kept by your
          hotel, in its own CHECKIN software on its own computer.
        </P>

        <H>Server logs</H>
        <P>
          Like every website, our server writes a standard access log: the IP address, the date and time, the
          address of the page or request (it contains the public code of the hotel, never the staff key) and
          the type of browser. These logs are used only to keep the service running and safe, and are deleted
          after 14 days. To stop misuse, the server also counts requests per IP address for a short time; these
          counters are deleted within about a day.
        </P>

        <H>Who the data belongs to</H>
        <P>
          The guest, room, order and staff details shown in the app belong to the hotel you work for. The hotel
          decides who gets the staff QR and can make a new one at any time, which stops all phones that used the
          old one. If you are a guest or a staff member and want to see, correct or delete details a hotel
          holds about you, please ask that hotel; you can also write to us and we will pass the request on.
        </P>

        <H>Sharing</H>
        <P>
          We do not share, sell or rent any of this data. It goes only between the phone and the hotel it
          belongs to. Our server runs at a hosting provider, which stores nothing of the orders because we do
          not store them.
        </P>

        <H>Security</H>
        <P>
          All traffic uses HTTPS. A phone can read or send anything only with the staff key of its hotel; the
          key travels in a request header and not in the page address.
        </P>

        <H>Children</H>
        <P>The app is a work tool for hotel staff. It is not meant for children and is not directed at them.</P>

        <H>Changes</H>
        <P>If this policy changes, the new text is published on this page with a new date.</P>

        <H>Contact</H>
        <P>
          Informatic Tools, 84/354, RHB Pratap Nagar, Sanganer, Jaipur, Rajasthan 302033, India.
          <br />
          Phone: +91-93514-49448 (support), +91-93514-49441.
          <br />
          Website:{" "}
          <a href="https://www.checkin.co.in" className="font-medium text-[#8a5a0c] underline underline-offset-2">
            www.checkin.co.in
          </a>
        </P>
      </article>
    </main>
  );
}
