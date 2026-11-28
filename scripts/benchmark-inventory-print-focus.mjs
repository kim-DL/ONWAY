// Replay the same public packaging video through the previous and current focus checks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "output/playwright/fine-print-focus");
const fixture = async name => JSON.parse(await readFile(join(root, "scripts/fixtures", name)));
const study = await fixture("inventory-print-focus.json");
const domestic = await fixture("inventory-korean-package-readings.json");
const grocery = await fixture("inventory-public-product-readings.json");
const scan = "src/features/inventory/scan/";
// Each group uses a different photo of the same twelve grocery products.
const groups = [
  { name: "pilot", cacheSuffix: "validation", view: "validation" },
  { name: "comparison", cacheSuffix: "0", view: "first" },
  { name: "validation", cacheSuffix: "2", view: "independent" },
];
const variants = ["original", "blur1", "blur2", "blur4", "dark9", "directional"];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
await mkdir(dir, { recursive: true });

function sources(group, index) {
  const packages = group.name === "pilot"
    ? domestic.samples.map(p => ({ id: p.id, image: p.labelPanel.image, sha256: p.labelPanel.sha256,
      cache: join(root, "output/product-reference-study", p.id + "-label.jpg"), aimX: .5 }))
    : study.extraPackages.filter(p => p.group === group.name).map(p => ({ ...p, cache: join(dir, p.id + ".jpg") }));
  const base = grocery.source.replace("github.com", "raw.githubusercontent.com").replace("/tree/", "/");
  return packages.concat(grocery.photos.map(p => ({ id: p.id, image: base + "/" + p[group.view],
    sha256: study.groceryHashes[p.id][index], aimX: .5, cache: join(root, "output/product-vision-study/grocery", p.id + "-" + group.cacheSuffix + ".jpg") })));
}

async function sourceBytes(p) {
  let bytes;
  try { bytes = await readFile(p.cache); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const res = await fetch(p.image, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) throw Error("Unable to retrieve " + p.id + " (" + res.status + ")");
    bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(sha(bytes), p.sha256);
    await mkdir(dirname(p.cache), { recursive: true });
    await writeFile(p.cache, bytes);
  }
  assert.equal(sha(bytes), p.sha256, "Source changed for " + p.id);
  if (!p.crop) return bytes;
  const [left, top, width, height] = p.crop;
  return sharp(bytes).extract({ left, top, width, height }).png().toBuffer();
}

async function imageVariant(bytes, variant) {
  if (variant === "original") return bytes;
  const pic = sharp(bytes);
  if (variant.startsWith("blur")) pic.blur(Number(variant.slice(4)));
  else if (variant === "dark9") pic.linear(.09, 0);
  else pic.convolve({ width: 15, height: 3, kernel: Array(45).fill(1), scale: 45 });
  return pic.png().toBuffer();
}

const bundle = await build({ absWorkingDir: root, stdin: { resolveDir: root, contents:
  'import {sampleLiveLabel as current} from "./' + scan + 'live-focus-sample";' +
  'import {sampleLiveLabel as before} from "prior:live-focus-sample";' +
  'import {sampleAim} from "./' + scan + 'camera-frame";Object.assign(window,{current,before,sampleAim});' },
  bundle: true, write: false, format: "iife", plugins: [{ name: "baseline-focus", setup(builder) {
    builder.onResolve({ filter: /^prior:/ }, args => ({ path: args.path.slice(6), namespace: "prior-scan" }));
    builder.onResolve({ filter: /^\.\//, namespace: "prior-scan" }, args => ({ path: args.path.slice(2), namespace: "prior-scan" }));
    builder.onLoad({ filter: /.*/, namespace: "prior-scan" }, args => ({ loader: "ts",
      contents: execFileSync("git", ["show", study.baseline + ":" + scan + args.path + ".ts"], { cwd: root }) }));
  } }] });

async function measure({ data, id, x }) {
  const image = new Image();
  image.src = data;
  await image.decode();
  const scene = document.createElement("canvas");
  const ctx = scene.getContext("2d");
  scene.width = image.naturalWidth;
  scene.height = id === "cup" ? 1190 : image.naturalHeight;
  const video = document.createElement("video");
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.style.width = "275px";
  document.body.append(video);
  const stream = scene.captureStream(18);
  video.srcObject = stream;
  const paint = () => {
    ctx.fillStyle = "#a3a3a3";
    ctx.fillRect(0, 0, scene.width, scene.height);
    ctx.drawImage(image, 0, (scene.height - image.naturalHeight) / 2);
  };
  const timer = setInterval(paint, 50);
  paint();
  try {
    await video.play();
    const points = [.35, .5, .65, .75].map(y => ({ x, y }));
    const checks = [];
    for (const method of ["before", "current"]) {
      const canvas = document.createElement("canvas");
      canvas.width = 128;
      canvas.height = 96;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      for (const point of points) checks.push({ method, point, context, previous: undefined, streak: 0, eligible: false });
    }
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve, reject) => {
        const frame = video.requestVideoFrameCallback(() => { clearTimeout(deadline); resolve(); });
        const deadline = setTimeout(() => {
          video.cancelVideoFrameCallback(frame);
          reject(new Error("The test camera stopped delivering frames for " + id));
        }, 5000);
      });
      for (const item of checks) {
        const { patch, quality } = window[item.method](item.context, video, item.point);
        item.previous = window.sampleAim(patch.data, patch.width, item.previous);
        item.streak = item.previous.state === "steady" && quality === "clear" ? item.streak + 1 : 0;
        if (item.streak >= 2) item.eligible = true;
      }
    }
    return points.map(point => ({ y: point.y, ...Object.fromEntries(checks.filter(i => i.point === point).map(i => [i.method, i.eligible])) }));
  } finally {
    clearInterval(timer);
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    video.remove();
  }
}

const requested = process.argv[2];
if (requested && !groups.some(g => g.name === requested)) throw Error("Choose pilot, comparison or validation.");
const browser = await chromium.launch({ channel: "chromium" });
try {
  const page = await browser.newPage();
  await page.setContent('<meta charset="utf-8"><body></body>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  for (const [index, group] of groups.entries()) {
    if (requested && group.name !== requested) continue;
    const rows = [];
    for (const p of sources(group, index)) {
      const source = await sourceBytes(p);
      for (const variant of variants) {
        const bytes = await imageVariant(source, variant);
        const data = "data:image/" + (bytes[0] === 255 ? "jpeg" : "png") + ";base64," + bytes.toString("base64");
        const points = await page.evaluate(measure, { data, id: p.id, x: p.aimX });
        rows.push({ id: p.id, variant, sourceHash: p.sha256, testHash: sha(bytes), points });
      }
    }
    const summary = variants.map(variant => {
      const points = rows.filter(r => r.variant === variant).flatMap(r => r.points);
      return {
        variant,
        areas: points.length,
        before: points.filter(p => p.before).length,
        current: points.filter(p => p.current).length,
        newlyAccepted: points.filter(p => !p.before && p.current).length,
        newlyHeld: points.filter(p => p.before && !p.current).length,
      };
    });
    await writeFile(join(dir, "print-focus-" + group.name + ".json"), JSON.stringify({ group: group.name, summary, rows }, null, 2));
    console.log(JSON.stringify({ group: group.name, summary }));
  }
} finally { await browser.close(); }
