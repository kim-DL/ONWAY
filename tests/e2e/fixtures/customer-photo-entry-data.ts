import { useState, useSyncExternalStore } from "react";
import { DeliveryPhotoInputController } from "../../../src/features/delivery-photos/delivery-photo-input-controller";
import type { DeliveryPhotoMetadata } from "../../../src/domain/delivery-photo";
import { deliveryPhotoDateKey } from "../../../src/features/delivery-photos/delivery-photo-memory";
import { customers as baseCustomers, useDeliveryPhotoData as baseDeliveryPhotoData } from "./customer-ceramic-data";

export * from "./customer-ceramic-data";

type CaptureEvent = { customerId: string; source: "camera" | "album"; fileName?: string };
declare global {
  interface Window {
    __customerPhotoEntryFixture: {
      captures: CaptureEvent[];
      listRequests: string[];
      reads: { id: string; variant: string }[];
      writes: string[];
      releaseHistory: () => void;
      setUploadReady: (ready: boolean) => void;
    };
  }
}

const params = new URLSearchParams(location.search);
const customers = baseCustomers.map((customer, index) => index ? customer : {
  ...customer,
  name: params.has("longName") ? "아주 긴 예시 거래처 이름과 지점을 함께 표시하는 합성 거래처" : customer.name,
  status: params.has("closed") ? "closed" as const : customer.status,
});
const today = deliveryPhotoDateKey();
const createdAt = new Date(`${today}T10:32:00+09:00`).toISOString();
const photo: DeliveryPhotoMetadata = {
  photoId: "fixture-photo-1", customerId: customers[0]!.customerId, deliveryDateKey: today,
  source: "camera", createdAt, createdByEmployeeId: "PREVIEW", createdByName: "예시 직원",
  expiresAt: new Date(Date.parse(createdAt) + 7 * 86400000).toISOString(), thumbnail: { width: 160, height: 120 },
};
let releaseHistory: () => void = () => undefined;
const historyReady = new Promise<void>(resolve => { releaseHistory = resolve; });
let uploadReady = !params.has("uploadLoading");
const listeners = new Set<() => void>();
window.__customerPhotoEntryFixture = {
  captures: [], listRequests: [], reads: [], writes: [], releaseHistory,
  setUploadReady: (ready) => { uploadReady = ready; for (const listener of listeners) listener(); },
};

export function useCustomers() {
  return { customers, status: "ready", canRetainDraft: true, message: "", retry() {}, accept() {} };
}
export function useRecentCustomers() {
  const [recentCustomers, setRecent] = useState(customers);
  return { recentCustomers, ready: true, rememberCustomer() {}, clearRecentCustomers() { setRecent([]); } };
}
export function useDeliveryPhotoCatalog() {
  // Model the catalog changing after the user leaves detail for a targeted capture.
  const target = window.history.state?.onnuriwayShell?.customerContext?.kind === "photo-record";
  const [error, setError] = useState(params.has("error") || (target && params.has("catalogError")));
  const status = error ? "error" : params.has("loading") ? "loading" : "ready";
  return { ...useCustomers(), customers: status !== "ready" ? [] : target && params.has("missingTarget") ? customers.slice(1) : customers,
    status, message: error ? "거래처 정보를 불러오지 못했습니다." : "", retry: () => setError(false) };
}
const sampleStops = [customers[2]!, customers[4]!];
const samples = Array.from({ length: 9 }, (_, i) => ({
  ...photo, photoId: "sample-" + i, customerId: sampleStops[i < 5 ? 0 : 1]!.customerId,
  createdByEmployeeId: i < 5 ? "PREVIEW" : "OTHER", createdByName: i < 5 ? "예시 직원" : "동료 직원",
  createdAt: new Date(Date.parse(createdAt) - i * 60000).toISOString(),
}));
export function useDeliveryPhotoData() {
  const data = baseDeliveryPhotoData();
  if (params.has("photoSamples")) return { ...data, snapshot: { ...data.snapshot,
    today: { ...data.snapshot.today, photos: samples, customers: sampleStops.map(({ customerId }) => {
      const matches = samples.filter(sample => sample.customerId === customerId);
      return { customerId, latest: matches[0]!, count: matches.length };
    }) } } };
  return params.has("targetOnly") ? { ...data, snapshot: { ...data.snapshot,
    day: { ...data.snapshot.day, customerIds: [customers[0]!.customerId], isOverride: true } } } : data;
}

const coordinator = {
  globalCaptureBlockReason: () => null,
  captureBlockReason: () => uploadReady ? null : "opening",
  canBegin: () => uploadReady,
  begin(customerId: string, source: "camera" | "album") {
    window.__customerPhotoEntryFixture.captures.push({ customerId, source });
    return { jobId: "fixture-capture" };
  },
  async acceptNativeSource(_jobId: string, file: File) {
    const event = window.__customerPhotoEntryFixture.captures.at(-1);
    if (event) event.fileName = file.name;
  },
  peekPreview: () => null,
};
export function useDeliveryPhotoUploads() {
  const ready = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => uploadReady, () => uploadReady);
  return { coordinator: ready ? coordinator : null, Inputs: ready ? DeliveryPhotoInputController : null, jobs: [], byCustomer: new Map(), ready, storageError: false };
}

export const deliveryPhotoHistoryRepository = {
  async list(customerId: string) {
    window.__customerPhotoEntryFixture.listRequests.push(customerId);
    if (params.get("history") === "loading") await historyReady;
    if (params.get("history") === "error") throw new Error("synthetic history unavailable");
    return { scope: "customer" as const, customerId, fromDateKey: deliveryPhotoDateKey(new Date(Date.now() - 6 * 86400000)),
      photos: params.get("history") === "empty" ? [] : [{ ...photo, customerId }] };
  },
  async load(id: string, variant: string) {
    window.__customerPhotoEntryFixture.reads.push({ id, variant });
    const fill = ["#405872", "#567466", "#96613b"][Number(id.split("-").at(-1)) % 3] ?? "#dce5ef";
    return new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="${fill}"/><path d="M48 33h64v52H48z" fill="#dbb98c"/><path fill="#d8a977" d="M48 33l12-14h40l12 14z"/><path fill="#f6e4c0" d="M74 33h12v11H74zM58 54h18v9H58z"/></svg>`], { type: "image/svg+xml" });
  },
};
export const deliveryPhotoHistoryErrorMessage = () => "사진을 불러오지 못했어요.";
export async function blockedWrite() {
  window.__customerPhotoEntryFixture.writes.push("blocked");
  throw new Error("Production writes are disabled in the photo entry fixture");
}
export const customerRepository = { save: blockedWrite, reverseLocation: blockedWrite, searchLocation: blockedWrite };
