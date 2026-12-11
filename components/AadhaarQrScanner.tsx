"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { aadhaarToGuest, looksLikeAadhaarQr, parseAadhaarQr, type AadhaarGuest } from "@/lib/aadhaar-parse";
import { decodePhoto, decodeRegion, loadZx } from "@/lib/qr-decode-client";

/**
 * Full-screen "Scan Aadhaar QR" box of the guest self check-in form (/g/<code>). The guest
 * points their own phone at the QR on their own Aadhaar card; the card's details are read here
 * in the browser (lib/aadhaar-parse.ts) and handed to the form. Nothing is sent or kept by
 * this box: no picture and no QR text leaves the phone.
 *
 * Much simpler than the reception's scan page (app/s/[code]/page.tsx): live back camera at the
 * highest resolution the phone gives, the centre square of each frame decoded, and "Take a
 * photo instead" (the phone's own camera app, full resolution) for cards the live view cannot
 * resolve.
 */

type Status = "starting" | "scanning" | "nocamera" | "reading" | "notaadhaar" | "unreadable" | "notfound" | "error";

const BANNER: Record<Status, { cls: string; text: string }> = {
  starting: { cls: "bg-slate-600", text: "Opening the camera ..." },
  scanning: { cls: "bg-indigo-600", text: "Hold the Aadhaar QR code inside the square, large and sharp" },
  nocamera: { cls: "bg-amber-700", text: "The camera did not open. Press \"Take a photo instead\" below." },
  reading: { cls: "bg-amber-700", text: "Reading the photo ..." },
  notaadhaar: { cls: "bg-red-700", text: "This is not an Aadhaar QR code. Scan the QR printed on the Aadhaar card." },
  unreadable: { cls: "bg-red-700", text: "This Aadhaar QR could not be read here. Please type the details instead." },
  notfound: { cls: "bg-red-700", text: "No QR code found in the photo. Take it again: close, sharp and straight." },
  error: { cls: "bg-red-700", text: "The photo could not be read. Please take it again." },
};

export default function AadhaarQrScanner({
  title,
  onResult,
  onClose,
}: {
  title: string;
  onResult: (g: AadhaarGuest) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const busyRef = useRef(false);
  const doneRef = useRef(false);
  const resultRef = useRef(onResult);
  useEffect(() => {
    resultRef.current = onResult;
  }, [onResult]);
  const [status, setStatus] = useState<Status>("starting");
  // Zoom the phone camera offers (null = none): the QR on a card is small and the camera
  // cannot focus very close, so zooming is how the code gets enough pixels.
  const [zoom, setZoom] = useState<{ min: number; max: number; value: number } | null>(null);

  /** A QR was read: is it an Aadhaar card, and can its fields be read? Returns true when done. */
  const handleText = useCallback(async (raw: string): Promise<boolean> => {
    if (doneRef.current) return true;
    const text = raw.trim();
    if (!looksLikeAadhaarQr(text)) {
      setStatus("notaadhaar");
      return false;
    }
    const rec = await parseAadhaarQr(text).catch(() => null);
    if (!rec) {
      setStatus("unreadable");
      return false;
    }
    doneRef.current = true;
    if (navigator.vibrate) navigator.vibrate(120);
    resultRef.current(aadhaarToGuest(rec));
    return true;
  }, []);

  // Live camera scanning.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let frame = 0;
    let quietUntil = 0; // a "not an Aadhaar QR" message stays up for a moment
    const canvas = document.createElement("canvas");

    const tick = async () => {
      if (stopped || doneRef.current) return;
      if (!busyRef.current && video.readyState >= 2 && video.videoWidth > 0 && Date.now() >= quietUntil) {
        busyRef.current = true;
        try {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const side = Math.min(vw, vh);
          let text: string | null;
          if (frame++ % 2 === 0) {
            // the whole centre square, shrunk to at most 1600 px: fast, enough for an easy code
            text = await decodeRegion(canvas, video, (vw - side) / 2, (vh - side) / 2, side, Math.min(side, 1600));
          } else {
            // the middle 60% at the camera's own resolution (enlarged if that is small)
            const part = Math.round(side * 0.6);
            text = await decodeRegion(canvas, video, (vw - part) / 2, (vh - part) / 2, part, Math.max(part, Math.min(part * 2, 1400)));
          }
          if (text && !stopped) {
            const ok = await handleText(text);
            if (!ok) {
              quietUntil = Date.now() + 2500;
              setTimeout(() => {
                if (!stopped && !doneRef.current) setStatus((s) => (s === "notaadhaar" || s === "unreadable" ? "scanning" : s));
              }, 2500);
            }
          }
        } catch {
          /* a failed frame is normal: try the next one */
        } finally {
          busyRef.current = false;
        }
      }
      if (!stopped && !doneRef.current) timer = setTimeout(tick, 220);
    };

    (async () => {
      try {
        void loadZx().catch(() => {}); // start loading the decoder while the camera opens
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera API");
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } },
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        trackRef.current = track;
        // Continuous autofocus and zoom where the phone offers them (not in every browser's types).
        const caps = (track.getCapabilities?.() ?? {}) as { focusMode?: string[]; zoom?: { min: number; max: number } };
        if (caps.focusMode?.includes("continuous")) {
          track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
        }
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          // Start at 2x where the phone allows it: the QR on a card is small.
          const value = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 2));
          track.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] }).catch(() => {});
          setZoom({ min: caps.zoom.min, max: caps.zoom.max, value });
        }
        video.srcObject = stream;
        await video.play();
        if (stopped) return;
        setStatus("scanning");
        timer = setTimeout(tick, 250);
      } catch {
        if (!stopped) setStatus("nocamera");
      }
    })();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      trackRef.current = null;
      video.srcObject = null;
    };
  }, [handleText]);

  // The page behind must not scroll while the box is open; Esc closes it.
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = old;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  /** "Take a photo instead": a full-resolution picture from the phone's own camera app. */
  const onPhoto = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      busyRef.current = true; // the live loop waits meanwhile
      setStatus("reading");
      try {
        const text = await decodePhoto(file);
        if (!text) setStatus("notfound");
        else await handleText(text);
      } catch {
        setStatus("error");
      } finally {
        busyRef.current = false;
      }
    },
    [handleText]
  );

  const changeZoom = useCallback(
    async (delta: number) => {
      const track = trackRef.current;
      if (!track || !zoom) return;
      const value = Math.min(zoom.max, Math.max(zoom.min, Math.round((zoom.value + delta) * 10) / 10));
      try {
        await track.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] });
        setZoom({ ...zoom, value });
      } catch {
        /* zoom not available after all */
      }
    },
    [zoom]
  );

  const banner = BANNER[status];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Scan Aadhaar QR"
      className="fixed inset-0 z-50 flex flex-col items-center gap-3 overflow-y-auto bg-slate-950 p-4 text-white"
    >
      <div className="flex w-full max-w-md items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Scan Aadhaar QR</h2>
          <p className="text-xs text-slate-300">{title}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-500 px-4 py-2 text-sm font-semibold">
          Cancel
        </button>
      </div>

      <div role="status" className={`w-full max-w-md rounded-xl px-4 py-3 text-center text-base font-semibold leading-snug ${banner.cls}`}>
        {banner.text}
      </div>

      <div className="relative aspect-square w-full max-w-md overflow-hidden rounded-xl bg-black">
        <video ref={videoRef} muted playsInline className="block h-full w-full object-cover" />
        {/* guide: the part of the picture that is decoded is the centre square */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-[12%] rounded-2xl border-[3px] border-white/85"
          style={{ boxShadow: "0 0 0 2000px rgba(0,0,0,0.25)" }}
        />
      </div>

      {zoom && (
        <div className="flex w-full max-w-md items-center gap-3">
          <button type="button" onClick={() => void changeZoom(-0.5)} className="rounded-lg bg-slate-700 px-4 py-3 text-sm font-semibold">
            Zoom &minus;
          </button>
          <div className="flex-1 text-center text-sm">Zoom {zoom.value.toFixed(1)}x</div>
          <button type="button" onClick={() => void changeZoom(0.5)} className="rounded-lg bg-slate-700 px-4 py-3 text-sm font-semibold">
            Zoom +
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        className="w-full max-w-md rounded-xl bg-indigo-600 px-4 py-3.5 text-base font-semibold active:bg-indigo-700"
      >
        Take a photo instead
      </button>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={(e) => void onPhoto(e)} className="hidden" />

      <p className="max-w-md text-center text-xs leading-relaxed text-slate-300">
        Hold the phone about 12-15 cm from the card so the QR code nearly fills the square, with no glare on it.
        If it does not read, press &quot;Take a photo instead&quot; and photograph the QR code from close up. The
        picture stays on your phone: it only fills the form, which you can check and correct before sending.
      </p>
    </div>
  );
}
