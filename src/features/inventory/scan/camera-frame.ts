import { drawFrame, frameFromFile, type PhotoRegion } from "./photo-frame";
export * from "./photo-frame";

export type AimState = "searching" | "moving" | "steady" | "dark" | "glare";

export interface AimSample {
  pixels: Uint8ClampedArray;
  settledFrames: number;
  aimStrength: number;
  focusX: number;
  focusY: number;
  state: AimState;
}

/** Only the small viewfinder sample is compared. No frames leave the device here. */
export function sampleAim(rgba: Uint8ClampedArray, width: number, previous?: AimSample): AimSample {
  const pixels = new Uint8ClampedArray(rgba.length / 4);
  let light = 0;
  let edges = 0;
  let movement = 0;
  let weightedX = 0;
  let weightedY = 0;
  for (let index = 0; index < pixels.length; index += 1) {
    const offset = index * 4;
    const level = (rgba[offset]! + 2 * rgba[offset + 1]! + rgba[offset + 2]!) / 4;
    pixels[index] = level;
    light += level;
    if (index % width) {
      const edge = Math.abs(level - pixels[index - 1]!);
      edges += edge;
      weightedX += edge * (index % width + 0.5) / width;
      weightedY += edge * (Math.floor(index / width) + 0.5) * width / pixels.length;
    }
    if (previous) movement += Math.abs(level - previous.pixels[index]!);
  }
  const meanLight = light / pixels.length;
  const texture = edges / pixels.length;
  const drifting = movement / pixels.length > 7;
  const settledFrames = previous && !drifting ? previous.settledFrames + 1 : 0;
  let state: AimState = "searching";
  if (meanLight < 36) state = "dark";
  else if (meanLight > 236 && texture < 6) state = "glare";
  else if (drifting) state = "moving";
  else if (texture > 2.5 && settledFrames >= 2) state = "steady";
  const aimStrength = state === "dark" || state === "glare" ? 0
    : Math.min(1, texture / 12) * Math.max(0, 1 - movement / pixels.length / 60);
  // Nudge the guide toward visible detail while keeping the whole package inside the frame.
  const focus = (weighted: number, last = 0) => last * 0.5 + (aimStrength > 0.12 ? (weighted / edges - 0.5) * 10 : 0);
  return { pixels, state, settledFrames, aimStrength, focusX: focus(weightedX, previous?.focusX), focusY: focus(weightedY, previous?.focusY) };
}

export function captureVideoFrame(video: HTMLVideoElement, area?: PhotoRegion | null) {
  return drawFrame(video, video.videoWidth, video.videoHeight, Math.max(video.videoWidth, video.videoHeight), area);
}

/** Prefer a camera still for small print. Freeze the shutter frame in case the still is unavailable or late. */
export async function captureLabelFrame(video: HTMLVideoElement, track: MediaStreamTrack, signal: AbortSignal, point = { x: .5, y: .5 }, onShutter?: (frame: HTMLCanvasElement) => void) {
  const videoEdge = Math.max(video.videoWidth, video.videoHeight);
  const fallback: { frame: HTMLCanvasElement; original?: Blob } = { frame: captureVideoFrame(video) };
  if (signal.aborted) return fallback;
  onShutter?.(fallback.frame);
  if (typeof ImageCapture !== "function") return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const deadline = new Promise<null>(resolve => {
      cancel = () => resolve(null);
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(cancel, 1500);
    });
    const still = await Promise.race([new ImageCapture(track).takePhoto(), deadline]);
    if (!still?.size || signal.aborted) return fallback;
    const frame = await frameFromFile(still, signal, undefined, Math.max(2400, videoEdge));
    if (signal.aborted || frame.width * frame.height < fallback.frame.width * fallback.frame.height) return fallback;
    const { preferShutterFrame } = await import("./capture-focus");
    if (signal.aborted || preferShutterFrame(fallback.frame, frame, point)) return fallback;
    return { frame, original: still };
  } catch { return fallback; }
  finally {
    clearTimeout(timer);
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}
