import { beforeEach, expect, it, vi } from "vitest";
import type { DeliveryPhotoMetadata } from "@/domain/delivery-photo";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { deliveryPhotoDateKey } from "../delivery-photo-memory";
import { useGalleryCustomerDay as readCustomerDay, type GalleryDay } from "./use-gallery-day";

const test = vi.hoisted(() => ({ read: vi.fn(), deny: vi.fn(), cleanup: vi.fn() }));
vi.mock("./gallery-repository", () => ({ readGalleryPage: test.read }));
vi.mock("../delivery-photo-history-repository", () => ({ deliveryPhotoHistoryErrorMessage: () => "조회 실패" }));
vi.mock("../delivery-photo-repository", () => ({ deliveryPhotoErrorKind: (error: unknown) => error }));
vi.mock("react", () => ({
  useEffect: (effect: () => (() => void) | undefined) => { test.cleanup = vi.fn(effect()); },
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (factory: () => unknown) => factory(),
  useState: (value: unknown) => [value, vi.fn()],
}));

const today = deliveryPhotoDateKey();
const session = { uid: "user", claims: { sessionVersion: 1, permissionsVersion: 1 } } as AuthenticatedSession;
const one = { photoId: "1", customerId: "a", createdByEmployeeId: "first" } as DeliveryPhotoMetadata;
const other = { ...one, photoId: "2", createdByEmployeeId: "second" };
const full = { photos: [one, { ...one, photoId: "3", customerId: "b" }], error: "", loading: false };
const compare = (all: GalleryDay, date = today, revision = 0) =>
  readCustomerDay(session, today, date, all, revision, test.deny, "a");

beforeEach(() => {
  test.deny.mockClear();
  test.read.mockReset().mockResolvedValue({ scope: "gallery", photos: [], nextCursor: null });
});

it("uses both complete days and follows new or removed staff photos without scoped reads", () => {
  expect(compare(full).photos).toEqual([one]);
  expect(compare(full, "2026-09-01").photos).toEqual([one]);
  expect(compare({ ...full, loading: true }, today, 1).photos).toEqual([one]);
  expect(compare({ ...full, photos: [other] }, today, 1).photos).toEqual([other]);
  expect(compare({ ...full, photos: [] }, today, 2).photos).toEqual([]);
  expect(test.read).not.toHaveBeenCalled();
});

it.each([{ partial: true, loading: true }, { error: "조회 실패" }])(
  "only requests the customer for an incomplete day %o", state => {
    compare(full);
    expect(compare({ ...full, ...state }, "2026-09-01").photos).toEqual([one]);
    expect(test.read).toHaveBeenCalledTimes(1);
    expect(test.read).toHaveBeenCalledWith(session, "2026-09-01", "a", null, expect.any(AbortSignal), undefined);
  });

it("honors access denial on an active fallback but ignores an aborted request", async () => {
  test.read.mockRejectedValue("auth");
  compare({ ...full, partial: true });
  test.cleanup();
  await Promise.resolve();
  expect(test.deny).not.toHaveBeenCalled();
  compare({ ...full, partial: true });
  await Promise.resolve();
  expect(test.deny).toHaveBeenCalledOnce();
});
