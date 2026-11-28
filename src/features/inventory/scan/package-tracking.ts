import type { PhotoRegion } from "./camera-frame";

type Pixels = Pick<ImageData, "width" | "height" | "data">;
type Sample = { offset: number; gray: number; redBlue: number; green: number };

/** Match a small, fixed sample of the employee's selection. Keeping the first sample prevents drift onto an adjoining carton. */
export function trackTemplate(first: Pixels, selected: PhotoRegion) {
  const { width, height } = first;
  const samples: Sample[] = [];
  function channels(image: Pixels) {
    const light = new Uint8Array(width * height);
    const redBlue = new Int16Array(light.length), green = new Int16Array(light.length);
    // Average adjacent pixels before matching. Fine print can shift by a fraction of a preview pixel.
    for (let y = 0; y < height - 1; y++) for (let x = 0; x < width - 1; x++) {
      const j = y * width + x, k = 4 * j, next = k + 4 * width, p = image.data;
      const r = (p[k]! + p[k+4]! + p[next]! + p[next+4]!) / 4;
      const g = (p[k+1]! + p[k+5]! + p[next+1]! + p[next+5]!) / 4;
      const b = (p[k+2]! + p[k+6]! + p[next+2]! + p[next+6]!) / 4;
      light[j] = (r + 2*g + b) / 4; redBlue[j] = r - b; green[j] = g - (r + b) / 2;
    }
    return { light, redBlue, green };
  }
  const initial = channels(first);
  const columns = Math.min(14, Math.floor(selected.width * width * .8));
  const rows = Math.min(14, Math.floor(selected.height * height * .8));
  let mean = 0, energy = 0;
  for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
    const x = Math.floor(width * (selected.left + selected.width * (.08 + .84 * (col + .5) / columns)));
    const y = Math.floor(height * (selected.top + selected.height * (.08 + .84 * (row + .5) / rows)));
    const offset = y*width + x, gray = initial.light[offset]!;
    samples.push({ offset, gray, redBlue: initial.redBlue[offset]!, green: initial.green[offset]! });
    mean += gray;
  }
  const count = samples.length;
  mean /= Math.max(1, count);
  for (const sample of samples) { sample.gray -= mean; energy += sample.gray * sample.gray; }
  const radius = Math.min(20, Math.max(4, Math.round(Math.min(width, height) * .15)));
  const side = 2*radius + 1;
  const scores = new Float32Array(side*side);
  const farX = Math.max(4, selected.width * width * .3), farY = Math.max(4, selected.height * height * .3);
  let lastX = 0, lastY = 0, lastBox = selected;
  return (image: Pixels): PhotoRegion | null => {
    if (image.width !== width || image.height !== height || count < 25 || energy < count * 36) return null;
    const scene = channels(image);
    let best = -Infinity, dx = 0, dy = 0;
    scores.fill(-Infinity);
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      const ox = lastX + x, oy = lastY + y;
      if (selected.left*width + ox < 0 || (selected.left + selected.width)*width + ox > width
        || selected.top*height + oy < 0 || (selected.top + selected.height)*height + oy > height) continue;
      const shift = oy * width + ox;
      let sum = 0, squares = 0, cross = 0, color = 0;
      for (const sample of samples) {
        const at = sample.offset + shift, light = scene.light[at]!;
        sum += light; squares += light*light; cross += sample.gray * light;
        color += Math.abs(scene.redBlue[at]! - sample.redBlue) + Math.abs(scene.green[at]! - sample.green);
      }
      const sceneEnergy = squares - sum*sum/count;
      if (sceneEnergy < count * 36) continue;
      const score = cross / Math.sqrt(energy * sceneEnergy) - color / (count * 310);
      scores[(y + radius)*side + x + radius] = score;
      if (score > best || score === best && (Math.abs(x) + Math.abs(y) < Math.abs(dx) + Math.abs(dy))) { best = score; dx = x; dy = y; }
    }
    if (best < .74) return null;
    // A second, spatially distinct location with similar evidence is an ambiguous match.
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      if ((Math.abs(x-dx) >= farX || Math.abs(y-dy) >= farY) && scores[(y+radius)*side + x+radius]! > best - .055) return null;
    }
    if ((!dx && !dy) || Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && scores[radius*side + radius]! > best - .014) return lastBox;
    lastX += dx; lastY += dy;
    lastBox = { ...selected, left: selected.left + lastX/width, top: selected.top + lastY/height };
    return lastBox;
  };
}

export function trackSelectedPackage(first: HTMLCanvasElement, area: PhotoRegion) {
  const ctx = first.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Camera sample unavailable");
  const width = first.width, height = first.height;
  const locate = trackTemplate(ctx.getImageData(0, 0, width, height), area);
  return (video: HTMLVideoElement) => {
    // Rotation or a new aspect ratio needs a fresh selection.
    if (Math.abs(width/height - video.videoWidth/video.videoHeight) > .025) return null;
    ctx.drawImage(video, 0, 0, width, height);
    return locate(ctx.getImageData(0, 0, width, height));
  };
}
