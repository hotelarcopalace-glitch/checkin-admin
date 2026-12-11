/**
 * QR reading in the browser for the guest self check-in form (/g/<code>): the small helpers of
 * the reception's scan page (app/s/[code]/page.tsx), copied here so that page stays untouched.
 *
 * Decoders, in this order: the phone's own BarcodeDetector where the browser has one (Android
 * Chrome), then zxing-wasm (ZXing-C++; its .wasm is served by us from /zxing/, see
 * scripts/copy-zxing.mjs). On a taken photo only, lib/qr-rescue.ts gives an over-inked print
 * (locally re-printed PVC Aadhaar cards) a second chance. Do not swap ZXing for `qr-scanner`:
 * it could not read real Aadhaar cards (see CLAUDE.md, "Aadhaar QR relay").
 *
 * Browser only (canvas, ImageData). Nothing here sends or keeps anything.
 */

import { RESCUE_KINDS, rescueImage } from "@/lib/qr-rescue";

const WASM_URL = "/zxing/zxing_reader.wasm";

type ZX = typeof import("zxing-wasm/reader");

/** The browser's built-in barcode reader (not in TypeScript's DOM types). */
type Detector = { detect(src: CanvasImageSource): Promise<Array<{ rawValue?: string }>> };
type DetectorCtor = { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };

let zxPromise: Promise<ZX> | null = null;
let nativePromise: Promise<Detector | null> | null = null;

/** Loads the decoder once. Call it early (when the camera opens) so it is ready in time. */
export function loadZx(): Promise<ZX> {
  if (!zxPromise) {
    zxPromise = import("zxing-wasm/reader").then((zx) => {
      zx.prepareZXingModule({
        overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? WASM_URL : prefix + path) },
      });
      return zx;
    });
    zxPromise.catch(() => {
      zxPromise = null; // a failed download: try again next time
    });
  }
  return zxPromise;
}

/** The browser's own QR reader, or null where there is none (iPhone, desktop Windows). */
function getNative(): Promise<Detector | null> {
  if (!nativePromise) {
    nativePromise = (async () => {
      try {
        const BD = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
        if (!BD) return null;
        const formats = BD.getSupportedFormats ? await BD.getSupportedFormats() : ["qr_code"];
        return formats.includes("qr_code") ? new BD({ formats: ["qr_code"] }) : null;
      } catch {
        return null;
      }
    })();
  }
  return nativePromise;
}

async function decodeZx(image: ImageData): Promise<string | null> {
  const zx = await loadZx();
  const res = await zx.readBarcodes(image, {
    formats: ["QRCode"],
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    maxNumberOfSymbols: 1,
  });
  return res[0]?.text || null;
}

/** Thinner-black copies of the picture, each through ZXing. Slow: about a second per 1600 px. */
async function decodeRescue(image: ImageData): Promise<string | null> {
  for (const kind of RESCUE_KINDS) {
    const px = rescueImage(image, kind);
    const text = await decodeZx(new ImageData(px.data, px.width, px.height));
    if (text) return text;
  }
  return null;
}

/** Reads the QR in a canvas: the phone's reader first, then ZXing on the same pixels. */
export async function decodeCanvas(canvas: HTMLCanvasElement): Promise<string | null> {
  const det = await getNative();
  if (det) {
    try {
      const t = (await det.detect(canvas)).find((f) => f.rawValue)?.rawValue;
      if (t) return t;
    } catch {
      /* the built-in reader failed on this picture: ZXing below */
    }
  }
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  return decodeZx(g.getImageData(0, 0, canvas.width, canvas.height));
}

/**
 * Draws a square part of a video frame (or picture) into the canvas, `out` pixels wide, and
 * reads it. The live view decodes the centre square, where the guide frame is.
 */
export async function decodeRegion(
  canvas: HTMLCanvasElement,
  src: CanvasImageSource,
  sx: number,
  sy: number,
  side: number,
  out: number
): Promise<string | null> {
  canvas.width = out;
  canvas.height = out;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(src, sx, sy, side, side, 0, 0, out, out);
  return decodeCanvas(canvas);
}

/**
 * "Take a photo" path: a full-resolution picture from the phone's own camera app. Normal read
 * first; then the over-inked copies at the picture's own size, halved and enlarged (the
 * one-pixel thinning needs several pixels per module). Returns the QR text or null.
 */
export async function decodePhoto(file: Blob): Promise<string | null> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 3200 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("canvas");
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  let text = await decodeCanvas(canvas);
  if (text) return text;
  const big = document.createElement("canvas");
  for (const k of [1, 0.5, 1.5, 2, 3]) {
    const w = Math.round(canvas.width * k);
    const h = Math.round(canvas.height * k);
    if (k > 1 && Math.max(w, h) > 4500) continue;
    if (k < 1 && Math.max(w, h) < 1200) continue;
    big.width = w;
    big.height = h;
    const bg = big.getContext("2d", { willReadFrequently: true });
    if (!bg) break;
    bg.imageSmoothingEnabled = true;
    bg.imageSmoothingQuality = "high";
    bg.drawImage(canvas, 0, 0, w, h);
    text = await decodeRescue(bg.getImageData(0, 0, w, h));
    if (text) return text;
  }
  return null;
}
