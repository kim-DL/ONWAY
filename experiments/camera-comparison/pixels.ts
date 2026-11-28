export type Point = { x: number; y: number };
export type Shot = {
  image: HTMLCanvasElement;
  width: number;
  height: number;
  point: Point;
  lens?: string;
};

export const cropWidth = 280;
export const cropHeight = 96;
export const centre = { x: .5, y: .5 };

export function drawCrop(context: CanvasRenderingContext2D, shot: Shot, left = 0, top = 0) {
  const width = Math.min(cropWidth, shot.width);
  const height = Math.min(cropHeight, shot.height);
  const x = Math.max(0, Math.min(shot.width - width, Math.round(shot.point.x * shot.width - width / 2)));
  const y = Math.max(0, Math.min(shot.height - height, Math.round(shot.point.y * shot.height - height / 2)));
  context.fillStyle = "#edf1f4";
  context.fillRect(left, top, cropWidth, cropHeight);
  const destX = left + Math.floor((cropWidth - width) / 2);
  const destY = top + Math.floor((cropHeight - height) / 2);
  context.clearRect(destX, destY, width, height);
  context.drawImage(shot.image, x, y, width, height, destX, destY, width, height);
}

export async function openDeviceShot(blob: Blob): Promise<Shot> {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    // Decode the whole oriented photo once so every selection and the exported PNG sample the same pixels.
    const frame = document.createElement("canvas");
    frame.width = image.naturalWidth;
    frame.height = image.naturalHeight;
    const ctx = frame.getContext("2d");
    if (!ctx) throw new Error();
    ctx.drawImage(image, 0, 0);
    if (ctx.isContextLost?.()) throw new Error();
    return { image: frame, width: frame.width, height: frame.height, point: centre };
  } catch {
    throw new Error("이 기기에서 사진을 열지 못했어요. JPEG로 찍은 사진을 선택해 주세요.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
