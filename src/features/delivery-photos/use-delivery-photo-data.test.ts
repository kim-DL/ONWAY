import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { beginDeliveryPhotoRead, clearDeliveryPhotoSnapshot, commitDeliveryPhotoRead, deliveryPhotoDateKey,
  readDeliveryPhotoSnapshot } from "./delivery-photo-memory";
import { useDeliveryPhotoData } from "./use-delivery-photo-data";

const repo = vi.hoisted(() => ({ getRoute: vi.fn(), getDay: vi.fn(), listToday: vi.fn() }));
const controls = vi.hoisted(() => ({
  gallery: { current: false }, request: null as unknown, dispose: [] as Array<() => void>,
}));
vi.mock("./delivery-photo-repository", () => ({
  deliveryPhotoRepository: repo, deliveryPhotoErrorKind: (error: unknown) => error,
}));
vi.mock("react", () => ({
  useState: (value: null | (() => unknown)) => value === null
    ? [controls.request, (next: unknown) => { controls.request = next; }] : [value(), vi.fn()],
  useCallback: (callback: unknown) => callback,
  useRef: () => controls.gallery,
  useEffect: (effect: () => (() => void) | undefined) => {
    const cleanup = effect();
    if (cleanup) controls.dispose.push(cleanup);
  },
}));

const session = { uid: "user", claims: { sessionVersion: 1, permissionsVersion: 2 } } as AuthenticatedSession;
const deliveryDateKey = deliveryPhotoDateKey();
const key = "user:1:2:" + deliveryDateKey;
const day = { deliveryDateKey, customerIds: [], revision: null, isOverride: false };
const today = { scope: "today" as const, deliveryDateKey, truncated: false, photos: [], customers: [], version: "first" };
const seed = (age: number) => commitDeliveryPhotoRead(key, beginDeliveryPhotoRead(key),
  { day, today, route: null, refreshedAt: Date.now() - age });
const dispose = () => controls.dispose.splice(0).forEach(cleanup => cleanup());
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

beforeEach(() => {
  controls.gallery.current = false;
  controls.request = null;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout: vi.fn(), clearTimeout: vi.fn() }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("navigator", { onLine: true });
  repo.getRoute.mockReset().mockResolvedValue(null);
  repo.getDay.mockReset().mockResolvedValue(day);
  repo.listToday.mockReset().mockResolvedValue({ ...today, version: "updated" });
});

afterEach(() => { dispose(); clearDeliveryPhotoSnapshot(); vi.unstubAllGlobals(); });

it("revalidates staff photos on gallery return without fetching the same fresh plan again", async () => {
  const initial = seed(1000);
  controls.gallery.current = true;
  useDeliveryPhotoData(session, false);
  dispose();
  useDeliveryPhotoData(session, false);
  await settle();
  expect(repo.listToday).toHaveBeenCalledExactlyOnceWith(today);
  expect(repo.getRoute).not.toHaveBeenCalled();
  expect(repo.getDay).not.toHaveBeenCalled();
  expect(readDeliveryPhotoSnapshot(key)).toMatchObject({ today: { version: "updated" }, refreshedAt: initial?.refreshedAt });
});

it("always reloads an expired plan after returning from the gallery", async () => {
  seed(0);
  controls.gallery.current = true;
  useDeliveryPhotoData(session, false);
  dispose();
  seed(60_000);
  useDeliveryPhotoData(session, false);
  await settle();
  expect(repo.listToday).toHaveBeenCalledExactlyOnceWith(today);
  expect(repo.getRoute).toHaveBeenCalledOnce();
  expect(repo.getDay).toHaveBeenCalledOnce();
});

it("revalidates after reconnect even inside the freshness window and drops denied data", async () => {
  seed(0);
  repo.listToday.mockRejectedValueOnce("auth");
  useDeliveryPhotoData(session);
  vi.stubGlobal("navigator", { onLine: false });
  window.dispatchEvent(new Event("offline"));
  vi.stubGlobal("navigator", { onLine: true });
  window.dispatchEvent(new Event("online"));
  await settle();
  expect(repo.listToday).toHaveBeenCalledExactlyOnceWith(today);
  expect(readDeliveryPhotoSnapshot(key)).toBeNull();
});

it("ignores duplicate focus and online signals until a real reconnection, including while hidden", async () => {
  seed(0);
  useDeliveryPhotoData(session);
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("online"));
  await settle();
  expect(repo.listToday).not.toHaveBeenCalled();
  Object.assign(document, { visibilityState: "hidden" });
  vi.stubGlobal("navigator", { onLine: false });
  window.dispatchEvent(new Event("offline"));
  vi.stubGlobal("navigator", { onLine: true });
  window.dispatchEvent(new Event("online"));
  expect(repo.listToday).not.toHaveBeenCalled();
  Object.assign(document, { visibilityState: "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await settle();
  expect(repo.listToday).toHaveBeenCalledExactlyOnceWith(today);
  expect(repo.getRoute).not.toHaveBeenCalled();
});
