import { join } from "node:path";
import { readFile } from "node:fs/promises";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import manifest from "@/app/manifest";
import { isPublicAssetPath } from "@/features/pwa/cache-policy";

async function inspectMark(filename: string, directory = join(process.cwd(), "public", "icons")) {
  const { data, info } = await sharp(join(directory, filename))
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let maximumRadius = 0;
  let minX = info.width;
  let maxX = 0;
  let opaque = true;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * 4;
      const red = data[offset]!;
      const green = data[offset + 1]!;
      const blue = data[offset + 2]!;
      opaque &&= data[offset + 3] === 255;
      // The retained company mark is saturated; the full-bleed surface is not.
      if (Math.max(red, green, blue) - Math.min(red, green, blue) < 80) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      maximumRadius = Math.max(maximumRadius, Math.hypot(x + .5 - info.width / 2, y + .5 - info.height / 2));
    }
  }
  return { width: info.width, height: info.height, maximumRadius, markWidth: maxX - minX + 1, opaque };
}

describe("production company icons", () => {
  it("keeps the transparent workspace signature lightweight and available offline", async () => {
    const asset = "/brand/onnuri-food-logo-auth.webp";
    expect(isPublicAssetPath(asset)).toBe(true);
    const bytes = await readFile(join(process.cwd(), "public", asset));
    const metadata = await sharp(bytes).metadata();
    expect(metadata.width).toBe(576);
    expect(metadata.height).toBe(214);
    expect(metadata.hasAlpha).toBe(true);
    expect(metadata.size).toBeLessThan(32 * 1024);
    const alpha = await sharp(bytes).extractChannel("alpha").raw().toBuffer();
    const originalAlpha = await sharp(join(process.cwd(), "public/brand/onnuri-food-logo.png"))
      .resize({ width: 576, withoutEnlargement: true }).extractChannel("alpha").raw().toBuffer();
    expect(alpha.equals(originalAlpha)).toBe(true);
  });

  it("publishes versioned, correctly sized, opaque icons in the offline allowlist", async () => {
    for (const icon of manifest().icons ?? []) {
      expect(icon.src).toContain("onway-motion-v1.1-");
      expect(isPublicAssetPath(icon.src)).toBe(true);
      const pixels = await inspectMark(icon.src.split("/").at(-1)!);
      expect(`${pixels.width}x${pixels.height}`).toBe(icon.sizes);
      expect(pixels.opaque).toBe(true);
    }
  });

  it("keeps the Android mark legible and inside the maskable safe circle", async () => {
    const current = await inspectMark("onway-motion-v1.1-maskable-512.png");
    expect(current.markWidth).toBeGreaterThan(current.width * .72);
    expect(current.maximumRadius).toBeLessThanOrEqual(current.width * .4);
  });

  it("uses the available canvas for the standard and Apple touch icons", async () => {
    for (const filename of ["onway-motion-v1.1-512.png", "onway-motion-v1.1-apple-180.png"]) {
      const icon = await inspectMark(filename);
      expect(icon.markWidth / icon.width).toBeGreaterThan(.93);
    }
  });

  it("uses the approved film artwork and background for every install icon", async () => {
    const normalizedMark = (path: string) => sharp(join(process.cwd(), "public", path))
      .trim({ background: "#f6fafd", threshold: 12 }).resize(96, 36, { fit: "fill" }).removeAlpha().raw().toBuffer();
    const reference = await normalizedMark("/brand/onway-motion-v1.1.webp");
    const paths = [...(manifest().icons ?? []).map(icon => icon.src), "/icons/onway-motion-v1.1-apple-180.png"];
    for (const path of paths) {
      const corner = await sharp(join(process.cwd(), "public", path)).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      expect([...corner]).toEqual([246, 250, 253]);
      const mark = await normalizedMark(path);
      const meanError = mark.reduce((sum, value, i) => sum + Math.abs(value - reference[i]!), 0) / mark.length;
      expect(meanError, path).toBeLessThan(4);
    }
  });
});

describe("public mode glass materials", () => {
  it("keeps the three- and four-permission materials small, clear and available offline", async () => {
    for (const count of ["three", "four"]) {
      const asset = `/ui/mode-glass-${count}-v2.webp`;
      expect(isPublicAssetPath(asset)).toBe(true);
      const bytes = await readFile(join(process.cwd(), "public", asset));
      const metadata = await sharp(bytes).metadata();
      expect(bytes.length).toBeLessThanOrEqual(80 * 1024);
      expect(metadata.hasAlpha).toBe(true);
      const { channels } = await sharp(bytes).extract({
        left: Math.floor(metadata.width! * .4), top: Math.floor(metadata.height! * .4),
        width: Math.floor(metadata.width! * .2), height: Math.floor(metadata.height! * .2),
      }).extractChannel("alpha").stats();
      expect(channels[0]!.mean).toBeLessThan(64);
    }
  });
});
