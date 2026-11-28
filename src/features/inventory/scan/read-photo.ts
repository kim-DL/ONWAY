import { labelReadingSchema, scanReferenceMaxBytes } from "@/domain/inventory-scan";
import { inventoryPhotoBase64 } from "../inventory-photo-picker";
import { callInventory } from "../inventory-repository";
import { encodeScanFrame, frameFromFile } from "./camera-frame";

const prepared = new WeakMap<File, Promise<string | undefined>>();

function referenceJpeg(file: File) {
  let result = prepared.get(file);
  if (!result) {
    result = (async () => {
      const frame = await frameFromFile(file, new AbortController().signal, undefined, 800);
      const photo = await encodeScanFrame(frame, .78);
      return photo.file.size <= scanReferenceMaxBytes ? inventoryPhotoBase64(photo.file) : undefined;
    })().catch(() => undefined);
    prepared.set(file, result);
  }
  return result;
}

export async function readScanPhoto(file: File, requestId: string, retryFailed: boolean, reference: File | undefined, assertCurrent: () => void) {
  assertCurrent();
  const [fileBase64, earlier] = await Promise.all([inventoryPhotoBase64(file), reference && referenceJpeg(reference)]);
  const input = { requestId, contentType: file.type, fileBase64, includeVisual: true, ...(retryFailed && { retryFailed: true }) };
  const call = (options: { includeExpiryMark?: true; referenceJpeg?: string }) => {
    assertCurrent();
    return callInventory("analyzeInventoryProductLabel", { ...input, ...options }, labelReadingSchema, assertCurrent);
  };
  // Older callables reject unfamiliar fields before reserving or analyzing a photograph.
  function previousRevision(error: unknown) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "functions/invalid-argument") throw error;
  }
  if (earlier) {
    try { return await call({ includeExpiryMark: true, referenceJpeg: earlier }); }
    catch (error) { previousRevision(error); }
  }
  try { return await call({ includeExpiryMark: true }); }
  catch (error) { previousRevision(error); }
  return call({});
}
