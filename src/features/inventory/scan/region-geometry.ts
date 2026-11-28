import type { PhotoRegion } from "./camera-frame";
type Point = { x: number; y: number };
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));

export function centerRegion(box: PhotoRegion, x: number, y: number): PhotoRegion {
  return { ...box, left: clamp(x - box.width / 2, 0, 1 - box.width), top: clamp(y - box.height / 2, 0, 1 - box.height) };
}
export function resizeRegion(box: PhotoRegion, factor: number) {
  return centerRegion({ ...box, width: clamp(box.width * factor, .05), height: clamp(box.height * factor, .05) },
    box.left + box.width / 2, box.top + box.height / 2);
}
export function dragRegion(first: Point, last: Point, previous: PhotoRegion) {
  const width = Math.abs(first.x - last.x), height = Math.abs(first.y - last.y);
  if (width < .04 && height < .04) return centerRegion(previous, last.x, last.y);
  return centerRegion({ ...previous, width: Math.max(.05, width), height: Math.max(.05, height) },
    (first.x + last.x) / 2, (first.y + last.y) / 2);
}
