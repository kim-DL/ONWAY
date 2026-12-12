import type { DeliveryPhotoMetadata } from "@/domain/delivery-photo";
import type { DeliveryPhotoDayResult, DeliveryPhotoRouteResult, DeliveryPhotoTodayResult } from "./delivery-photo-repository";

export type DeliveryPhotoSnapshot = {
  route: DeliveryPhotoRouteResult;
  day: DeliveryPhotoDayResult;
  today: DeliveryPhotoTodayResult;
  refreshedAt: number;
};

let memory: { key: string; generation: symbol; snapshot: DeliveryPhotoSnapshot | null } | null = null;
const seoulCalendar = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });

export function deliveryPhotoDateKey(now = new Date()): string {
  return seoulCalendar.format(now);
}

function entry(key: string) {
  if (memory?.key !== key) memory = { key, generation: Symbol(), snapshot: null };
  return memory;
}

export function readDeliveryPhotoSnapshot(key: string) { return entry(key).snapshot; }
// A request started before a clear, a confirmed write or a newer read cannot repopulate the cache.
export function beginDeliveryPhotoRead(key: string) { return entry(key).generation = Symbol(); }
export function commitDeliveryPhotoRead(key: string, generation: symbol, snapshot: DeliveryPhotoSnapshot) {
  if (memory?.key !== key || memory.generation !== generation) return memory?.key === key ? memory.snapshot : null;
  memory.snapshot = snapshot;
  return snapshot;
}
export function acceptDeliveryPhotoWrite(key: string, update: (current: DeliveryPhotoSnapshot) => DeliveryPhotoSnapshot) {
  if (memory?.key !== key) return null;
  memory.generation = Symbol();
  if (!memory.snapshot) return null;
  memory.snapshot = update(memory.snapshot);
  return memory.snapshot;
}

export function mergeConfirmedDeliveryPhoto(
  snapshot: DeliveryPhotoSnapshot,
  photo: DeliveryPhotoMetadata,
  currentDateKey = deliveryPhotoDateKey(),
): DeliveryPhotoSnapshot {
  if (photo.deliveryDateKey !== currentDateKey || snapshot.today.deliveryDateKey !== currentDateKey) return snapshot;
  if (snapshot.today.photos.some((item) => item.photoId === photo.photoId)) return snapshot;
  const prior = snapshot.today.customers.find((summary) => summary.customerId === photo.customerId);
  const newer = (a: DeliveryPhotoMetadata, b: DeliveryPhotoMetadata) =>
    Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.photoId.localeCompare(b.photoId);
  const nextSummary = { customerId: photo.customerId, count: (prior?.count ?? 0) + 1,
    latest: prior?.latest && newer(prior.latest, photo) > 0 ? prior.latest : photo };
  const customers = prior
    ? snapshot.today.customers.map((summary) => summary.customerId === photo.customerId ? nextSummary : summary)
    : [nextSummary, ...snapshot.today.customers];
  // listToday already returns newest first. Usually a single comparison finds the insertion point.
  const photos = snapshot.today.photos.slice();
  const at = photos.findIndex(item => newer(photo, item) > 0);
  photos.splice(at < 0 ? photos.length : at, 0, photo);
  // A confirmation does not revalidate the route, day plan or other employees' photos.
  return { ...snapshot, today: { ...snapshot.today, photos, customers } };
}
export function clearDeliveryPhotoSnapshot(key?: string) {
  if (memory && (!key || memory.key === key)) memory = null;
}
