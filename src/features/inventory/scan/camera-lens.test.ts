import { afterEach, expect, it, vi } from "vitest";
import { cameraLens, focusPoint } from "./camera-lens";
import { zoomLevels } from "./camera-zoom";
import { lensReport } from "./lens-details";
import { captureLabelFrame, encodeScanFrame } from "./camera-frame";

afterEach(() => vi.unstubAllGlobals());

it("applies focus, light and zoom on one track without losing an accepted setting after a rejected control", async () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  const applyConstraints = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("unsupported")).mockResolvedValue(undefined);
  const track = { getCapabilities: () => ({ torch: [false, true], focusMode: ["continuous"], zoom: { min: 1, max: 1.8, step: 0.2 } }), getSettings: () => ({ zoom: 1, torch: true }), applyConstraints };
  const lens = cameraLens(track as unknown as MediaStreamTrack);
  expect(lens.hasTorch).toBe(true);
  expect(zoomLevels(lens.range)).toEqual([1, 1.8]);
  expect(lens.pointMode).toBe("continuous");
  const first = lens.apply({ torch: true });
  const second = lens.apply({ zoom: 1.8 });
  await first; await expect(second).rejects.toThrow();
  await lens.apply({ focusMode: "continuous" });
  expect(applyConstraints.mock.lastCall?.[0]).toEqual({ advanced: [{ torch: true, focusMode: "continuous" }] });
});

it("keeps metering the tapped label when single-shot returns to continuous focus", async () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  const applyConstraints = vi.fn().mockResolvedValue(undefined);
  const lens = cameraLens({ getCapabilities: () => ({ focusMode: ["continuous", "single-shot"] }), applyConstraints } as unknown as MediaStreamTrack);
  const point = { x: .76, y: .28 };
  await lens.apply(lens.focusRequest(point)!);
  await lens.apply(lens.resumeFocus);
  expect(applyConstraints.mock.lastCall?.[0]).toEqual({ advanced: [{ focusMode: "continuous", pointsOfInterest: [point] }] });
});

it("keeps the label's metering point when the preview acknowledges only continuous focus", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  try {
    const changes: Array<{ focusMode?: string; pointsOfInterest?: { x: number; y: number }[]; zoom?: number }> = [];
    let zoom = 1;
    const lens = cameraLens({
      getCapabilities: () => ({ focusMode: ["single-shot", "continuous"], zoom: { min: 1, max: 3 } }),
      getSettings: () => ({ focusMode: "continuous", zoom }),
      applyConstraints: async ({ advanced }: { advanced: typeof changes }) => {
        const next = advanced[0]!;
        changes.push(next);
        if (next.zoom) zoom = next.zoom;
      },
    } as unknown as MediaStreamTrack);
    const point = { x: .72, y: .37 };
    const focus = lens.apply(lens.focusRequest(point)!);
    await vi.runAllTimersAsync();
    expect(await focus).toBe(true);
    expect(changes.map(change => change.focusMode)).toEqual(["single-shot", "continuous"]);
    await lens.apply({ zoom: 2 });
    expect(changes.at(-1)).toEqual({ focusMode: "continuous", pointsOfInterest: [point], zoom: 2 });
    const secondPoint = { x: .4, y: .5 };
    await lens.apply(lens.read().focusRequest(secondPoint)!);
    expect(changes.at(-1)).toEqual({ focusMode: "continuous", pointsOfInterest: [secondPoint], zoom: 2 });
  } finally { vi.useRealTimers(); }
});

it("retries a rejected single-shot setting without retrying a camera permission denial", async () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  const applyConstraints = vi.fn().mockRejectedValueOnce(new DOMException("preview", "OverconstrainedError")).mockResolvedValue(undefined);
  const track = { getCapabilities: () => ({ focusMode: ["single-shot", "continuous"] }),
    getSettings: () => ({ focusMode: "continuous" }), applyConstraints } as unknown as MediaStreamTrack;
  const point = { x: .68, y: .35 };
  const lens = cameraLens(track);
  expect(await lens.apply(lens.focusRequest(point)!)).toBe(true);
  expect(applyConstraints.mock.lastCall?.[0]).toEqual({ advanced: [{ focusMode: "continuous", pointsOfInterest: [point] }] });

  const denied = new DOMException("permission", "NotAllowedError");
  applyConstraints.mockClear().mockRejectedValueOnce(denied);
  const reopened = cameraLens(track);
  await expect(reopened.apply(reopened.focusRequest(point)!)).rejects.toBe(denied);
  expect(applyConstraints).toHaveBeenCalledOnce();
});

it("reports driver zoom units without labeling them as magnification", () => {
  vi.stubGlobal("navigator", {});
  const track = { getCapabilities: () => ({ zoom: { min: 100, max: 400, step: 1 } }),
    getSettings: () => ({ zoom: 200 }) } as unknown as MediaStreamTrack;
  const report = lensReport(track, 1, "640 × 480");
  expect(report).toContain("줌 설정값 100~400 · 현재 200");
  expect(report).not.toContain("배");
});

it("reports the current lens settings without sharing camera or group identifiers", () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  let zoom = 1;
  const track = { label: "후면", getCapabilities: () => ({ zoom: { min: 1, max: 3 }, focusMode: ["continuous"] }),
    getSettings: () => ({ width: 1280, height: 720, zoom, focusMode: "continuous", deviceId: "private-camera", groupId: "private-group" }) };
  const describe = () => lensReport(track as unknown as MediaStreamTrack, 2, "");
  expect(describe()).toContain("영상 1280 × 720 · 줌 1~3배 · 현재 1배");
  zoom = 3;
  expect(describe()).toContain("현재 3배 · 초점 연속 · 현재 연속 · 지점 지정 요청 가능");
  expect(describe()).not.toContain("private-");
  const unavailable = { getCapabilities() { throw new Error("unavailable"); } };
  expect(lensReport(unavailable as unknown as MediaStreamTrack, 0, "")).toContain("초점 모드 미제공 · 지점 지정 미제공 · 렌즈 목록 미제공");
});

it("leaves unsupported camera controls hidden and ignores taps on the letterbox", () => {
  vi.stubGlobal("navigator", {});
  const lens = cameraLens({ getCapabilities: () => ({ torch: [false] }) } as unknown as MediaStreamTrack);
  expect(lens.hasTorch).toBe(false);
  expect(lens.pointMode).toBeUndefined();
  expect(zoomLevels(lens.range)).toEqual([]);
  const video = { videoWidth: 1920, videoHeight: 1080, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }) } as HTMLVideoElement;
  expect(focusPoint(video, 300, 200)).toEqual({ x: .75, y: .5 });
  expect(focusPoint(video, 100, 10)).toBeNull();
});

it("can meter a tapped point when the browser exposes the point control independently of focus modes", () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  const lens = cameraLens({ getCapabilities: () => ({}), getSettings: () => ({ pointsOfInterest: [] }) } as unknown as MediaStreamTrack);
  expect(lens.canPoint).toBe(true);
});

it("can reacquire auto focus on cameras with a single-shot mode but no point-of-interest control", () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({}) } });
  const lens = cameraLens({ getCapabilities: () => ({ focusMode: ["single-shot", "continuous"] }) } as unknown as MediaStreamTrack);
  expect(lens.canPoint).toBe(false);
  expect(lens.focusRequest({ x: .25, y: .75 })).toEqual({ focusMode: "single-shot" });
  expect(lens.resumeFocus).toEqual({ focusMode: "continuous" });
});
it("crops the original sensor pixels before the full-photo transfer limit", async () => {
  const context = { fillRect: vi.fn(), drawImage: vi.fn() };
  const canvas = { width: 0, height: 0, getContext: () => context };
  const photo = { width: 4800, height: 3200, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", () => Promise.resolve(photo));
  vi.stubGlobal("document", { createElement: () => canvas });
  const { frameFromFile } = await import("./camera-frame");
  const frame = await frameFromFile(new Blob(), new AbortController().signal, { left: 0.2, top: 0.5, width: 0.25, height: 0.1 });
  expect([frame.width, frame.height]).toEqual([1200, 320]);
  expect(context.drawImage).toHaveBeenCalledWith(photo, 960, 1600, 1200, 320, 0, 0, 1200, 320);
  expect(photo.close).toHaveBeenCalled();
});

it("freezes the actual video pixels at JPEG quality 0.95 and retains them when a smaller upload is needed", async () => {
  const quality: number[] = [];
  const oversized = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/jpeg" });
  const small = new Blob(["jpeg"], { type: "image/jpeg" });
  vi.stubGlobal("ImageCapture", undefined);
  vi.stubGlobal("document", { createElement: () => ({
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob(done: (blob: Blob) => void, _mime: string, q: number) { quality.push(q); done(q === 0.95 ? oversized : small); },
  }) });
  const live = { videoWidth: 3840, videoHeight: 2160, clientWidth: 320, clientHeight: 180 } as HTMLVideoElement;
  const capture = await captureLabelFrame(live, {} as MediaStreamTrack, new AbortController().signal);
  expect([capture.frame.width, capture.frame.height]).toEqual([3840, 2160]);
  const encoded = await encodeScanFrame(capture.frame);
  expect(quality).toEqual([0.95, 0.88]);
  expect(encoded.file.size).toEqual(small.size);
  expect(encoded.original).toBe(oversized);
});

it("uses the frozen shutter frame when still photography fails or the stream is closed", async () => {
  const frame = { getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }) };
  vi.stubGlobal("document", { createElement: () => frame });
  const live = { videoWidth: 1280, videoHeight: 960 } as HTMLVideoElement;
  const track = {} as MediaStreamTrack;
  const controller = new AbortController();
  vi.stubGlobal("ImageCapture", class { takePhoto() { return Promise.reject(new Error("unsupported")); } });
  expect((await captureLabelFrame(live, track, controller.signal)).frame).toBe(frame);
  vi.stubGlobal("ImageCapture", class { takePhoto() { return new Promise(() => {}); } });
  const shutter = vi.fn();
  const pending = captureLabelFrame(live, track, controller.signal, undefined, shutter);
  expect(shutter).toHaveBeenCalledOnce();
  expect(shutter).toHaveBeenCalledWith(frame);
  controller.abort();
  expect((await pending).frame).toBe(frame);
});
