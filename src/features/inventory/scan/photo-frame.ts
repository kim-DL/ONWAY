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
