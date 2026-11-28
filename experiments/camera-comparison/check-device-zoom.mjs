// Run after build.mjs. Chromium supplies its built-in zoomable test camera to the real scan UI.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";

const files = new Map([["/", ["index.html", "text/html; charset=utf-8"]], ["/camera.js", ["camera.js", "text/javascript"]],
  ["/camera.css", ["camera.css", "text/css"]], ["/shell.css", ["shell.css", "text/css"]]]);
const old = process.argv.includes("--before");
const base = new URL(old ? "../../output/playwright/camera-controls/707fb51/" : "../../output/playwright/camera-comparison/public/", import.meta.url);
const server = createServer(async (request, response) => {
  const file = files.get(request.url);
  if (request.method !== "GET" || !file) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": file[1], "cache-control": "no-store" }).end(await readFile(new URL(file[0], base)));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({ channel: "chromium", args: [
  "--use-fake-device-for-media-stream=fps=20,hardware-support=zoom", "--use-fake-ui-for-media-stream",
] });

function measure(video) {
  const track = video.srcObject.getVideoTracks()[0];
  const { zoom } = track.getSettings();
  const range = track.getCapabilities().zoom;
  // Chromium draws the timecode at a fixed position inside each original camera frame.
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(video.videoWidth, 1600);
  canvas.height = Math.min(video.videoHeight, 255);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(video, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  // The virtual camera overlays a flashing square of width 1/16 at each corner.
  const left = Math.ceil(video.videoWidth / 16) + 6;
  let top = canvas.height, bottom = 0;
  for (let y = 12; y < canvas.height - 4; y++) {
    for (let x = left; x < canvas.width - 4; x++) {
      const pixel = (y * canvas.width + x) * 4;
      if (pixels[pixel + 1] < 210) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { zoom, range, size: [video.videoWidth, video.videoHeight], inkHeight: bottom - top + 1 };
}
try {
  for (const allowZoom of [true, false]) {
    const context = await browser.newContext({ viewport: { width: 412, height: 892 } });
    try {
      const page = await context.newPage();
      const attempted = [];
      await context.route(/^https?:/, async route => {
        const r = route.request(), url = new URL(r.url());
        if (r.method() === "GET" && url.origin === origin && files.has(url.pathname)) return route.continue();
        attempted.push(url.origin); await route.abort();
      });
      const dev = await context.newCDPSession(page);
      const { targetInfo } = await dev.send("Target.getTargetInfo");
      await dev.send("Browser.grantPermissions", { origin, browserContextId: targetInfo.browserContextId,
        permissions: allowZoom ? ["videoCapture", "cameraPanTiltZoom"] : ["videoCapture"] });
      await page.goto(origin);
      await page.getByRole("button", { name: "카메라 열기", exact: true }).click();
      const video = page.getByRole("dialog", { name: "제품 스캔" }).locator("video");
      await page.waitForFunction(() => document.querySelector("video")?.videoWidth > 0);
      if (allowZoom) await page.waitForFunction(() => document.querySelector("video").srcObject.getVideoTracks()[0].getCapabilities().zoom?.max === 400);
      const initial = await video.evaluate(measure);
      const slider = page.getByRole("slider", { name: "카메라 줌" });
      if (!allowZoom) {
        assert.equal(initial.range, undefined);
        assert.equal(await slider.count(), 0);
        console.log("Camera permission without zoom: preview open, no zoom control.");
      } else {
        assert.deepEqual(initial.range, { min: 100, max: 400, step: 1 });
        assert.equal(initial.zoom, 100);
        if (old) {
          assert.equal(await slider.count(), 0);
          assert.equal(await page.getByRole("group", { name: "카메라 배율" }).count(), 0);
          console.log(JSON.stringify({ before: initial, controls: 0 }));
        } else {
          await slider.waitFor({ timeout: 5000 });
          const track = await video.evaluateHandle(v => v.srcObject.getVideoTracks()[0]);
          const checkpoint = [];
          for (const value of [200, 300, 100]) {
            if (value === 100) await slider.press("Home");
            else {
              const rect = await slider.boundingBox();
              assert(rect);
              const knobRadius = 8;
              const x = knobRadius + (rect.width - 2 * knobRadius) * (value - 100) / 300;
              await slider.click({ position: { x, y: rect.height / 2 } });
            }
            await page.waitForFunction(expected => {
              const actual = document.querySelector("video").srcObject.getVideoTracks()[0].getSettings().zoom;
              return Math.abs(actual - expected) <= 6;
            }, value, { timeout: 5000 });
            await video.evaluate(v => new Promise(resolve => v.requestVideoFrameCallback(() => v.requestVideoFrameCallback(resolve))));
            const frame = await video.evaluate(measure);
            assert.deepEqual(frame.size, initial.size);
            assert(Math.abs(frame.inkHeight / initial.inkHeight - frame.zoom / 100) < .17, JSON.stringify({ initial, frame }));
            checkpoint.push(frame);
          }
          await slider.focus();
          await page.keyboard.press("ArrowRight");
          await page.waitForFunction(() => document.querySelector("video").srcObject.getVideoTracks()[0].getSettings().zoom === 101);
          assert(await slider.evaluate(node => document.activeElement === node), "The slider must keep keyboard focus while the camera changes zoom");
          await page.keyboard.press("Home");
          await page.waitForFunction(() => document.querySelector("video").srcObject.getVideoTracks()[0].getSettings().zoom === 100);
          assert(await track.evaluate(t => t.readyState === "live" && t === document.querySelector("video").srcObject.getVideoTracks()[0]));
          await page.getByRole("button", { name: "지금 화면 멈춰 보기" }).click();
          const frozen = page.getByRole("dialog", { name: "멈춘 화면 확인" });
          await frozen.getByText(/줌 설정값 100/).waitFor();
          assert.doesNotMatch(await frozen.innerText(), /100×|100배/);
          console.log(JSON.stringify({ initial, checkpoint }));
        }
      }
      assert.deepEqual(attempted, []);
    } finally { await context.close(); }
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
