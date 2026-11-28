import { getFirebaseClientServices } from "@/lib/firebase/client";
import { inventoryAccessGeneration, inventoryAuthenticationError } from "../inventory-access-boundary";
import { barcodeMatchSchema, boundBarcodeResult, foodSearchResult, labelReadingSchema, type FoodQuery,
  type ScanBarcodeLink } from "@/domain/inventory-scan";
import { callInventory } from "../inventory-repository";
import { inventoryPhotoBase64 } from "../inventory-photo-picker";

export const scanRepository = {
  analyze: async (file: File, requestId: string, retryFailed: boolean) => {
    const generation = inventoryAccessGeneration();
    const uid = getFirebaseClientServices()?.auth.currentUser?.uid;
    const fileBase64 = await inventoryPhotoBase64(file);
    const input = { requestId, contentType: file.type, fileBase64, includeVisual: true, ...(retryFailed ? { retryFailed: true } : {}) };
    const assertCurrent = () => {
      if (!uid || uid !== getFirebaseClientServices()?.auth.currentUser?.uid || generation !== inventoryAccessGeneration()) throw inventoryAuthenticationError();
    };
    try {
      return await callInventory("analyzeInventoryProductLabel", { ...input, includeExpiryMark: true }, labelReadingSchema, assertCurrent);
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "functions/invalid-argument") throw error;
      // A previous callable rejects the optional field before analyzing the photo.
      return callInventory("analyzeInventoryProductLabel", input, labelReadingSchema, assertCurrent);
    }
  },
  barcode: (code: string) => callInventory("lookupInventoryBarcode", { code }, barcodeMatchSchema),
  bind: (productId: string, expectedRevision: number, scanBarcodes: ScanBarcodeLink[], requestId: string) =>
    callInventory("bindInventoryProductBarcode", { productId, expectedRevision, scanBarcodes, requestId }, boundBarcodeResult),
  food: (query: FoodQuery) => callInventory("searchInventoryFoodProducts", query, foodSearchResult),

};
