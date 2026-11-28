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

export function fitFrame(width: number, height: number, maxEdge: number) {
  if (width < 1 || height < 1) throw new Error("사진 크기를 확인하지 못했어요.");
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export type PhotoRegion = { left: number; top: number; width: number; height: number };

export function frameArea(width: number, height: number, region?: PhotoRegion | null): [number, number, number, number] {
  const x = region ? Math.max(0, Math.min(width - 1, Math.floor(region.left * width))) : 0;
  const y = region ? Math.max(0, Math.min(height - 1, Math.floor(region.top * height))) : 0;
  const cropWidth = region ? Math.max(1, Math.min(width - x, Math.round(region.width * width))) : width;
  const cropHeight = region ? Math.max(1, Math.min(height - y, Math.round(region.height * height))) : height;
  return [x, y, cropWidth, cropHeight];
}

export function drawFrame(source: CanvasImageSource, width: number, height: number, maxEdge = 2400, region?: PhotoRegion | null) {
  const [x, y, cropWidth, cropHeight] = frameArea(width, height, region);
  const canvas = document.createElement("canvas");
  const fitted = fitFrame(cropWidth, cropHeight, maxEdge);
  canvas.width = fitted.width;
  canvas.height = fitted.height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("사진을 준비하지 못했어요. 카메라를 다시 열어주세요.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, x, y, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function captureVideoFrame(video: HTMLVideoElement, area?: PhotoRegion | null) {
  return drawFrame(video, video.videoWidth, video.videoHeight, Math.max(video.videoWidth, video.videoHeight), area);
}

function abortError() { return new DOMException("촬영을 닫았어요.", "AbortError"); }

export async function frameFromFile(source: Blob, signal: AbortSignal, region?: PhotoRegion, maxEdge = 2400) {
  if (signal.aborted) throw abortError();
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(source);
      try {
        if (signal.aborted) throw abortError();
        return drawFrame(bitmap, bitmap.width, bitmap.height, maxEdge, region);
      } finally { bitmap.close(); }
    } catch (error) { if (signal.aborted) throw error; }
  }
  const url = URL.createObjectURL(source);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        image.onload = null;
        image.onerror = null;
        signal.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve();
      };
      const cancel = () => finish(abortError());
      image.onload = () => finish();
      image.onerror = () => finish(new Error("이 기기에서 사진을 열 수 없어요. JPEG나 PNG 사진을 선택해주세요."));
      signal.addEventListener("abort", cancel, { once: true });
      image.src = url;
    });
    return drawFrame(image, image.naturalWidth, image.naturalHeight, maxEdge, region);
  } finally { URL.revokeObjectURL(url); }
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

function jpegBlob(frame: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    frame.toBlob((blob) => {
      if (!blob || !blob.size) { reject(new Error("사진을 준비하지 못했어요. 다시 촬영해주세요.")); return; }
      resolve(blob);
    }, "image/jpeg", quality);
  });
}

export async function encodeScanFrame(frame: HTMLCanvasElement, quality = 0.95) {
  const full = await jpegBlob(frame, quality);
  const limit = 5 * 1024 * 1024;
  let upload = full;
  // The review may need the original pixels even when the callable needs a smaller JPEG.
  if (upload.size > limit) upload = await jpegBlob(drawFrame(frame, frame.width, frame.height, 2400), 0.88);
  if (upload.size > limit) upload = await jpegBlob(drawFrame(frame, frame.width, frame.height, 1800), 0.82);
  const file = new File([upload], "제품-스캔.jpg", { type: "image/jpeg" });
  return { file, ...(upload !== full && { original: full }) };
}

export async function frameToFile(frame: HTMLCanvasElement) {
  return (await encodeScanFrame(frame, 0.9)).file;
}
