import { expect, it } from "vitest";
import { edgeDetail, focusRegion, sameFaceSample } from "./capture-focus";
import { paintFocusEdges } from "./focus-guide";

function bars(width: number, height: number, sharp: boolean) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const wave = Math.sin(x * Math.PI / 12);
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
