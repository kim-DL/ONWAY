import { afterEach, expect, it, vi } from "vitest";
import { cameraLens, focusPoint } from "./camera-lens";
import { captureLabelFrame, encodeScanFrame } from "./camera-frame";

afterEach(() => vi.unstubAllGlobals());

it("applies focus, light and zoom on one track without losing an accepted setting after a rejected control", async () => {
  vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({ pointsOfInterest: true }) } });
  const applyConstraints = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("unsupported")).mockResolvedValue(undefined);
  const track = { getCapabilities: () => ({ torch: [false, true], focusMode: ["continuous"], zoom: { min: 1, max: 1.8, step: 0.2 } }), getSettings: () => ({ zoom: 1, torch: true }), applyConstraints };
  const lens = cameraLens(track as unknown as MediaStreamTrack);
  expect(lens.hasTorch).toBe(true);
  expect(lens.levels).toEqual([1, 1.8]);
  expect(lens.pointMode).toBe("continuous");
  const first = lens.apply({ torch: true });
  const second = lens.apply({ zoom: 1.8 });
  await first; await expect(second).rejects.toThrow();
  await lens.apply({ focusMode: "continuous" });
  expect(applyConstraints.mock.lastCall?.[0]).toEqual({ advanced: [{ torch: true, focusMode: "continuous" }] });
});

it("leaves unsupported camera controls hidden and ignores taps on the letterbox", () => {
  vi.stubGlobal("navigator", {});
  const lens = cameraLens({ getCapabilities: () => ({ torch: [false] }) } as unknown as MediaStreamTrack);
  expect(lens.hasTorch).toBe(false);
  expect(lens.pointMode).toBeUndefined();
  expect(lens.levels).toEqual([]);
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
