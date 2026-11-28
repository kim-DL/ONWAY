import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(root, "output/playwright/camera-comparison");
const folder = join(artifacts, "public");
const files = new Map([["/", ["index.html", "text/html; charset=utf-8"]], ["/camera.js", ["camera.js", "text/javascript"]],
  ["/camera.css", ["camera.css", "text/css"]], ["/shell.css", ["shell.css", "text/css"]]]);
const external = process.env.CAMERA_COMPARE_PREVIEW;
const localPhoto = process.env.CAMERA_COMPARE_LOCAL_PHOTO;
if (external && localPhoto) throw Error("The hosted preview is tested only with generated labels.");
if (external) assert.equal(new URL(external).protocol, "https:");
await mkdir(artifacts, { recursive: true });

const server = !external && createServer(async (req, res) => {
  const entry = files.get(req.url);
  if (req.method !== "GET" || !entry) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": entry[1], "cache-control": "no-store" });
  res.end(await readFile(join(folder, entry[0])));
});
if (server) await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = external ? new URL(external).origin : "http://127.0.0.1:" + server.address().port;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const synthetic = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="4000"><defs><pattern id="p" width="48" height="42" patternUnits="userSpaceOnUse"><rect width="48" height="42" fill="#f3e9d3"/><path d="M1 0v25m3-25v25m7-25v25m4-25v25m11-25v25" stroke="#263a48" stroke-width="2"/><text x="2" y="39" font-family="sans-serif" font-size="12">150 g</text></pattern></defs><rect width="3000" height="4000" fill="url(#p)"/><path d="M0 4000L3000 0" stroke="#b44b2a" stroke-width="15"/></svg>');
// A rotated JPEG exercises camera EXIF orientation as well as the long-edge input limit.
const native = localPhoto ? await readFile(localPhoto) :
  await sharp(synthetic).rotate(-90).jpeg({ quality: 94 }).withMetadata({ orientation: 6 }).toBuffer();
const mimeType = localPhoto ? (await sharp(native).metadata()).format === "png" ? "image/png" : "image/jpeg" : "image/jpeg";
const nativeSize = (await sharp(native).metadata()).autoOrient;
const photo = { name: "label." + (mimeType === "image/png" ? "png" : "jpg"), mimeType, buffer: native };
const browser = await chromium.launch({ channel: "chromium" });
try {
  const context = await browser.newContext({ viewport: { width: 412, height: 892 }, deviceScaleFactor: 1, serviceWorkers: "block" });
  const page = await context.newPage(), errors = [], attempted = [], traffic = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.route(/^https?:/, async route => {
    const r = route.request(), u = new URL(r.url());
    if (r.method() !== "GET" || u.origin !== base || u.search || !files.has(u.pathname)) {
      attempted.push(r.method() + " " + u.pathname); await route.abort(); return;
    }
    traffic.push(u.pathname); await route.continue();
  });
  await page.addInitScript(() => {
    window.fieldTest = { violations: [], stills: 0 };
    document.addEventListener("securitypolicyviolation", e => window.fieldTest.violations.push({ rule: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, column: e.columnNumber }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async value => { window.fieldTest.report = value; } } });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const scene = document.createElement("canvas"); scene.width = 720; scene.height = 960;
      const ctx = scene.getContext("2d"); const stream = scene.captureStream(12); const track = stream.getVideoTracks()[0];
      const settings = track.getSettings.bind(track); window.fieldTest.track = track;
      Object.defineProperty(track, "getSettings", { value: () => ({ ...settings(), zoom: 1, focusMode: "continuous" }) });
      Object.defineProperty(track, "getCapabilities", { value: () => ({ zoom: { min: 1, max: 3, step: .1 }, focusMode: ["continuous"] }) });
      Object.defineProperty(track, "applyConstraints", { value: async () => {} });
      const paint = () => {
        ctx.fillStyle = "#245c47"; ctx.fillRect(0, 0, 720, 960);
        ctx.fillStyle = "#f6eacc"; ctx.fillRect(50, 90, 620, 790);
        ctx.fillStyle = "#243b48";
        for (let y = 140; y < 850; y += 36) { ctx.font = "17px sans-serif"; ctx.fillText("제품 표시    내용량 150 g    " + y, 80, y); }
        ctx.fillStyle = "#bf4f31"; ctx.fillRect(350, 100, 4, 760);
      };
      paint(); const timer = setInterval(() => { if (track.readyState === "ended") clearInterval(timer); else paint(); }, 60);
      return stream;
    } });
    Object.defineProperty(window, "ImageCapture", { configurable: true, value: class { async takePhoto() { window.fieldTest.stills++; throw Error("different still exposure"); } } });
  });
  for (const [url, [file]] of files) {
    const result = await fetch(base + url);
    assert.ok(result.ok); assert.equal(digest(Buffer.from(await result.arrayBuffer())), digest(await readFile(join(folder, file))));
    if (url === "/" && external) assert.match(result.headers.get("content-security-policy"), /connect-src 'none'/);
  }
  await page.goto(base);
  await page.getByRole("button", { name: "같은 글씨 초점 비교", exact: true }).click();
  const compare = page.locator(".focus-comparison");
  await compare.getByRole("button", { name: "급식길 화면 포착", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  await page.waitForFunction(() => document.querySelector("video")?.videoWidth === 720);
  await page.waitForFunction(() => {
    const video = document.querySelector("video"), sample = document.createElement("canvas");
    if (video?.readyState < 2 || !video?.videoWidth) return false;
    const ctx = sample.getContext("2d");
    ctx.drawImage(video, 10, 10, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[1] > 65;
  });
  await camera.locator("video").evaluate(video => {
    document.addEventListener("click", () => {
      const frame = document.createElement("canvas"); frame.width = video.videoWidth; frame.height = video.videoHeight;
      frame.getContext("2d", { alpha: false }).drawImage(video, 0, 0);
      window.fieldTest.reference = frame;
    }, { once: true, capture: true });
  });
  await camera.getByRole("button", { name: "사진 촬영", exact: true }).click();
  await compare.getByRole("img", { name: "급식길 미리보기의 선택한 원본 글씨" }).waitFor();
  await page.waitForFunction(() => window.fieldTest.track.readyState === "ended");
  assert.equal(await page.evaluate(() => window.fieldTest.stills), 0);
  async function choose(name, incoming) {
    const next = page.waitForEvent("filechooser");
    await compare.getByRole("button", { name, exact: true }).click();
    const chooser = await next;
    assert.equal(await chooser.element().getAttribute("capture"), "environment");
    await chooser.setFiles(incoming);
  }
  await choose("기본 카메라로 촬영", []);
  assert.equal(await compare.locator("figure").count(), 1);
  await choose("기본 카메라로 촬영", { name: "paper.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await compare.getByText(/JPEG, PNG/).waitFor();
  await choose("기본 카메라로 촬영", photo);
  await compare.getByRole("img", { name: "휴대전화 사진의 선택한 원본 글씨" }).waitFor();
  await compare.getByText(new RegExp(nativeSize.width + " × " + nativeSize.height)).waitFor();
  await page.evaluate(async ({ bytes, mime }) => {
    const pic = new Image(); pic.src = "data:" + mime + ";base64," + bytes; await pic.decode();
    const canvas = document.createElement("canvas"); canvas.width = pic.naturalWidth; canvas.height = pic.naturalHeight;
    canvas.getContext("2d").drawImage(pic, 0, 0); window.fieldTest.native = canvas;
  }, { bytes: native.toString("base64"), mime: mimeType });
  async function checkPixel(source, x, y) {
    const label = source === "native" ? "휴대전화 사진" : "급식길 미리보기";
    const result = await compare.getByRole("img", { name: label + "의 선택한 원본 글씨" }).evaluate(async (crop, p) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const reference = window.fieldTest[p.source], width = crop.width, height = crop.height;
      const left = Math.max(0, Math.min(reference.width - width, Math.round(p.x * reference.width - width / 2)));
      const top = Math.max(0, Math.min(reference.height - height, Math.round(p.y * reference.height - height / 2)));
      const expected = reference.getContext("2d").getImageData(left, top, width, height).data;
      const actual = crop.getContext("2d").getImageData(0, 0, width, height).data;
      const first = expected.findIndex((byte, i) => byte !== actual[i]);
      const difference = first < 0 ? "" : JSON.stringify({ first, expected: expected[first], actual: actual[first],
        different: expected.reduce((n, byte, i) => n + Number(byte !== actual[i]), 0), left, top });
      return { difference, png: crop.toDataURL("image/png").split(",")[1] };
    }, { source, x, y });
    assert.equal(result.difference, "", label + " must contain original pixels at " + x + ", " + y + ".");
    return Buffer.from(result.png, "base64");
  }
  await checkPixel("reference", .5, .5); await checkPixel("native", .5, .5);
  const overview = compare.getByRole("button", { name: /에서 비교할 글씨 선택/ });
  await overview.press("ArrowRight"); await overview.press("ArrowDown");
  await checkPixel("native", .52, .52);
  // Tapping the overview must select coordinates in the original, even when the browser fits it to a phone.
  await overview.scrollIntoViewIfNeeded();
  await overview.evaluate(element => element.addEventListener("click", event => {
    const rect = element.querySelector("canvas").getBoundingClientRect();
    window.fieldTest.tap = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  }, { once: true }));
  const previewBounds = await overview.locator("canvas").boundingBox();
  const tapX = Math.floor(previewBounds.x + previewBounds.width * .42);
  const tapY = Math.floor(previewBounds.y + previewBounds.height * .57);
  await page.mouse.click(tapX, tapY);
  const { x: nativeX, y: nativeY } = await page.evaluate(() => window.fieldTest.tap);
  assert.ok(Math.abs(nativeX - .42) < .015 && Math.abs(nativeY - .57) < .015);
  await page.waitForFunction(({ x, y }) => {
    const marker = document.querySelector(".comparison-overview span");
    return Math.abs(parseFloat(marker?.style.left) / 100 - x) < 1e-6 && Math.abs(parseFloat(marker?.style.top) / 100 - y) < 1e-6;
  }, { x: nativeX, y: nativeY });
  const nativeCrop = await checkPixel("native", nativeX, nativeY);
  await compare.getByRole("button", { name: "급식길 미리보기", exact: true }).click();
  await overview.press("ArrowLeft");
  const webCrop = await checkPixel("reference", .48, .5); await checkPixel("native", nativeX, nativeY);
  await choose("기본 카메라로 다시 촬영", { name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a decodable image") });
  await compare.getByText(/사진 파일의 내용을 확인하지 못했어요/).waitFor();
  await checkPixel("reference", .48, .5); await checkPixel("native", nativeX, nativeY);
  await compare.getByLabel("어느 사진에서 글씨가 읽히나요?").selectOption("둘 다 읽힘");
  await compare.getByRole("button", { name: "비교 결과 복사" }).click();
  const report = await page.evaluate(() => window.fieldTest.report);
  assert.match(report, /720 × 960/); assert.ok(report.includes(nativeSize.width + " × " + nativeSize.height));
  assert.match(report, /둘 다 읽힘/); assert.match(report, /연속/);
  async function downloadBytes(link) {
    const downloaded = page.waitForEvent("download");
    await link.click();
    const stream = await (await downloaded).createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  const image = await downloadBytes(compare.getByRole("link", { name: "글씨 두 부분만 사진으로 저장" }));
  const meta = await sharp(image).metadata();
  assert.equal(meta.width, 312); assert.equal(meta.height, 288); assert.equal(meta.exif, undefined);
  for (const [i, expected] of [webCrop, nativeCrop].entries()) {
    const checked = await sharp(image).extract({ left: 16, top: 37 + 138 * i, width: 280, height: 96 }).ensureAlpha().raw().toBuffer();
    assert.equal(digest(checked), digest(await sharp(expected).ensureAlpha().raw().toBuffer()));
  }
  for (const width of [320, 412]) {
    await page.setViewportSize({ width, height: 892 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  if (!localPhoto) await page.screenshot({ path: join(artifacts, external ? "pair-preview.png" : "pair-local.png"), fullPage: true });
  await compare.getByRole("button", { name: "카메라 확인으로 돌아가기" }).click();
  await page.getByRole("button", { name: "같은 글씨 초점 비교", exact: true }).click();
  assert.equal(await compare.locator("figure").count(), 0);
  await choose("기본 카메라로 촬영", photo);
  await compare.getByRole("img", { name: "휴대전화 사진의 선택한 원본 글씨" }).waitFor();
  await compare.getByRole("button", { name: "급식길 화면 포착", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("video")?.videoWidth === 720);
  await camera.getByRole("button", { name: "지금 화면 멈춰 보기", exact: true }).click();
  await compare.getByRole("img", { name: "급식길 미리보기의 선택한 원본 글씨" }).waitFor();
  await page.waitForFunction(() => window.fieldTest.track.readyState === "ended");
  assert.equal(await compare.locator("figure").count(), 2);
  await checkPixel("native", .5, .5);
  await compare.getByRole("button", { name: "카메라 확인으로 돌아가기" }).click();
  await page.getByRole("button", { name: "카메라 열기", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("video")?.videoWidth === 720);
  const systemPicker = page.waitForEvent("filechooser");
  await camera.getByRole("button", { name: "기본 카메라로 촬영", exact: true }).click();
  await (await systemPicker).setFiles(photo);
  await page.getByRole("heading", { name: "촬영한 화면" }).waitFor();
  await page.getByText(nativeSize.width + " × " + nativeSize.height, { exact: true }).waitFor();
  const full = await downloadBytes(page.getByRole("link", { name: "이 사진 저장" }));
  assert.equal(digest(full), digest(native));
  assert.deepEqual(errors, []); assert.deepEqual(attempted, []);
  assert.deepEqual(await page.evaluate(() => window.fieldTest.violations), []);
  const result = { source: external ? "preview" : "loopback", fixture: localPhoto ? "local product photo" : "rotated synthetic JPEG",
    video: [720, 960], device: [nativeSize.width, nativeSize.height], originalCropsMatch: true, systemPhotoByteIdentical: true, download: [312, 288],
    cameraReleased: true, photoUploads: 0, pageRequests: traffic, clearedOnExit: true };
  await writeFile(join(artifacts, external ? "verified-remote.json" : localPhoto ? "verified-local-photo.json" : "verified-local.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result)); await context.close();
} finally {
  await browser.close(); if (server) await new Promise(resolve => server.close(resolve));
}
