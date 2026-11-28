import { describe, expect, it } from "vitest";
import { trackTemplate } from "./package-tracking";

const width = 104, height = 72, left = 41, top = 23, packWidth = 12, packHeight = 25;
const selection = { left: left / width, top: top / height, width: packWidth / width, height: packHeight / height };

function image(positions: number[], exposure = 1) {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(90);
  for (const start of positions) {
    for (let y = 0; y < packHeight; y++) for (let x = 0; x < packWidth; x++) {
      const i = 4 * ((top + y) * width + start + x);
      data[i] = (80 + ((x * 79 + y * 43 + x*y) % 175)) * exposure;
      data[i + 1] = (35 + ((x * 13 + y * 97) % 155)) * exposure;
      data[i + 2] = (25 + ((x * 83 + y * 67) % 165)) * exposure;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

describe("matching the package chosen in the viewfinder", () => {
  it("keeps the original coordinates at rest and follows printed details under a change in light", () => {
    const first = image([left]);
    const locate = trackTemplate(first, selection);
    expect(locate(first)).toBe(selection);
    const moved = locate(image([left + 6], .86));
    expect(moved?.left).toBeCloseTo((left + 6) / width);
    expect(moved?.top).toBeCloseTo(top / height);
    expect(locate(image([left + 6], .86))).toBe(moved);
  });
  it("holds for two matching facings, occlusion and rotation, and finds the original again", () => {
    const first = image([left]);
    const locate = trackTemplate(first, selection);
    expect(locate(image([left - 8, left + 8]))).toBeNull();
    expect(locate(image([]))).toBeNull();
    expect(locate({ ...first, width: height, height: width })).toBeNull();
    expect(locate(image([left - 7]))?.left).toBeCloseTo((left - 7) / width);
  });
  it("asks for a new selection if the original has too few landmarks", () => {
    expect(trackTemplate(image([]), selection)(image([left]))).toBeNull();
    const tiny = { ...selection, width: .014, height: .025 };
    expect(trackTemplate(image([left]), tiny)(image([left]))).toBeNull();
  });
});
