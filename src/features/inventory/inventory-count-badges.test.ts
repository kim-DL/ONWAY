import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { inventoryLocationMap, inventoryProductSchema, type InventoryContext } from "@/domain/inventory";
import { InventoryCard } from "./inventory-card";
import { inventoryCountBadgeState, inventoryCountEligible, inventoryExpiryGroupCount, type InventoryLocationFilter } from "./inventory-model";

const context: InventoryContext = { today: "2026-09-20", canWrite: true, canAdmin: false, cycle: { cycleId: "count-2026-09-18", startDate: "2026-09-18", nextDate: "2026-09-25", weekday: 5 }, settings: { weekday: 5, urgentDays: 100, revision: 0, pendingWeekday: null, effectiveDate: null, updatedAt: null, updatedBy: null } };
const product = inventoryProductSchema.parse({ productId: "badge-product", companyId: "onnuri", name: "유통기한 검증", manufacturer: "", specification: "", origin: "", unitLabel: "봉", unitsPerBox: 1, defaultLocationId: "refrigerated", note: "", urgent: false, status: "active", revision: 0, stockRevision: 0, hasHistory: true, quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 5 }, nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null), photo: null, createdAt: "2026-09-17T01:00:00.000Z", updatedAt: "2026-09-17T01:00:00.000Z", createdBy: "staff-one", updatedBy: "staff-one" });
function confirmed(checkedAt: string) {
  return { cycleId: context.cycle.cycleId, checkedAt, checkedBy: "staff-one", stockRevision: 0, changed: false, stockChangedSinceCount: false };
}

function card(item: typeof product, location: InventoryLocationFilter, countMode = true) {
  return renderToStaticMarkup(createElement(InventoryCard, { product: item, location, context, countMode, onOpen: () => {} }));
}

describe("inventory scheduled and personal count badges", () => {
  it("hides pending on regular days, showing it on count day or in personal mode", () => {
    expect(inventoryCountBadgeState(product, "all", context)).toBeNull();
    expect(inventoryCountBadgeState(product, "all", context, true)).toBe("pending");
    expect(inventoryCountBadgeState(product, "all", { ...context, today: "2026-09-18" })).toBe("pending");
    expect(inventoryCountBadgeState(product, "all", null, true)).toBeNull();
  });
  it("never flags a product added after the KST count day, until the next cycle", () => {
    const late = { ...product, createdAt: "2026-09-18T15:00:00.000Z" };
    expect(inventoryCountEligible(late, context)).toBe(false);
    expect(inventoryCountBadgeState(late, "all", context, true)).toBeNull();
    expect(inventoryCountEligible({ ...late, createdAt: "2026-09-18T14:59:59.999Z" }, context)).toBe(true);
    expect(inventoryCountBadgeState(late, "all", { ...context, today: "2026-09-25", cycle: { ...context.cycle, cycleId: "count-2026-09-25", startDate: "2026-09-25", nextDate: "2026-10-02" } })).toBe("pending");
  });
  it("keeps an actual confirmation visible without inventing it for new products", () => {
    const done = { ...product, lastCountByLocation: { ...product.lastCountByLocation, refrigerated: confirmed("2026-09-18T01:00:00.000Z") } };
    expect(inventoryCountBadgeState(done, "all", context)).toBe("done");
    expect(inventoryCountBadgeState({ ...done, status: "inactive" }, "all", context)).toBeNull();
  });
  it("shows both badges for a confirmed empty location while the combined list still has stock", () => {
    const item: typeof product = {
      ...product,
      defaultLocationId: "freezer1",
      lastCountByLocation: {
        ...product.lastCountByLocation,
        freezer1: confirmed("2026-09-18T01:00:00.000Z"),
      },
    };
    const render = (location: "all" | "freezer1") => renderToStaticMarkup(createElement(InventoryCard, { product: item, location, context, onOpen: () => {} }));
    const empty = render("freezer1");
    expect(empty).toMatch(/status-badge--attention[^>]*>재고 없음</);
    expect(empty).toMatch(/status-badge--success[^>]*>9월 18일 확인</);
    const combined = render("all");
    expect(combined).toContain("유통기한 미등록");
    expect(combined).toContain("냉동1 마지막 확인 9월 18일");
    expect(combined).not.toMatch(/재고 없음|\d+일 확인/);
  });
  it.each(["refrigerated", "freezer1"] as const)("uses the last confirmation among visible locations when %s finishes at KST midnight", (last) => {
    const first = last === "refrigerated" ? "freezer1" : "refrigerated";
    const item = {
      ...product, quantityByLocation: { ...product.quantityByLocation, freezer1: 4 },
      lastCountByLocation: {
        ...product.lastCountByLocation,
        [first]: confirmed("2026-09-18T14:59:59.999Z"),
        [last]: confirmed("2026-09-18T15:00:00.000Z"),
        sample: confirmed("2026-09-19T17:00:00.000Z"),
      },
    };
    expect(card(item, first)).toContain("9월 18일 확인");
    expect(card(item, last)).toContain("9월 19일 확인");
    const combined = card(item, "all");
    expect(combined).toContain("9월 19일 확인");
    expect(combined).not.toContain("9월 20일 확인");
  });
  it.each([
    ["미확인", null, null, "냉장 마지막 확인 9월 18일"],
    ["미확인", { ...confirmed("2026-09-11T15:00:00.000Z"), cycleId: "count-2026-09-11" }, "마지막 확인 9월 12일", "냉장 마지막 확인 9월 18일"],
    ["변동 후 미확인", { ...confirmed("2026-09-18T15:00:00.000Z"), stockChangedSinceCount: true }, "마지막 확인 9월 19일", "냉동1 마지막 확인 9월 19일"],
  ] as const)("keeps the most recent visible check separate from the %s badge", (label, unfinished, single, combined) => {
    const item = {
      ...product, quantityByLocation: { ...product.quantityByLocation, freezer1: 4 },
      lastCountByLocation: { ...product.lastCountByLocation, refrigerated: confirmed("2026-09-18T01:00:00.000Z"), freezer1: unfinished, sample: confirmed("2026-09-20T01:00:00.000Z") },
    };
    for (const location of ["freezer1", "all"] as const) {
      const html = card(item, location);
      expect(html).toContain(`>${label}<`);
      expect(html).not.toMatch(/status-badge--success|data-count-state="done"|\d+일 확인/);
      const regular = card(item, location, false);
      expect(regular).not.toMatch(/data-count-state=|미확인/);
      const lastCheck = location === "all" ? combined : single;
      for (const view of [html, regular]) {
        if (lastCheck) expect(view).toContain(`>${lastCheck}<`);
        else expect(view).not.toContain("마지막 확인");
      }
    }
  });
  it("shows the year for older confirmations and keeps history when the cycle is unavailable", () => {
    const previous = { ...confirmed("2025-12-31T14:59:59.000Z"), cycleId: "count-2025-12-26" };
    const item = { ...product, lastCountByLocation: { ...product.lastCountByLocation, refrigerated: previous } };
    expect(card(item, "all", false)).toContain("마지막 확인 2025.12.31");
    const offline = renderToStaticMarkup(createElement(InventoryCard, { product: item, location: "all", context: null, onOpen: () => {} }));
    expect(offline).toContain("마지막 확인 2025.12.31");
    expect(offline).toContain("aria-describedby=");
    expect(offline).not.toMatch(/data-count-state=|data-count-indicator=/);
    expect(card(product, "all", false)).not.toContain("마지막 확인");
  });
  it("uses distinct expiry summaries, without assuming missing legacy summaries mean one date", () => {
    expect(inventoryExpiryGroupCount(product, "all")).toBeNull();
    const item = { ...product, lotSummary: { all: { lotCount: 3, expiryCount: 2 }, byLocation: { refrigerated: { lotCount: 2, expiryCount: 2 }, freezer1: { lotCount: 1, expiryCount: 1 }, freezer2: { lotCount: 0, expiryCount: 0 }, sample: { lotCount: 0, expiryCount: 0 } } } };
    expect(inventoryExpiryGroupCount(item, "all")).toBe(2);
    expect(inventoryExpiryGroupCount(item, "freezer1")).toBe(1);
    const html = renderToStaticMarkup(createElement(InventoryCard, { product: item, context, location: "all", onOpen: () => {} }));
    expect(html).toContain("유통기한별 수량 2");
    expect(html).not.toContain('data-count-indicator="pending"');
  });
});
