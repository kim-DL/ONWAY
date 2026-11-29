import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import sharp from "sharp";

const projectRoot = process.cwd();
const iconDirectory = join(projectRoot, "public", "icons");
const brandDirectory = join(projectRoot, "public", "brand");
const sourceLogoPath = join(projectRoot, "assets", "brand", "onnuri-food-logo-original.png");
const browserIconPath = join(projectRoot, "src", "app", "icon.png");

await Promise.all([
  mkdir(iconDirectory, { recursive: true }),
  mkdir(brandDirectory, { recursive: true }),
]);

// The supplied artwork has a transparent outer canvas and a few edge pixels,
// so an explicit, inspected crop preserves the company mark without resampling
// those artifacts into the small app-icon variants.
const COMPANY_LOGO_BOUNDS = { left: 28, top: 135, width: 1718, height: 638 };
const brandMark = await sharp(sourceLogoPath)
  .extract(COMPANY_LOGO_BOUNDS)
  .resize({ width: 1200, withoutEnlargement: true, kernel: sharp.kernel.lanczos3 })
  .png({ compressionLevel: 9, adaptiveFiltering: true })
  .toBuffer();

await writeFile(join(brandDirectory, "onnuri-food-logo.png"), brandMark);

// The company signature used in the workspace header stays transparent.
await sharp(brandMark)
  .resize({ width: 576, withoutEnlargement: true })
  .webp({ quality: 90, alphaQuality: 100, effort: 6 })
  .toFile(join(brandDirectory, "onnuri-food-logo-auth.webp"));

// Android selects the OS splash from the installation icons, before the page
// can play video. Derive all of those icons from the same reviewed film frame.
const background = "#f6fafd";
const filmMark = await sharp(join(brandDirectory, "onway-motion-v1.1.webp"))
  .trim({ background, threshold: 12 }).png().toBuffer();

async function iconBuffer(size, logoScale) {
  const logo = await sharp(filmMark)
    .resize({ width: Math.round(size * logoScale), kernel: sharp.kernel.lanczos3 })
    .png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background } })
    .composite([{ input: logo, gravity: "center" }])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

async function writeIcon(filename, size, logoScale) {
  await writeFile(join(iconDirectory, filename), await iconBuffer(size, logoScale));
}

async function writeFavicon() {
  const png = await iconBuffer(32, 0.96);
  const icoHeader = Buffer.alloc(22);
  icoHeader.writeUInt16LE(0, 0);
  icoHeader.writeUInt16LE(1, 2);
  icoHeader.writeUInt16LE(1, 4);
  icoHeader.writeUInt8(32, 6);
  icoHeader.writeUInt8(32, 7);
  icoHeader.writeUInt16LE(1, 10);
  icoHeader.writeUInt16LE(32, 12);
  icoHeader.writeUInt32LE(png.length, 14);
  icoHeader.writeUInt32LE(icoHeader.length, 18);
  await writeFile(join(projectRoot, "public", "favicon.ico"), Buffer.concat([icoHeader, png]));
}

await Promise.all([
  writeIcon("onway-motion-v1.1-192.png", 192, 0.96),
  writeIcon("onway-motion-v1.1-512.png", 512, 0.96),
  // Allow a 40%-radius safe circle for Android launcher masks.
  writeIcon("onway-motion-v1.1-maskable-512.png", 512, 0.76),
  writeIcon("onway-motion-v1.1-apple-180.png", 180, 0.96),
  iconBuffer(64, 0.96).then((buffer) => writeFile(browserIconPath, buffer)),
  writeFavicon(),
]);

console.log("Generated PWA icons from the v1.1 launch film.");
