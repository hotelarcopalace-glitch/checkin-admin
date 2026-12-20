"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { decodePhoto, decodeRegion, loadZx } from "@/lib/qr-decode-client";

/**
 * Full-screen "Scan the staff QR" box of the Staff KOT app (components/KotAppStart.tsx). The waiter
 * points the phone at the QR that CHECKIN shows on the hotel computer (Alt+I > Mobile KOT > QR).
 * The QR is read here in the browser and its text is handed to `onText`, which answers "" when it
 * took it or a message when it is not a Mobile KOT code. No picture leaves the phone.
 *
 * The camera loop is the one of components/AadhaarQrScanner.tsx without the zoom (a QR on a
 * screen is large).
 */

type Status = "starting" | "scanning" | "nocamera" | "reading" | "notfound" | "error" | "wrong";

export default function KotQrScanner({ onText, onClose }: { onText: (text: string) => string; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const doneRef = useRef(false);
  const textRef = useRef(onText);
  useEffect(() => {
    textRef.current = onText;
  }, [onText]);
  const [status, setStatus] = useState<Status>("starting");
  const [wrong, setWrong] = useState("");

  /** A QR was read. Returns true when it was the staff QR. */
  const handleText = useCallback((raw: string): boolean => {
    if (doneRef.current) return true;
    const msg = textRef.current(raw.trim());
    if (msg) {
      setWrong(msg);
      setStatus("wrong");
      return false;
    }
    doneRef.current = true;
    if (navigator.vibrate) navigator.vibrate(120);
    return true;
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let quietUntil = 0; // a "not the staff QR" message stays up for a moment
    const canvas = document.createElement("canvas");

    const tick = async () => {
      if (stopped || doneRef.current) return;
      if (!busyRef.current && video.readyState >= 2 && video.videoWidth > 0 && Date.now() >= quietUntil) {
        busyRef.current = true;
        try {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const side = Math.min(vw, vh);
          const text = await decodeRegion(canvas, video, (vw - side) / 2, (vh - side) / 2, side, Math.min(side, 1200));
          if (text && !stopped && !handleText(text)) {
            quietUntil = Date.now() + 2500;
            setTimeout(() => {
              if (!stopped && !doneRef.current) setStatus((s) => (s === "wrong" ? "scanning" : s));
            }, 2500);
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
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        const caps = (track.getCapabilities?.() ?? {}) as { focusMode?: string[] };
        if (caps.focusMode?.includes("continuous")) {
          track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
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

  /** "Take a photo instead": a picture from the phone's own camera app. */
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
        else handleText(text);
      } catch {
        setStatus("error");
      } finally {
        busyRef.current = false;
      }
    },
    [handleText]
  );

  const banner: { cls: string; text: string } =
    status === "starting"
      ? { cls: "bg-[#5f5544]", text: "Opening the camera ..." }
      : status === "scanning"
        ? { cls: "bg-[#b07410]", text: "Hold the staff QR on the hotel computer inside the square" }
        : status === "nocamera"
          ? { cls: "bg-[#8c2f1f]", text: 'The camera did not open. Allow the camera for this app, or press "Take a photo instead".' }
          : status === "reading"
            ? { cls: "bg-[#5f5544]", text: "Reading the photo ..." }
            : status === "notfound"
              ? { cls: "bg-[#8c2f1f]", text: "No QR code found in the photo. Take it again: close, sharp and straight." }
              : status === "error"
                ? { cls: "bg-[#8c2f1f]", text: "The photo could not be read. Please take it again." }
                : { cls: "bg-[#8c2f1f]", text: wrong };

  return (
    <div role="dialog" aria-modal="true" aria-label="Scan the staff QR" className="fixed inset-0 z-50 flex flex-col items-center gap-3 overflow-y-auto bg-[#15110b] p-4 pt-[calc(env(safe-area-inset-top)+16px)] text-white">
      <div className="flex w-full max-w-md items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Scan the staff QR</h2>
        <button type="button" onClick={onClose} className="rounded-lg border border-white/40 px-4 py-2 text-sm font-semibold">
          Cancel
        </button>
      </div>

      <div role="status" className={`w-full max-w-md rounded-xl px-4 py-3 text-center text-base font-semibold leading-snug ${banner.cls}`}>
        {banner.text}
      </div>

      <div className="relative aspect-square w-full max-w-md overflow-hidden rounded-xl bg-black">
        <video ref={videoRef} muted playsInline className="block h-full w-full object-cover" />
        <div aria-hidden className="pointer-events-none absolute inset-[10%] rounded-2xl border-[3px] border-white/85" style={{ boxShadow: "0 0 0 2000px rgba(0,0,0,0.25)" }} />
      </div>

      <button type="button" onClick={() => fileRef.current?.click()} className="w-full max-w-md rounded-xl bg-[#ef9f27] px-4 py-3.5 text-base font-semibold text-[#1c1710] active:bg-[#d98c1a]">
        Take a photo instead
      </button>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={(e) => void onPhoto(e)} className="hidden" />

      <p className="max-w-md text-center text-xs leading-relaxed text-white/70">
        On the hotel computer: CHECKIN &gt; Alt+I &gt; Mobile KOT &gt; QR. The picture stays on this phone.
      </p>
    </div>
  );
}
