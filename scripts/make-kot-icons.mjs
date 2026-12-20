// One-time: draws the home-screen icons of the Staff KOT app (public/kot-*.png).
// Run by hand (node scripts/make-kot-icons.mjs) when the design changes; the PNGs are committed.
// The ring and the letters sit inside the middle 80%, so the same picture works as a "maskable" icon.
import sharp from "sharp";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3a2c18"/>
      <stop offset="1" stop-color="#15110b"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#g)"/>
  <circle cx="256" cy="256" r="188" fill="none" stroke="#e39a1b" stroke-width="12"/>
  <text x="256" y="278" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-weight="700" font-size="132" fill="#f3cf87">KOT</text>
  <text x="256" y="338" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="34" letter-spacing="10" fill="#e39a1b">STAFF</text>
</svg>`;

for (const [name, size] of [["kot-512.png", 512], ["kot-192.png", 192], ["kot-apple-180.png", 180]]) {
  await sharp(Buffer.from(svg)).resize(size, size).flatten({ background: "#15110b" }).png().toFile(new URL(`../public/${name}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  console.log("made", name);
}
