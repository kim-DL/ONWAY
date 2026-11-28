import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";

const [output, ...roots] = process.argv.slice(2);
if (!output || !roots.length) throw new Error("Pass a results.json path and the directories containing ean13-1, ean13-2 or ean13-3.");
const baseline = "46c074cfb6896e5c025f0ee5081c2d95d16d5edf";
const baselinePlugin = {
  name: "original-reader",
  setup(builder) {
    builder.onLoad({ filter: /camera-(decoder|zxing|frame|code)\.ts$/ }, ({ path: file }) => {
      const relative = path.relative(process.cwd(), file).split(path.sep).join("/");
      return { contents: execFileSync("git", ["show", baseline + ":" + relative], { encoding: "utf8" }), resolveDir: path.dirname(file), loader: "ts" };
    });
  },
};

// Rectangles chosen by inspecting the five Chromium failures. Identical pixels in both browsers and versions.
const regions = {
  "ean13-2/10.png": [68, 40, 369, 229], "ean13-2/11.png": [30, 78, 405, 222],
  "ean13-2/14.png": [35, 45, 432, 221], "ean13-2/20.png": [35, 44, 398, 197], "ean13-2/24.png": [28, 22, 428, 205],
};
const bundle = { entryPoints: ["src/features/inventory/scan/camera-decoder.ts"], bundle: true, format: "iife", write: false };
const [before, after] = await Promise.all([
  build({ ...bundle, globalName: "Before", plugins: [baselinePlugin] }),
  build({ ...bundle, globalName: "After" }),
]);
const groups = new Map();
for (const root of roots) {
  for (const name of readdirSync(root).filter(name => /^ean13-[123]$/.test(name))) {
    if (groups.has(name)) throw new Error("Duplicate image group: " + name);
    groups.set(name, path.join(root, name));
  }
}
if (!groups.size) throw new Error("No image groups found.");
const results = [];
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    await page.route(/^https?:/, route => route.abort());
    await page.addScriptTag({ content: before.outputFiles[0].text });
    await page.addScriptTag({ content: after.outputFiles[0].text });
    await page.evaluate(() => Object.defineProperty(window, "BarcodeDetector", { value: undefined }));
    for (const [group, directory] of groups) {
      for (const file of readdirSync(directory).filter(name => /\.(png|jpe?g)$/i.test(name)).sort()) {
        const key = group + "/" + file;
        const bytes = readFileSync(path.join(directory, file));
        const expected = readFileSync(path.join(directory, file.replace(/\.[^.]+$/, ".txt")), "utf8").trim();
        const mime = file.endsWith(".png") ? "image/png" : "image/jpeg";
        const readings = await page.evaluate(async ({ url, region }) => {
          const image = new Image();
          image.src = url;
          await image.decode();
          async function compare([x, y, width, height]) {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            canvas.getContext("2d", { willReadFrequently: true }).drawImage(image, x, y, width, height, 0, 0, width, height);
            const result = {};
            for (const [stage, reader] of [["before", window.Before], ["after", window.After]]) {
              const start = performance.now();
              const value = await reader.detectFrameGtin(canvas, new AbortController().signal);
              result[stage] = { value: value ?? null, ms: Math.round(performance.now() - start) };
            }
            return result;
          }
          const full = await compare([0, 0, image.naturalWidth, image.naturalHeight]);
          return { full, crop: region ? await compare(region) : null };
        }, { url: "data:" + mime + ";base64," + bytes.toString("base64"), region: regions[key] });
        results.push({ engine: engine.name(), group, file, expected, ...readings });
      }
    }
  } finally { await browser.close(); }
}
mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
writeFileSync(output, JSON.stringify({ baseline, regions, results }, null, 2) + "\n");
const summary = [];
for (const engine of ["chromium", "webkit"]) {
  for (const group of groups.keys()) {
    const rows = results.filter(row => row.engine === engine && row.group === group);
    for (const stage of ["before", "after"]) {
      let full = 0, withSelection = 0, wrong = 0;
      for (const row of rows) {
        const expected = row.expected.padStart(14, "0");
        const whole = row.full[stage].value?.padStart(14, "0");
        const selected = whole ?? row.crop?.[stage].value?.padStart(14, "0");
        if (whole === expected) full++;
        if (selected === expected) withSelection++;
        if (selected && selected !== expected) wrong++;
      }
      summary.push({ engine, group, stage, full, withSelection, wrong, photos: rows.length });
    }
  }
}
console.table(summary);
