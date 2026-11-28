// Compare both actual capture paths without opening a camera or sending the supplied photograph anywhere.
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";
import sharp from "sharp";

const input = process.argv[2];
if (!input) throw new Error("Pass a local photograph of a detailed label.");
const baseline = "25993f8c6d";
const file = "src/features/inventory/scan/camera-frame.ts";
const packages = await Promise.all([true, false].map(old => build({
  stdin: old ? { contents: execFileSync("git", ["show", baseline + ":" + file], { encoding: "utf8" }),
    resolveDir: "src/features/inventory/scan", loader: "ts" } : undefined,
  entryPoints: old ? undefined : [file], bundle: true, globalName: old ? "BaselineCapture" : "CurrentCapture",
  format: "iife", write: false,
})));
const original = await sharp(input).rotate().resize(1440, 1920, { fit: "inside" }).removeAlpha().png().toBuffer();
const low = await sharp(original).resize({ width: 900, withoutEnlargement: true }).png().toBuffer();
const jpeg = async pipeline => (await pipeline.jpeg({ quality: 95 }).toBuffer()).toString("base64");
const metadata = await sharp(original).metadata();
const blanked = Buffer.from(`<svg width="${metadata.width}" height="${metadata.height}"><rect x="32%" y="37%" width="36%" height="30%" fill="white"/></svg>`);
const images = Object.fromEntries(await Promise.all(Object.entries({
  preview: sharp(low), still: sharp(original), softPreview: sharp(low).blur(5), softStill: sharp(original).blur(7),
  verySoftStill: sharp(original).blur(16), brighter: sharp(original).linear(.8, 32),
  moved: sharp(original).flop().flip(), landscape: sharp(original).rotate(90),
  glare: sharp(original).composite([{ input: blanked }]), darkPreview: sharp(low).linear(.6, 0), darkStill: sharp(original).linear(.6, 0),
}).map(async ([name, pipeline]) => [name, await jpeg(pipeline)])));
const cases = [
  ["sharp pair", "preview", "still", "still"], ["still defocused", "preview", "softStill", "preview"],
  ["severe defocus", "preview", "verySoftStill", "preview"], ["native AF improves", "softPreview", "still", "still"],
  ["exposure changes", "preview", "brighter", "still"], ["camera moves", "preview", "moved", "preview"],
  ["framing changes", "preview", "landscape", "preview"], ["glare at touched text", "preview", "glare", "preview"],
  ["sharp low-light pair", "darkPreview", "darkStill", "still"],
];
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    await page.route(/^https?:/u, route => route.abort());
    for (const bundle of packages) await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const output = engine === chromium ? process.argv[3] : undefined;
    const results = await page.evaluate(async ({ images, cases, compare }) => {
      const blobs = Object.fromEntries(Object.entries(images).map(([key, bytes]) =>
        [key, new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], { type: "image/jpeg" })]));
      let selectedStill;
      Object.defineProperty(window, "ImageCapture", { configurable: true, value: class {
        async takePhoto() { return selectedStill; }
      } });
      const rows = [], comparison = [];
      for (const [name, preview, still, expected] of cases) {
        const signal = new AbortController().signal;
        const source = await CurrentCapture.frameFromFile(blobs[preview], signal);
        Object.assign(source, { videoWidth: source.width, videoHeight: source.height });
        selectedStill = blobs[still];
        const which = async helper => {
          const result = await helper.captureLabelFrame(source, {}, signal, { x: .5, y: .5 });
          if (compare && name === "still defocused") {
            const frame = result.frame, crop = document.createElement("canvas");
            crop.width = 480; crop.height = 235;
            const width = frame.width * .57, height = width * crop.height / crop.width;
            crop.getContext("2d").drawImage(frame, frame.width * .11, frame.height * .19, width, height, 0, 0, crop.width, crop.height);
            comparison.push(crop.toDataURL("image/png"));
          }
          return result.original ? "still" : "preview";
        };
        rows.push({ name, expected, before: await which(BaselineCapture), after: await which(CurrentCapture) });
      }
      return { rows, comparison };
    }, { images, cases, compare: !!output });
    console.log(JSON.stringify({ engine: engine.name(), results: results.rows }, null, 2));
    if (output) {
      await page.setViewportSize({ width: 1040, height: 410 });
      await page.setContent(`<html lang="ko"><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:24px;background:#fff;color:#183349;font:16px/1.5 "Malgun Gothic",sans-serif}h1{margin:0;font-size:24px}p{margin:4px 0 16px}main{display:flex;gap:18px}figure{margin:0}img{display:block;border-radius:5px}figcaption{margin-top:6px}b{display:block}</style><h1>셔터 직후 글씨가 흐려진 경우</h1><p>같은 참고 사진으로 재현한 비교 · 동일한 포장 영역을 같은 크기로 표시</p><main><figure><img alt="이전 판독 이미지"><figcaption><b>이전 급식길</b>나중에 도착한 고해상도 사진 선택</figcaption></figure><figure><img alt="개선 후 판독 이미지"><figcaption><b>개선 후보</b>셔터를 누른 순간의 선명한 프레임 선택</figcaption></figure></main></html>`);
      await page.evaluate(async images => {
        await Promise.all([...document.images].map(async (image, i) => { image.src = images[i]; await image.decode(); }));
      }, results.comparison);
      await page.screenshot({ path: output });
    }
  } finally { await browser.close(); }
}
