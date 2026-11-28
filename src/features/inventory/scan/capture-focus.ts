import type { PhotoRegion } from "./camera-frame";

export type CameraPoint = { x: number; y: number };

function luma(data: Uint8ClampedArray, i: number) {
  return (data[i]! + 2 * data[i + 1]! + data[i + 2]!) / 4;
}

/** Ratio of narrow to broad edges at the same scale. Average across the edge to suppress isolated noisy pixels. */
function edgeStrength(gray: Uint8Array, index: number, across: number, radius: number) {
  const a = index - radius, b = index + radius;
  const difference = gray[a - across]! + 2 * gray[a]! + gray[a + across]!
    - gray[b - across]! - 2 * gray[b]! - gray[b + across]!;
  return Math.max(0, Math.abs(difference) / 4 - 8);
}

export function edgeDetail(data: Uint8ClampedArray, width: number, height: number) {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = luma(data, 4 * i);
  let fine = 0, broad = 0;
  for (let y = 4; y < height - 4; y += 2) for (let x = 4; x < width - 4; x += 2) {
    const i = y * width + x;
    fine += edgeStrength(gray, i, width, 1) + edgeStrength(gray, i, 1, width);
    broad += edgeStrength(gray, i, width, 4) + edgeStrength(gray, i, 1, width * 4);
  }
  return { detail: fine / Math.max(1, broad), contrast: broad / Math.max(1, width * height / 2) };
}

/** Compare a thumbnail of the whole pack and the area under the reticle, allowing a global exposure change. */
export function sameFaceSample(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  if (!a.length || a.length !== b.length) return false;
  let shift = 0;
  for (let i = 0; i < a.length; i += 4) shift += luma(b, i) - luma(a, i);
  shift /= a.length / 4;
  let delta = 0, changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const gap = Math.max(Math.abs(b[i]! - a[i]! - shift), Math.abs(b[i + 1]! - a[i + 1]! - shift),
      Math.abs(b[i + 2]! - a[i + 2]! - shift));
    delta += gap;
    if (gap > 18) changed++;
  }
  return delta / (a.length / 4) <= 6 && changed <= a.length / 4 * .08;
}

export function focusRegion(width: number, height: number, point: CameraPoint, fraction: number, area?: PhotoRegion | null) {
  const left = (area?.left ?? 0) * width, top = (area?.top ?? 0) * height;
  const availableWidth = (area?.width ?? 1) * width, availableHeight = (area?.height ?? 1) * height;
  const w = Math.min(width * fraction, availableWidth, availableHeight * 4 / 3), h = w * 3 / 4;
  const x = Math.max(left, Math.min(left + availableWidth - w, width * point.x - w / 2));
  const y = Math.max(top, Math.min(top + availableHeight - h, height * point.y - h / 2));
  return [x, y, w, h] as const;
}

/** Evaluate detail on real pixels. Enlarging a small package softens its otherwise readable edges. */
export function sampleFocusPatch(context: CanvasRenderingContext2D, source: CanvasImageSource, region: ReturnType<typeof focusRegion>) {
  const width = Math.max(1, Math.min(context.canvas.width, Math.floor(region[2])));
  const height = Math.max(1, Math.min(context.canvas.height, Math.floor(region[3])));
  context.drawImage(source, ...region, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

function readPatch(source: HTMLCanvasElement, ctx: CanvasRenderingContext2D, point: CameraPoint, fraction: number) {
  const { width, height } = ctx.canvas;
  if (fraction === 1) ctx.drawImage(source, 0, 0, width, height);
  else ctx.drawImage(source, ...focusRegion(source.width, source.height, point, fraction), 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

export function preferShutterFrame(shutter: HTMLCanvasElement, still: HTMLCanvasElement, point: CameraPoint) {
  if (Math.abs(Math.log((shutter.width / shutter.height) / (still.width / still.height))) > 0.12) return true;
  const canvas = document.createElement("canvas");
  canvas.width = 128; canvas.height = 96;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  const center = { x: .5, y: .5 };
  const a = readPatch(shutter, ctx, center, 1), b = readPatch(still, ctx, center, 1);
  // Coarse average luminance is relatively insensitive to blur. Do not replace a shutter image with a different scene.
  let diff = 0, variance = 0, shift = 0;
  const cells: [number, number][] = [];
  for (let y = 0; y < 96; y += 12) for (let x = 0; x < 128; x += 16) {
    let va = 0, vb = 0;
    for (let dy = 0; dy < 12; dy += 2) for (let dx = 0; dx < 16; dx += 2) {
      const at = 4 * ((y + dy) * 128 + x + dx); va += luma(a, at); vb += luma(b, at);
    }
    cells.push([va / 48, vb / 48]); shift += (va - vb) / 48;
  }
  shift /= cells.length;
  const mean = cells.reduce((sum, [v]) => sum + v, 0) / cells.length;
  for (const [va, vb] of cells) { diff += Math.abs(va - vb - shift); variance += Math.abs(va - mean); }
  if (diff / cells.length > 28 && diff > variance * .85) return true;
  const fraction = Math.min(.42, 300 / Math.min(shutter.width, still.width));
  const atShutter = edgeDetail(readPatch(shutter, ctx, point, fraction), 128, 96);
  const atStill = edgeDetail(readPatch(still, ctx, point, fraction), 128, 96);
  return atShutter.contrast > 7 && atShutter.detail > atStill.detail * 1.3 + .035;
}
