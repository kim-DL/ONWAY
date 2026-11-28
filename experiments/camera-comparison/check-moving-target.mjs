import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const baseline = process.argv.includes("--before"), publicArt = process.argv.includes("--public");
const remote = process.env.CAMERA_TRACKING_PREVIEW;
if (remote && (baseline || publicArt || new URL(remote).protocol !== "https:")) throw Error("Use the preview only for the generated camera scenes.");
const art = [];
const hash = buffer => createHash("sha256").update(buffer).digest("hex");
if (publicArt) {
  const manifest = JSON.parse(await readFile(join(root, "scripts/fixtures/inventory-korean-package-readings.json")));
  for (const id of ["cup", "bowl"]) {
    const entry = manifest.samples.find(item => item.id === id);
    let bytes;
    try { bytes = await readFile(join(root, "output/product-vision-study/nongshim", id + ".jpg")); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      const result = await fetch(entry.image); assert.ok(result.ok); bytes = Buffer.from(await result.arrayBuffer());
    }
    assert.equal(hash(bytes), entry.sha256);
    art.push("data:image/jpeg;base64," + bytes.toString("base64"));
  }
}
const folder = join(root, baseline ? "output/playwright/package-tracking/8fe5a37" : "output/playwright/camera-comparison/public");
const files = new Map([["/", ["index.html", "text/html; charset=utf-8"]], ["/camera.js", ["camera.js", "text/javascript"]],
  ["/camera.css", ["camera.css", "text/css"]], ["/shell.css", ["shell.css", "text/css"]]]);
const server = !remote && createServer(async (request, response) => {
  const entry = files.get(request.url);
  if (!entry || request.method !== "GET") { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": entry[1] });
  response.end(await readFile(join(folder, entry[0])));
});
if (server) await new Promise(yes => server.listen(0, "127.0.0.1", yes));
const origin = remote ? new URL(remote).origin : "http://127.0.0.1:" + server.address().port;
const codes = ["4006381333931", "5901234123457"];
function symbol(code) {
  const odd = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"];
  const parity = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"][+code[0]];
  const invert = bits => [...bits].map(b => b === "1" ? "0" : "1").join("");
  const left = [...code.slice(1, 7)].map((c, i) => parity[i] === "L" ? odd[+c] : [...invert(odd[+c])].reverse().join("")).join("");
  return "101" + left + "01010" + [...code.slice(7)].map(c => invert(odd[+c])).join("") + "101";
}

const browser = await chromium.launch({ channel: "chromium" });
const results = [];
try {
  for (const mode of publicArt ? ["pan"] : ["pan", "removed", "pan-before", "removed-before", "shutter-removed"]) {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const badRequests = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route(/^https?:/, route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && !url.search && files.has(url.pathname) && route.request().method() === "GET") return route.continue();
      badRequests.push(url.pathname); return route.abort();
    });
    await page.addInitScript(({ symbols, mode, art }) => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
        const photos = await Promise.all(art.map(async url => { const picture = new Image(); picture.src = url; await picture.decode(); return picture; }));
        const scale = photos.length ? 2 : 1;
        const scene = document.createElement("canvas"); scene.width = 960 * scale; scene.height = 720 * scale;
        window.trialScene = scene;
        const ctx = scene.getContext("2d"); const stream = scene.captureStream(24), track = stream.getVideoTracks()[0];
        Object.defineProperty(track, "getCapabilities", { value: () => ({}) }); window.trialTrack = track;
        ctx.scale(scale, scale);
        let started = 0;
        window.panShelf = () => { started = performance.now(); };
        document.addEventListener("click", event => {
          if (!started && event.target.closest("button")?.textContent === "비추며 바코드 읽기") window.panShelf();
        }, true);
        const pack = (x, variant) => {
          const y = 115, width = 282, height = 480;
          if (photos.length) {
            ctx.fillStyle = "#f5f1eb"; ctx.fillRect(x, y, width, height);
            const img = photos[variant], ratio = Math.min((width - 20)/img.naturalWidth, (height - 18)/img.naturalHeight);
            const w = img.naturalWidth * ratio, h = img.naturalHeight * ratio;
            ctx.drawImage(img, x + (width-w)/2, y + (height-h)/2, w, h); return;
          }
          ctx.fillStyle = variant ? "#17629d" : "#bd4036"; ctx.fillRect(x, y, width, height);
          ctx.fillStyle = variant ? "#e8f9ec" : "#fff4bf";
          ctx.fillRect(x + 14, y + 15, width - 28, 84);
          ctx.fillStyle = "#1a222c"; ctx.font = "bold 30px sans-serif";
          ctx.fillText(variant ? "BLUE · 밀가루" : "RED · 보리가루", x + 19, y + 68);
          ctx.fillStyle = "#fff"; ctx.font = "bold 21px sans-serif";
          for (let i = 0; i < 8; i++) ctx.fillText((variant ? "WHEAT  500 g" : "BARLEY  250 g") + "   " + (i + 1), x + 23, y + 127 + 27*i);
          ctx.fillStyle = "white"; ctx.fillRect(x + 22, y + 350, 238, 100);
          ctx.fillStyle = "black";
          for (const [i, bit] of [...symbols[variant]].entries()) if (bit === "1") ctx.fillRect(x + 46 + i*2, y + 363, 2, 71);
        };
        function paint() {
          const elapsed = started ? performance.now() - started : 0;
          const shift = mode.startsWith("pan") ? Math.round(312 * Math.min(1, elapsed / 1850)) : elapsed >= 150 ? 312 : 0;
          ctx.fillStyle = "#626864"; ctx.fillRect(0, 0, 960, 720);
          ctx.fillStyle = "#a5aaa4"; ctx.fillRect(0, 599, 960, 23);
          pack(33 + shift, 1);
          if (mode.startsWith("pan") || shift === 0) pack(345 + shift, 0);
          window.trialSettled = started > 0 && elapsed > 2600;
        }
        paint(); const timer = setInterval(() => track.readyState === "ended" ? clearInterval(timer) : paint(), 42);
        return stream;
      } });
    }, { symbols: codes.map(symbol), mode, art });
    await page.goto(origin);
    await page.getByRole("button", { name: "카메라 열기", exact: true }).click();
    const camera = page.getByRole("dialog", { name: "제품 스캔" });
    await camera.getByRole("button", { name: "한 제품 선택" }).click();
    const pad = camera.getByRole("button", { name: /^읽을 제품 범위,/ });
    await pad.scrollIntoViewIfNeeded();
    const rect = await pad.boundingBox();
    const dragTo = (x, y) => page.mouse.move(rect.x + rect.width * x / 960, rect.y + rect.height * y / 720);
    await dragTo(351, 122); await page.mouse.down(); await dragTo(621, 582); await page.mouse.up();
    const position = () => pad.locator("span").evaluate(s => parseFloat(s.style.left) / 100);
    const start = await position();
    const chosenBox = await pad.locator("span").evaluate(s => {
      const f = key => parseFloat(s.style[key])/100;
      return { left: f("left"), top: f("top"), width: f("width"), height: f("height") };
    });
    if (mode.endsWith("-before") || mode === "shutter-removed") {
      await page.evaluate(() => window.panShelf());
      await page.waitForFunction(() => window.trialSettled);
    }
    if (mode === "shutter-removed") {
      await camera.getByRole("button", { name: "사진 촬영", exact: true }).click();
      if (!baseline) {
        const frozen = page.getByRole("dialog", { name: "멈춘 화면 확인" });
        await frozen.getByText(/읽으려던 제품인지 확인/).waitFor();
        assert.equal(await page.getByRole("heading", { name: "촬영한 화면" }).count(), 0);
        await frozen.getByRole("button", { name: "이 화면으로 판독" }).click();
      }
      await page.getByText("읽은 바코드 " + codes[1], { exact: true }).waitFor();
      assert.deepEqual(badRequests, []); assert.deepEqual(errors, []);
      results.push({ scene: mode, staffConfirmationBeforeReadingNeighbour: !baseline, uploads: 0 });
      await page.close(); continue;
    }
    await camera.getByRole("button", { name: "비추며 바코드 읽기" }).click();
    await page.waitForFunction(() => window.trialSettled);
    const result = camera.getByRole("button", { name: "촬영 결과 보기" });
    const lost = camera.getByRole("status").filter({ hasText: /선택한 포장을 찾지 못했어요/ });
    const expectLost = mode.startsWith("removed") && !baseline;
    if (expectLost) {
      await lost.waitFor({ timeout: 12000 });
      // Hold the legible neighbour still for longer than a normal successful capture.
      await page.waitForFunction(() => document.querySelector("video").currentTime > 5);
      assert.equal(await result.count(), 0);
    } else await result.waitFor({ timeout: 15000 });
    const end = await position();
    const status = await camera.getByRole("status").allTextContents();
    const read = status.join(" ").match(/읽은 바코드\s+(\d+)/)?.[1] ?? null;
    if (publicArt) {
      assert.ok(Math.abs((end-start)*960 - (baseline ? 0 : 312)) < 13);
      assert.equal(read, null);
      await result.click();
      const download = page.waitForEvent("download");
      await page.getByRole("link", { name: "이 사진 저장" }).click();
      const chunks = []; for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
      const jpeg = Buffer.concat(chunks);
      const samples = await page.evaluate(b => [0, 312/960].map(shift => {
        const s = window.trialScene, c = document.createElement("canvas"); c.width = 48; c.height = 64;
        c.getContext("2d").drawImage(s, (b.left + shift)*s.width, b.top*s.height, b.width*s.width, b.height*s.height, 0, 0, 48, 64);
        return c.toDataURL("image/png").split(",")[1];
      }), chosenBox);
      const small = file => sharp(file).resize(48, 64, { fit: "fill" }).removeAlpha().raw().toBuffer();
      const actual = await small(jpeg), differences = [];
      for (const sample of samples) {
        const wanted = await small(Buffer.from(sample, "base64"));
        differences.push(actual.reduce((sum, value, i) => sum + Math.abs(value-wanted[i]), 0)/actual.length);
      }
      assert.ok(differences[baseline ? 0 : 1] + 5 < differences[baseline ? 1 : 0], "Saved pixels must belong to the expected photograph: " + differences);
      const output = join(root, "output/playwright/package-tracking");
      await mkdir(output, { recursive: true });
      await writeFile(join(output, baseline ? "public-before.jpg" : "public-after.jpg"), jpeg);
      assert.deepEqual(badRequests, []); assert.deepEqual(errors, []);
      const metadata = await sharp(jpeg).metadata();
      results.push({ selected: "cup", captured: baseline ? "bowl" : "cup", dimensions: [metadata.width, metadata.height],
        differences: differences.map(d=>+d.toFixed(2)), sha256: hash(jpeg), uploads: 0 });
      await page.close(); continue;
    }
    assert.equal(read, baseline ? codes[1] : mode.startsWith("pan") ? codes[0] : null, JSON.stringify({ mode, status, start, end }));
    if (!baseline && mode.startsWith("pan")) assert.ok(Math.abs((end - start) * 960 - 312) < 13, "The outline must move with the chosen package.");
    assert.equal(await page.evaluate(() => window.trialTrack.readyState), "live");
    if (expectLost) {
      await camera.getByRole("button", { name: "범위 다시 맞추기" }).click();
      await camera.getByRole("button", { name: "비추며 바코드 읽기" }).click();
      await camera.getByText("읽은 바코드 " + codes[1], { exact: true }).waitFor();
    }
    assert.deepEqual(badRequests, []); assert.deepEqual(errors, []);
    results.push({ scene: mode, chosen: codes[0], read, borderTravelPx: Math.round((end-start)*960), neighbouringPackageReadAfterReselect: expectLost, uploads: 0 });
    await page.close();
  }
  console.log(JSON.stringify({ source: remote ? "preview" : "loopback", baseline, results }));
} finally {
  await browser.close(); if (server) await new Promise(done => server.close(done));
}
