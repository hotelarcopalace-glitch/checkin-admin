"use client";

import { useEffect, useState } from "react";

/**
 * The lobby standee (/g/<code>/qr?h=<hotel name>): one A4 portrait page with a big QR code of
 * the hotel's guest check-in link, https://<this site>/g/<code>?h=<hotel name>, to print and
 * stand at the reception. The QR is made in the browser with the writer half of zxing-wasm
 * (public/zxing/zxing_writer.wasm, copied by scripts/copy-zxing.mjs), as on /pay.
 *
 * <code> is the hotel's public code: it only lets a guest SEND details, never read any.
 */

const WASM_URL = "/zxing/zxing_writer.wasm";

const STEPS: [string, string][] = [
  ["Scan this QR code with your phone camera", "अपने फोन के कैमरे से यह QR कोड स्कैन करें"],
  ["Fill in the details of every guest with you", "अपनी और साथ आए सभी लोगों की जानकारी भरें"],
  ["Press Send, then tell the reception your name", "Send दबाएँ और रिसेप्शन पर अपना नाम बताएँ"],
];

export default function GuestQrStandee({ code, hotel }: { code: string; hotel: string }) {
  const [link, setLink] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    const url = `${window.location.origin}/g/${code}${hotel ? `?h=${encodeURIComponent(hotel)}` : ""}`;
    setLink(url);
    setFailed(false);
    (async () => {
      try {
        const zx = await import("zxing-wasm/writer");
        zx.prepareZXingModule({
          overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? WASM_URL : prefix + path) },
        });
        // scale 16: about 700 px for this link, sharp on paper at 10 cm
        const out = await zx.writeBarcode(url, { format: "QRCode", ecLevel: "M", scale: 16, withQuietZones: true });
        if (!out.image) throw new Error(out.error || "no image");
        if (gone) return;
        made = URL.createObjectURL(out.image);
        setQr(made);
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [code, hotel, again]);

  const letters = Array.from(hotel).length;
  const nameSize = letters <= 22 ? "text-4xl sm:text-5xl" : letters <= 40 ? "text-3xl sm:text-4xl" : "text-2xl sm:text-3xl";

  return (
    <main className="mx-auto max-w-3xl p-4 print:max-w-none print:p-0">
      {/* A4 portrait; the browser's own header / footer lines are best switched off in the print box */}
      <style>{`
        @page { size: A4 portrait; margin: 12mm; }
        @media print {
          html, body { background: #fff !important; }
          .standee { box-shadow: none !important; border: none !important; min-height: 262mm; break-inside: avoid; }
        }
      `}</style>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden">
        <p className="text-sm text-slate-600">
          Print this page on A4 paper and keep it at the reception. Guests scan it with their own phone and fill in
          their details; you receive them in CHECKIN.
        </p>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={!qr}
          className="rounded-lg bg-indigo-600 px-6 py-2.5 text-base font-semibold text-white active:bg-indigo-700 disabled:opacity-60"
        >
          Print
        </button>
      </div>

      <section className="standee flex flex-col items-center rounded-2xl border border-slate-200 bg-white px-8 py-10 text-center text-slate-900 shadow-sm print:px-2 print:py-2">
        {/* a long name gets smaller letters, so the page stays one sheet */}
        <h1 className={`max-w-full break-words font-bold leading-tight ${nameSize}`}>{hotel || "Welcome"}</h1>
        <p className="mt-5 text-3xl font-semibold text-indigo-700 sm:text-4xl">Scan to check in</p>
        <p lang="hi" className="mt-2 text-xl font-medium text-slate-700 sm:text-2xl">
          अपने फोन से स्कैन करके अपनी जानकारी भरें
        </p>

        <div className="mt-6 flex aspect-square w-full max-w-[105mm] items-center justify-center rounded-2xl border-4 border-slate-900 bg-white p-3">
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr} alt="QR code of the guest check-in page" className="h-full w-full" style={{ imageRendering: "pixelated" }} />
          ) : failed ? (
            <button type="button" onClick={() => setAgain((n) => n + 1)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 print:hidden">
              QR code failed - try again
            </button>
          ) : (
            <span className="text-sm text-slate-500">Making the QR code ...</span>
          )}
        </div>

        <ol className="mt-6 w-full max-w-xl space-y-3 text-left">
          {STEPS.map(([en, hi], i) => (
            <li key={i} className="flex items-start gap-4">
              <span className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-indigo-600 text-xl font-bold text-white print:border-2 print:border-slate-900 print:bg-white print:text-slate-900">
                {i + 1}
              </span>
              <span>
                <span className="block text-xl font-semibold leading-snug">{en}</span>
                <span lang="hi" className="block text-base text-slate-600">
                  {hi}
                </span>
              </span>
            </li>
          ))}
        </ol>

        <p className="mt-6 text-sm text-slate-600">
          Keep your ID card ready (Aadhaar, driving licence, voter ID or passport). An Aadhaar card&apos;s QR code can fill
          the form for you.
        </p>
        <p className="mt-auto break-all pt-6 font-mono text-[11px] text-slate-400">{link}</p>
      </section>
    </main>
  );
}
