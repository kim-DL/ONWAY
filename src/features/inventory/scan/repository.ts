import { getFirebaseClientServices } from "@/lib/firebase/client";
import { inventoryAccessGeneration, inventoryAuthenticationError } from "../inventory-access-boundary";
import { barcodeMatchSchema, boundBarcodeResult, foodSearchResult, type FoodQuery,
  type ScanBarcodeLink } from "@/domain/inventory-scan";
import { callInventory } from "../inventory-repository";
import type { ScanPhotoOptions } from "./read-photo";

export const scanRepository = {
  analyze: async (file: File, requestId: string, retryFailed: boolean, options: ScanPhotoOptions = {}) => {
    const generation = inventoryAccessGeneration();
    const uid = getFirebaseClientServices()?.auth.currentUser?.uid;
    const { readScanPhoto } = await import("./read-photo");
    const assertCurrent = () => {
      if (!uid || uid !== getFirebaseClientServices()?.auth.currentUser?.uid || generation !== inventoryAccessGeneration()) throw inventoryAuthenticationError();
    };
    return readScanPhoto(file, requestId, retryFailed, options, assertCurrent);
  },
  barcode: (code: string) => callInventory("lookupInventoryBarcode", { code }, barcodeMatchSchema),
  bind: (productId: string, expectedRevision: number, scanBarcodes: ScanBarcodeLink[], requestId: string) =>
    callInventory("bindInventoryProductBarcode", { productId, expectedRevision, scanBarcodes, requestId }, boundBarcodeResult),
  food: (query: FoodQuery) => callInventory("searchInventoryFoodProducts", query, foodSearchResult),

};
