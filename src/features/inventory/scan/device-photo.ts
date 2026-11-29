import { photoPreparationErrorMessage, readCustomerPhotoSource, validateCustomerPhotoFile } from "@/features/customers/customer-photo-preparation";
import { encodeScanFrame, frameFromFile } from "./photo-frame";

/** Copy the camera provider's bytes before releasing its file input. */
export async function prepareDevicePhoto(file: File, signal: AbortSignal, withBarcode = false) {
  const invalid = validateCustomerPhotoFile(file);
  if (invalid) throw new Error(invalid);
  const original = await readCustomerPhotoSource(file, signal).catch((error: unknown) => {
    throw new Error(photoPreparationErrorMessage(error) ?? "사진을 열지 못했어요. 다시 촬영해주세요.");
  });
  const frame = await frameFromFile(original, signal);
  try {
    const [photo, barcode] = await Promise.all([
      encodeScanFrame(frame),
      withBarcode ? import("./camera-decoder").then(({ detectFrameGtin }) => detectFrameGtin(frame, signal)).catch(() => undefined) : undefined,
    ]);
    signal.throwIfAborted();
    return { file: photo.file, original, barcode };
  } finally {
    frame.width = frame.height = 0;
  }
}
