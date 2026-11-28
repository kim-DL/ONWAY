import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type { CameraPoint } from "./capture-focus";
import { useLiveFocus } from "./use-live-focus";
import type { PhotoRegion } from "./camera-frame";
import type { cameraLens } from "./camera-lens";
import styles from "./focus-guide.module.css";

/** Sobel edges near the selected area are drawn on a separate, transparent canvas. */
export function paintFocusEdges(rgba: Uint8ClampedArray, width: number, height: number, target: CameraPoint, out: Uint8ClampedArray, area?: PhotoRegion | null, perimeterOnly = false) {
  out.fill(0);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (rgba[4 * i]! + 2 * rgba[4 * i + 1]! + rgba[4 * i + 2]!) / 4;
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
    const nx = x / width, ny = y / height;
    let distance = ((nx - target.x) / .43) ** 2 + ((ny - target.y) / .42) ** 2;
    if (area) {
      const ax = (nx - area.left) / area.width, ay = (ny - area.top) / area.height;
      const margin = Math.min(ax, 1 - ax, ay, 1 - ay);
      if (margin < 0) continue;
      distance = perimeterOnly ? margin * 5 : .25;
    }
    if (distance >= 1) continue;
    const i = y * width + x;
    const gx = gray[i + 1 - width]! + 2 * gray[i + 1]! + gray[i + 1 + width]!
      - gray[i - 1 - width]! - 2 * gray[i - 1]! - gray[i - 1 + width]!;
    const gy = gray[i + width - 1]! + 2 * gray[i + width]! + gray[i + width + 1]!
      - gray[i - width - 1]! - 2 * gray[i - width]! - gray[i - width + 1]!;
    const edge = Math.max(Math.abs(gx), Math.abs(gy));
    if (edge < 180) continue;
    const k = 4 * i;
    out[k] = 96;
    out[k + 1] = 246;
    out[k + 2] = 192;
    out[k + 3] = Math.round(Math.min(180, (edge - 140) * .56) * (1 - distance));
  }
}

function sceneIsSteady(previous: Uint8ClampedArray | undefined, current: Uint8ClampedArray) {
  if (previous?.length !== current.length) return false;
  let difference = 0, count = 0;
  for (let i = 0; i < current.length; i += 76) {
    difference += Math.abs(previous[i]! + 2 * previous[i + 1]! + previous[i + 2]!
      - current[i]! - 2 * current[i + 1]! - current[i + 2]!) / 4;
    count++;
  }
  return count > 0 && difference / count < 8;
}

export default function FocusGuide({ video, target, showEdges, area, lens, lastTouchRef }: {
  video: RefObject<HTMLVideoElement | null>; target: RefObject<CameraPoint>; showEdges: boolean; area: PhotoRegion | null;
  lens: ReturnType<typeof cameraLens>; lastTouchRef: RefObject<number>;
}) {
  const sampling = useLiveFocus();
  const overlay = useRef<HTMLCanvasElement>(null);
  const [soft, setSoft] = useState(false);
  const controls = useEffectEvent(() => ({ lens, area, showEdges }));
  useEffect(() => {
    const scene = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const patch = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const graphics = overlay.current?.getContext("2d");
    if (!scene || !patch || !graphics) return;
    patch.canvas.width = 128;
    patch.canvas.height = 96;
    const fresh = sampling.newVideoFrame();
    let stableSoft = 0, attempts = 0, lastAttempt = -10000;
    let restore: ReturnType<typeof setTimeout> | undefined;
    let previous: Uint8ClampedArray | undefined, previousPoint: CameraPoint | undefined, previousArea: PhotoRegion | null;
    const timer = window.setInterval(() => {
      const media = video.current;
      if (!media?.videoWidth || !media.videoHeight || media.readyState < 2 || media.paused || document.hidden || !fresh(media)) return;
      const { lens, area, showEdges } = controls();
      try {
        const scale = 192 / Math.max(media.videoWidth, media.videoHeight);
        const width = Math.max(1, Math.round(media.videoWidth * scale));
        const height = Math.max(1, Math.round(media.videoHeight * scale));
        if (scene.canvas.width !== width || scene.canvas.height !== height) {
          scene.canvas.width = graphics.canvas.width = width;
          scene.canvas.height = graphics.canvas.height = height;
          previous = undefined;
        }
        scene.drawImage(media, 0, 0, width, height);
        const image = scene.getImageData(0, 0, width, height);
        const point = target.current;
        const { patch: detail, quality } = sampling.sampleLiveLabel(patch, media, point, area);
        const motionPixels = area ? detail.data : image.data;
        const sameTarget = previousPoint === point && previousArea === area;
        const steady = sameTarget && sceneIsSteady(previous, motionPixels);
        stableSoft = steady && quality === "soft" ? stableSoft + 1 : 0;
        setSoft(stableSoft >= 3);
        const now = performance.now(), lastTouch = lastTouchRef.current;
        if (!sameTarget || quality === "clear" || (!steady && now - lastAttempt > 2500)) attempts = 0;
        const request = stableSoft >= 3 && attempts < 2 && now - lastAttempt > 6500 && now - lastTouch > 4000 && lens.focusRequest(point);
        if (request) {
          lastAttempt = now;
          attempts++;
          void lens.apply(request).catch(() => {});
          if (lens.pointMode === "single-shot" && lens.continuous) {
            clearTimeout(restore);
            restore = setTimeout(() => {
              if (lastTouchRef.current === lastTouch) void lens.apply(lens.resumeFocus).catch(() => {});
            }, 1600);
          }
        }
        previous = motionPixels;
        previousPoint = point;
        previousArea = area;
        if (showEdges || area) {
          const out = graphics.createImageData(width, height);
          paintFocusEdges(image.data, width, height, point, out.data, area, !showEdges);
          graphics.putImageData(out, 0, 0);
        }
      } catch { /* Dimensions may change while a lens switches. */ }
    }, 300);
    return () => { clearInterval(timer); clearTimeout(restore); graphics.clearRect(0, 0, graphics.canvas.width, graphics.canvas.height); };
  }, [video, target, lastTouchRef, sampling]);
  return <><canvas ref={overlay} hidden={!showEdges && !area} aria-hidden="true" className={styles.edges} />{soft && <span className={styles.advice} role="status">{lens.canPoint ? "글씨가 흐려 보여요. 조금 물러나서 글씨를 눌러보세요." : "글씨가 흐려 보여요. 조금 물러나거나 기본 카메라로 찍어 주세요."}</span>}</>;
}
