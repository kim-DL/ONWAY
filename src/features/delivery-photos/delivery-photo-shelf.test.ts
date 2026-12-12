import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeliveryPhotoMetadata } from "@/domain/delivery-photo";
import type { AuthenticatedSession } from "@/features/auth/auth-context";

import type { DeliveryPhotoSnapshot } from "./delivery-photo-memory";
import DeliveryPhotoShelf from "./delivery-photo-shelf";
import { GalleryThumbnails } from "./gallery/gallery-thumbnails";

const session: AuthenticatedSession = {
  uid: "test", displayName: "테스트",
  claims: { employeeId: "staff", roleScopes: ["delivery"], sessionVersion: 1, permissionsVersion: 1 },
};
const date = "2026-09-24";
const photos: DeliveryPhotoMetadata[] = Array.from({ length: 13 }, (_, i) => ({
  photoId: `test-${i}`, customerId: "a", source: "camera", deliveryDateKey: date,
  createdByName: "테스트", createdByEmployeeId: "staff", thumbnail: { width: 640, height: 480 },
  createdAt: new Date(Date.parse("2026-09-23T15:00:00Z") + i * 60000).toISOString(),
  expiresAt: "2026-09-30T15:00:00.000Z",
}));
const day: DeliveryPhotoSnapshot = {
  day: { deliveryDateKey: date, customerIds: [], isOverride: false, revision: null },
  route: null, refreshedAt: 0,
  today: { scope: "today", deliveryDateKey: date, truncated: false, photos,
    customers: [{ customerId: "a", count: photos.length, latest: photos.at(-1)! }] },
};

function render(snapshot: DeliveryPhotoSnapshot | null, compact = false) {
  return renderToStaticMarkup(createElement(DeliveryPhotoShelf, {
    session, snapshot, names: new Map([["a", { name: "예시유치원" }]]), compact, onDenied: vi.fn(), onOpenGallery: vi.fn(),
  }));
}

describe("delivery photo shelf", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-23T16:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("shows the newest twelve confirmed photos in Seoul time, including multiple photos per customer", () => {
    const watch = vi.spyOn(GalleryThumbnails.prototype, "watch");
    const html = render(day);
    expect(html).toContain("오늘 13장");
    expect(html.match(/<time /g)).toHaveLength(12);
    expect(html).toContain("예시유치원 00:12 테스트 사진 크게 보기");
    expect(html.indexOf("00:12 테스트")).toBeLessThan(html.indexOf("00:01 테스트"));
    expect(html).not.toContain("00:00 테스트");
    expect(watch).not.toHaveBeenCalled();
    expect(html).not.toContain("<img");
  });

  it("keeps the gallery reachable in compact and empty states without thumbnail buttons", () => {
    const compact = render({ ...day, today: { ...day.today, truncated: true } }, true);
    expect(compact).toContain("오늘 13장 이상");
    const empty = render({ ...day, today: { ...day.today, photos: [], customers: [] } });
    expect(empty).toContain("오늘 0장");
    for (const html of [compact, empty, render(null)]) {
      expect(html).toContain('aria-label="갤러리"');
      expect(html).not.toContain("<time");
    }
  });

  it("does not display yesterday's count or private captions after Seoul midnight", () => {
    vi.setSystemTime(new Date("2026-09-24T15:00:00Z"));
    const html = render(day);
    expect(html).not.toContain("오늘 13장");
    expect(html).not.toContain("예시유치원");
  });
});
