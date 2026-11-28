// Replay the same public package photographs through a fixed range and the live scanner's matcher.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { trackTemplate } from "../src/features/inventory/scan/package-tracking.ts";

const root = new URL("../", import.meta.url);
const fixture = async name => JSON.parse(await readFile(new URL("scripts/fixtures/" + name, root), "utf8"));
async function photo(local, url, hash) {
  let bytes;
  try { bytes = await readFile(new URL(local, root)); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const result = await fetch(url);
    if (!result.ok) throw Error("Public photograph unavailable: " + result.status);
    bytes = Buffer.from(await result.arrayBuffer());
  }
  assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, "Public photograph changed");
  return bytes;
}
const { samples } = await fixture("inventory-korean-package-readings.json");
const grocery = await fixture("inventory-public-product-readings.json");
const shelfManifest = await fixture("inventory-selected-package-readings.json");
const packages = [];
const width = 160, height = 120, packWidth = 48, packHeight = 72;
async function add(id, source) {
  packages.push({ id, pixels: await source.resize(packWidth, packHeight, { fit: "contain", background: "#efebe2" }).removeAlpha().raw().toBuffer() });
}
for (const item of samples) {
  const bytes = await photo("output/product-vision-study/nongshim/" + item.id + ".jpg", item.image, item.sha256);
  await add(item.id, sharp(bytes));
}
const path = grocery.photos.find(product => product.id === "Arla-Lactose-Medium-Fat-Milk").validation;
const shelf = await photo("output/selected-package-study/shelf.jpg", grocery.source.replace("github.com", "raw.githubusercontent.com").replace("/tree/", "/") + "/" + path,
  shelfManifest.readings.find(row => row.id === "shelf-full").sha256);
for (const { id, rect: [left, top, width, height] } of shelfManifest.scenes.find(s => s.scene === "shelf").crops) {
  await add(id, sharp(shelf).extract({ left, top, width, height }));
}

function scene(first, next, x, y, light = 1, removed = false) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  function paint(pixels, left, top) {
    for (let row = 0; row < packHeight; row++) for (let col = 0; col < packWidth; col++) {
      const px = left + col, py = top + row;
      if (px < 0 || px >= width || py < 0 || py >= height) continue;
      const input = 3*(row*packWidth+col), out = 4*(py*width+px);
      for (let c = 0; c < 3; c++) rgba[out+c] = pixels[input+c] * light;
      rgba[out+3] = 255;
    }
  }
  rgba.fill(105);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  if (!removed) paint(first, x, y);
  paint(next, removed ? x : x - 50, y);
  return { width, height, data: rgba };
}
function overlap(a, b) {
  if (!a) return 0;
  const w = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  return (w*h) / (a.width*a.height + b.width*b.height - w*h);
}
const pair = { bag: "gold", gold: "bag", bowl: "cup", cup: "bowl", arla: "alpro", alpro: "arla" };
const box = (x, y) => ({ left: x/width, top: y/height, width: packWidth/width, height: packHeight/height });
const times = [], rows = [];
for (const item of packages) {
  const neighbour = packages.find(other => other.id === pair[item.id]);
  const picture = (x, y, light, removed) => scene(item.pixels, neighbour.pixels, x, y, light, removed);
  const first = picture(48, 21), selection = box(48, 21);
  const match = trackTemplate(first, selection);
  let worst = 1, final = 0, baseline = 0;
  for (let tick = 0; tick <= 12; tick++) {
    const x = 48 + tick*4, y = 21 + Math.round(4*Math.sin(tick*.4));
    const frame = picture(x, y, 1 - .12*Math.sin(tick/12*Math.PI));
    const start = performance.now();
    const result = match(frame); times.push(performance.now() - start);
    final = overlap(result, box(x, y)); worst = Math.min(worst, final); baseline = overlap(selection, box(x, y));
  }
  const vanished = trackTemplate(first, selection);
  const held = vanished(picture(48, 21, 1, true)) === null;
  rows.push({ package: item.id, adjacent: neighbour.id, fixedFinalIoU: +baseline.toFixed(3), trackedFinalIoU: +final.toFixed(3),
    worstTrackedIoU: +worst.toFixed(3), heldWhenReplaced: held });
}
times.sort((a,b) => a - b);
console.log(JSON.stringify({ frameSize: [width,height], positionsPerPackage: 13, rows,
  medianMatchMs: +times[Math.floor(times.length*.5)].toFixed(2), p95MatchMs: +times[Math.floor(times.length*.95)].toFixed(2) }, null, 2));
