import { expect, it, vi } from "vitest";
import { edgeDetail, focusRegion, sameFaceSample, sampleFocusPatch } from "./capture-focus";
import { frameArea } from "./camera-frame";
import { newVideoFrame, sampleLiveLabel } from "./live-focus-sample";
import { centerRegion, dragRegion, resizeRegion } from "./region-geometry";
import { paintFocusEdges } from "./focus-guide";

function bars(width: number, height: number, sharp: boolean, halfPeriod = 12) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const wave = Math.sin(x * Math.PI / halfPeriod);
    const level = sharp ? wave > 0 ? 200 : 30 : 115 + wave * 85;
    const i = (y * width + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = level; data[i + 3] = 255;
  }
  return data;
}
it("samples the touched label at the edge of either device orientation", () => {
  expect(focusRegion(720, 1280, { x: 1, y: 1 }, .4)).toEqual([432, 1064, 288, 216]);
  expect(focusRegion(1280, 720, { x: 0, y: 0 }, .25)).toEqual([0, 0, 320, 240]);
});
it("keeps a selected carton and its detail sample inside the original landscape or portrait frame", () => {
  const shelf = { left: .625, top: .125, width: .25, height: .5 };
  expect(frameArea(960, 720, shelf)).toEqual([600, 90, 240, 360]);
  expect(focusRegion(960, 720, { x: 1, y: 0 }, .6, shelf)).toEqual([600, 90, 240, 180]);
  expect(frameArea(720, 1280)).toEqual([0, 0, 720, 1280]);
  expect(frameArea(720, 1280, centerRegion(shelf, 1, 1))).toEqual([540, 640, 180, 640]);
  expect(dragRegion({ x: .875, y: .625 }, { x: .625, y: .125 }, shelf)).toEqual(shelf);
  expect(resizeRegion(shelf, 4)).toEqual({ left: 0, top: 0, width: 1, height: 1 });
});

it("samples a narrow carton at its native pixel size for the autofocus and automatic shutter", () => {
  const context = { canvas: { width: 128, height: 96 }, drawImage: vi.fn(), getImageData: vi.fn() };
  const media = {} as HTMLVideoElement;
  for (const [sourceWidth, sourceHeight, width, height] of [[79, 59.25, 79, 59], [320, 240, 128, 96], [.8, .6, 1, 1]] as const) {
    sampleFocusPatch(context as unknown as CanvasRenderingContext2D, media, [200, 60, sourceWidth, sourceHeight]);
    expect(context.drawImage).toHaveBeenLastCalledWith(media, 200, 60, sourceWidth, sourceHeight, 0, 0, width, height);
    expect(context.getImageData).toHaveBeenLastCalledWith(0, 0, width, height);
  }
});

it("waits for a new camera frame even if the playback clock advances, with a clock fallback", () => {
  const fresh = newVideoFrame();
  let count = 14;
  const video = { currentTime: 1, getVideoPlaybackQuality: () => ({ totalVideoFrames: count }) };
  expect(fresh(video as HTMLVideoElement)).toBe(true);
  video.currentTime = 2;
  expect(fresh(video as HTMLVideoElement)).toBe(false);
  count++;
  expect(fresh(video as HTMLVideoElement)).toBe(true);
  expect(fresh(video as HTMLVideoElement)).toBe(false);
  const fallback = newVideoFrame();
  const clock = { currentTime: 3 };
  expect(fallback(clock as HTMLVideoElement)).toBe(true);
  expect(fallback(clock as HTMLVideoElement)).toBe(false);
  clock.currentTime++;
  expect(fallback(clock as HTMLVideoElement)).toBe(true);
});

it("draws the selected package's visible perimeter detail and keeps its text and adjacent packs clear", () => {
  const width = 128, height = 96, image = bars(width, height, true);
  const overlay = new Uint8ClampedArray(image.length);
  const box = { left: .5, top: .125, width: .375, height: .75 };
  paintFocusEdges(image, width, height, { x: .6875, y: .5 }, overlay, box, true);
  let highlighted = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!overlay[4 * (y * width + x) + 3]) continue;
    highlighted++;
    expect(x).toBeGreaterThanOrEqual(64); expect(x).toBeLessThanOrEqual(112);
    expect(y).toBeGreaterThanOrEqual(12); expect(y).toBeLessThanOrEqual(84);
    expect(x < 74 || x > 102 || y < 27 || y > 69).toBe(true);
  }
  expect(highlighted).toBeGreaterThan(0);
});

it("checks the original strokes at the tapped point without changing the area used for motion", () => {
  const width = 128, height = 96;
  const wide = { data: bars(width, height, false), width, height };
  const native = { data: new Uint8ClampedArray(wide.data.length), width, height };
  for (let i = 0; i < native.data.length; i += 4) {
    const value = Math.floor((i / 4 % width) / 3) % 2 ? 192 : 28;
    native.data.set([value, value, value, 255], i);
  }
  const ctx = { canvas: { width, height }, drawImage: vi.fn(), getImageData: vi.fn().mockReturnValueOnce(wide).mockReturnValue(native) };
  const video = { videoWidth: 800, videoHeight: 1200 } as HTMLVideoElement;
  const point = { x: .95, y: .1 };
  const area = { left: .70, top: .15, width: .25, height: .35 };
  const sample = () => sampleLiveLabel(ctx as unknown as CanvasRenderingContext2D, video, point, area);
  const reading = sample();
  expect(reading.quality).toBe("clear");
  expect(reading.patch).toBe(wide);
  const [left, top, w, h] = reading.region;
  const [, x, y, nw, nh] = ctx.drawImage.mock.lastCall!;
  expect([nw, nh]).toEqual([width, height]);
  expect(x).toBeGreaterThanOrEqual(left);
  expect(y).toBeGreaterThanOrEqual(top);
  expect(x + nw).toBeLessThanOrEqual(left + w);
  expect(y + nh).toBeLessThanOrEqual(top + h);

  ctx.getImageData.mockReturnValue(wide);
  expect(sample().quality).toBe("soft");
  // The label can also look sharp only after downsampling. A blank centre supplies no such evidence.
  const softened = { data: bars(width, height, false, 32), width, height };
  ctx.getImageData.mockReturnValueOnce(native).mockReturnValue(softened);
  expect(sample().quality).toBe("soft");
  const blank = { data: new Uint8ClampedArray(native.data.length), width, height };
  ctx.getImageData.mockReturnValueOnce(native).mockReturnValue(blank);
  expect(sample().quality).toBe("clear");
});

it("distinguishes fine type from softened edges at the same sampling scale", () => {
  const sharp = bars(128, 96, true), soft = bars(128, 96, false);
  expect(edgeDetail(sharp, 128, 96).detail).toBeGreaterThan(edgeDetail(soft, 128, 96).detail);
  expect(edgeDetail(new Uint8ClampedArray(sharp.length), 128, 96)).toEqual({ detail: 0, contrast: 0 });
});
it("recognizes a repeated face despite an exposure shift and distinguishes a new printed area or colour", () => {
  const face = bars(48, 24, true);
  const brighter = face.map((v, i) => i % 4 === 3 ? 255 : v + 15);
  expect(sameFaceSample(face, brighter)).toBe(true);
  const next = face.slice();
  for (let i = 0; i < next.length / 2; i += 4) next[i] = 255 - next[i]!;
  expect(sameFaceSample(face, next)).toBe(false);
  expect(sameFaceSample(next, face)).toBe(false);
  expect(sameFaceSample(face, new Uint8ClampedArray())).toBe(false);
});

it("tracks visible edges near the subject without altering the camera pixels", () => {
  const frame = bars(128, 96, true), original = frame.slice(), overlay = new Uint8ClampedArray(frame.length);
  paintFocusEdges(frame, 128, 96, { x: .75, y: .5 }, overlay);
  const opacity = (x: number, y: number) => overlay[4 * (128 * y + x) + 3]!;
  expect(Array.from({ length: 30 }, (_, i) => opacity(80 + i, 48)).some(alpha => alpha > 0)).toBe(true);
  expect(opacity(12, 48)).toBe(0);
  expect(frame).toEqual(original);
});
