import { readApplicationStylesheet } from "../../../tests/helpers/read-stylesheet";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { inventoryLocationMap, inventoryProductSchema, type InventoryContext, type InventoryLot } from "@/domain/inventory";

vi.mock("client-only", () => ({}));
vi.mock("./use-inventory-editor-ready", () => ({ useInventoryEditorReady: () => true }));
vi.mock("@/features/auth/auth-context", () => ({ useAuth: () => ({ state: { status: "unauthenticated" } }) }));
vi.mock("./inventory-repository", () => ({ inventoryRepository: {}, inventoryErrorMessage: () => "검증용 오류" }));
import { InventoryCard } from "./inventory-card";
import InventorySettingsForm from "./inventory-settings-form";
import InventoryCountForm from "./inventory-count-form";
import { InventoryMovementForm } from "./inventory-forms";
import { InventoryProductEditorImpl as InventoryProductEditor } from "./inventory-product-editor";
import { ShellHeader } from "@/features/app-shell/app-shell-header";
import { Icon } from "@/components/ui/icon";
import styles from "./inventory.module.css";
import fieldList from "@/components/ui/field-list.module.css";
import headerStyles from "@/features/app-shell/app-shell-header.module.css";
import brandStyles from "@/features/app-shell/app-brand.module.css";

const product = inventoryProductSchema.parse({ productId: "product-1", companyId: "onnuri", name: "국내산 닭가슴살", manufacturer: "온누리식품", specification: "1kg · 개별 포장", origin: "국내산", unitLabel: "봉", unitsPerBox: 12, defaultLocationId: "refrigerated", note: "검증용 가상 데이터", urgent: false, status: "active", revision: 2, stockRevision: 3, hasHistory: true, quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 29 }, nearestExpiryByLocation: { ...inventoryLocationMap(null), refrigerated: "2026-09-13" }, lastCountByLocation: inventoryLocationMap(null), photo: null, createdAt: "2026-09-10T01:00:00.000Z", updatedAt: "2026-09-10T01:00:00.000Z", createdBy: "employee-1", updatedBy: "employee-1" });
const context: InventoryContext = { today: "2026-09-10", canWrite: true, canAdmin: true, cycle: { cycleId: "week-2026-09-07", startDate: "2026-09-07", nextDate: "2026-09-14", weekday: 1 }, settings: { weekday: 1, urgentDays: 7, revision: 0, pendingWeekday: null, effectiveDate: null, pendingCycleStartDate: null, updatedAt: null, updatedBy: null } };
const lot: InventoryLot = { lotId: "lot-1", productId: product.productId, locationId: "refrigerated", originLotId: "lot-1", quantity: 29, revision: 1, label: "9월 입고", expiryState: "dated", expiryDate: "2026-09-13", createdAt: product.createdAt, updatedAt: product.updatedAt };
const noop = () => undefined;
describe("inventory UI contracts", () => {
  it("keeps photo-bearing rows identical to rows without photos", () => {
    const render = (withPhoto: boolean) => renderToStaticMarkup(h(InventoryCard, { product: { ...product, photo: withPhoto ? { photoId: "bb1ee35c-2e39-4c96-89ce-9b720f58e65f", width: 1280, height: 960 } : null }, location: "refrigerated", context, onOpen: noop }));
    expect(render(true)).toBe(render(false));
  });
  it("keeps the floating action reachable and reserves room to scroll the final card above it", () => {
    const css = readFileSync(new URL("./inventory.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.workspace\s*\{[^}]*align-content:\s*start/);
    expect(css).toMatch(/\.stickyActions\s*\{[^}]*position: fixed;[^}]*justify-self: end/);
  });
  it("uses one accessible native row button, quantity units and expiry status without empty photo slots", () => {
    const html = renderToStaticMarkup(h(InventoryCard, { product, location: "refrigerated", context, onOpen: noop }));
    expect(html).toContain('aria-label="국내산 닭가슴살, 29 봉, 상세 보기"');
    expect(html).not.toContain("박스"); expect(html).toContain("D-3"); expect(html).toContain("2026.09.13"); expect(html).toContain("냉장 · 온누리식품"); expect(html).not.toContain("미확인");
    expect(html.match(/<button/g)).toHaveLength(1); expect(html).not.toContain("<img"); expect(html).not.toContain('data-inventory-photo=');
    expect(html).not.toContain("입고 기록"); expect(html).not.toContain("품목 삭제");
  });
  it("renders a stored 개 unit as 낱개 in inventory UI", () => {
    const each = { ...product, unitLabel: "개" };
    const html = renderToStaticMarkup(h(InventoryCard, { product: each, location: "refrigerated", context, onOpen: noop }));
    expect(html).toContain('aria-label="국내산 닭가슴살, 29 낱개, 상세 보기"');
    expect(html).toContain("냉장 · 온누리식품");
    expect(html).not.toMatch(/>개</);
  });
  it("shows the expiry date without a D badge outside the urgent window, including all-location cards", () => {
    const html = renderToStaticMarkup(h(InventoryCard, { product: { ...product, nearestExpiryByLocation: { ...product.nearestExpiryByLocation, refrigerated: "2027-09-13" } }, location: "all", context, onOpen: noop }));
    expect(html).toContain("유통기한 2027.09.13"); expect(html).not.toContain("D-"); expect(html).not.toContain("박스");
  });
  it("shows read-only quantities for every positive lot and explicitly confirms zero counts", () => {
    const html = renderToStaticMarkup(h(InventoryCountForm, { detail: { product, lots: [lot] }, location: "refrigerated", context, countMode: true, onClose: noop, onSaved: noop }));
    expect(html).toContain("재고 수량과 실제 수량이 일치하나요?"); expect(html).toContain("29 <small>봉</small>");
    expect(html).not.toContain('<input'); expect(html).not.toContain('<textarea');
    const packed = { ...product, boxPackSize: 10 };
    const multi = renderToStaticMarkup(h(InventoryCountForm, { detail: { product: packed, lots: [{ ...lot, quantity: 18 }, { ...lot, lotId: "next", quantity: 11 }] }, location: "refrigerated", context, countMode: true, onClose: noop, onSaved: noop }));
    expect(multi).toContain("합계 29봉");
    expect(multi).toContain("2박스 + 낱개 9봉");
    expect(html).not.toContain("박스 +");
    const zero = renderToStaticMarkup(h(InventoryCountForm, { detail: { product: { ...product, quantityByLocation: inventoryLocationMap(0) }, lots: [] }, location: "refrigerated", context, countMode: true, onClose: noop, onSaved: noop }));
    expect(zero).toContain("0 <small>봉</small>"); expect(zero).toContain("실제 재고도 없는지 확인해주세요");
  });
  it("exposes status text and a display-only indicator on the count day, while inactive products remain neutral", () => {
    const dayContext = { ...context, today: context.cycle.startDate };
    const html = renderToStaticMarkup(h(InventoryCard, { product: { ...product, createdAt: "2026-09-06T01:00:00.000Z" }, location: "refrigerated", context: dayContext, onOpen: noop }));
    const descriptionId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(descriptionId).toBeTruthy(); expect(html).toContain(`id="${descriptionId}"`);
    expect(html).toContain('data-count-indicator="pending"'); expect(html).toContain('data-state="pending" aria-hidden="true"');
    expect(html).toContain("미확인"); expect(html.match(/<button/g)).toHaveLength(1);
    const inactive = renderToStaticMarkup(h(InventoryCard, { product: { ...product, status: "inactive", quantityByLocation: inventoryLocationMap(0) }, location: "refrigerated", context: dayContext, onOpen: noop }));
    expect(inactive).not.toContain('data-count-indicator='); expect(inactive).toContain("비활성 품목");
    expect(inactive).not.toContain("미확인"); expect(inactive).not.toContain('data-count-state=');
  });
  it("keeps the three server-derived states distinct without adding a count toggle", () => {
    const eligible = { ...product, createdAt: "2026-09-05T01:00:00.000Z" };
    const pending = renderToStaticMarkup(h(InventoryCard, { product: eligible, location: "refrigerated", context, countMode: true, onOpen: noop }));
    expect(pending).toContain('data-count-indicator="pending"'); expect(pending).toContain("미확인");
    const lastCount = { cycleId: context.cycle.cycleId, checkedAt: "2026-09-10T01:00:00.000Z", checkedBy: "employee-1", stockRevision: 3, changed: false, stockChangedSinceCount: true };
    const changedProduct = { ...eligible, lastCountByLocation: { ...eligible.lastCountByLocation, refrigerated: lastCount } };
    const changed = renderToStaticMarkup(h(InventoryCard, { product: changedProduct, location: "refrigerated", context, countMode: true, onOpen: noop }));
    expect(changed).toContain('data-count-indicator="changed"'); expect(changed).toContain("변동 후 미확인");
    const changedIndicator = changed.match(/data-state="changed" aria-hidden="true">([\s\S]*?)<\/span>/)?.[1];
    expect(changedIndicator).toContain('<svg aria-hidden="true"');
    expect(changedIndicator).toContain('<path d=');
    const doneProduct = { ...changedProduct, lastCountByLocation: { ...changedProduct.lastCountByLocation, refrigerated: { ...lastCount, stockChangedSinceCount: false } } };
    const normal = renderToStaticMarkup(h(InventoryCard, { product: doneProduct, location: "refrigerated", context, onOpen: noop }));
    expect(normal).toContain("9월 10일 확인"); expect(normal).not.toContain('data-count-indicator=');
    expect([pending, changed, normal].every((markup) => markup.match(/<button/g)?.length === 1)).toBe(true);
  });
  it("labels adjustments as final quantities without a memo or reason input", () => {
    const html = renderToStaticMarkup(h(InventoryMovementForm, { detail: { product, lots: [lot] }, location: "refrigerated", kind: "adjust", onClose: noop, onSaved: noop }));
    expect(html).toContain("조정 후 최종 수량"); expect(html).toContain("현재 29 봉");
    expect(html).not.toContain("<textarea"); expect(html).not.toContain("조정 사유");
  });
  it("requires an explicit destination for transfers and excludes the source location", () => {
    const html = renderToStaticMarkup(h(InventoryMovementForm, { detail: { product, lots: [lot] }, location: "refrigerated", kind: "transfer", onClose: noop, onSaved: noop }));
    expect(html).toContain("보관 장소 이동"); expect(html).toContain("이동 수량");
    expect(html).toContain("전체 재고 수량은 바뀌지 않아요");
    const destination = html.match(/도착 보관 장소<select([\s\S]*?)<\/select>/)?.[1] ?? "";
    expect(destination).toContain('required=""'); expect(destination).toContain('value="freezer1"');
    expect(destination).toContain('value="freezer2"'); expect(destination).toContain('value="sample"');
    expect(destination).not.toContain('value="refrigerated"');
  });
  it("warns instead of silently accepting a count while the date context is unverified", () => {
    const html = renderToStaticMarkup(h(InventoryCountForm, { detail: { product, lots: [lot] }, location: "refrigerated", context, countMode: true, calendarReady: false, onClose: noop, onSaved: noop }));
    expect(html).toContain("날짜 기준을 다시 확인하고 있어요");
    expect(html).toContain('role="alert"');
  });
  it("offers camera capture only and locks historical unit definitions", () => {
    const html = renderToStaticMarkup(h(InventoryProductEditor, { product, location: "refrigerated", onClose: noop, onSaved: noop }));
    expect(html).toContain('capture="environment"'); expect(html.match(/type="file"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="제품 사진 직접 촬영"');
    expect(html).toContain("사진 촬영");
    expect(html).not.toContain("앨범에서 선택");
    expect(html).not.toContain("파일에서 선택");
    expect(html).toContain("기준 단위를 바꿀 수 없어요");
    expect(html).toContain("박스 입수 수량 (선택)");
    expect(html).not.toContain("임박 품목으로 직접 지정");
  });
  it("explains delayed weekday changes", () => {
    const settings = renderToStaticMarkup(h(InventorySettingsForm, { context, onClose: noop, onSaved: noop }));
    expect(settings).toContain("현재 실사 기간이 끝난 뒤 적용");
  });
  it("exports a synthetic layout fixture using the real scoped header and divider rows", () => {
    function scoped(relative: string, names: Record<string, string>) {
      return readFileSync(new URL(relative, import.meta.url), "utf8").replace(/:global\(([^)]+)\)/g, "$1").replace(/\.([a-zA-Z][\w-]*)/g, (match, name: string) => names[name] ? `.${names[name]}` : match);
    }
    const css = readApplicationStylesheet() + scoped("../../components/ui/field-list.module.css", fieldList) + scoped("./inventory.module.css", styles) + scoped("../app-shell/app-shell-header.module.css", headerStyles) + scoped("../app-shell/app-brand.module.css", brandStyles);
    const fixtureCards = Array.from({ length: 4 }, (_, index) => h(InventoryCard, {
      key: index, product: { ...product, productId: `fixture-${index}`, name: index ? `${product.name} ${index + 1}` : product.name }, location: "all", context, onOpen: noop,
    }));
    const fixtureLocations = h("div", { className: styles.locations, "data-catalog": true },
      ...["전체", "냉장", "냉동1", "냉동2", "샘플"].map((label, index) => h("button", { key: label, "aria-pressed": index === 0 }, label)));
    const fixtureSearch = h("div", { className: styles.filters, style: { display: "flex", alignItems: "stretch" } },
      h("div", { className: styles.search, style: { position: "relative", display: "flex", flex: 1, minWidth: 0, alignItems: "center", gap: 9, padding: "0 10px", minHeight: 52, background: "linear-gradient(175deg, #fff, #f6fafd)", borderRadius: 11 } }, h("span", { style: { color: "#526e82", display: "grid", placeItems: "center", flex: "0 0 26px", height: 28 } }, h(Icon, { name: "search-refined", size: 22, strokeWidth: 1.5 })), h("input", { "aria-label": "품목 검색", placeholder: "상품명 · 제조사", style: { minWidth: 0, width: "100%", minHeight: 50, padding: 0, border: 0, background: "transparent", font: "inherit", fontSize: 16, color: "inherit", letterSpacing: "-.35px" } })),
      h("button", { className: styles.optionsTrigger, style: { position: "relative", border: "1px solid #c8d8e3", color: "#376582", display: "grid", placeItems: "center", flex: "0 0 52px", minWidth: 52, minHeight: 52, padding: 0, borderRadius: 11, background: "linear-gradient(150deg, #f9fcff, #e7f0f7)", boxShadow: "inset 0 1px #fff, 0 3px 6px #294c6410" }, "aria-label": "목록 옵션", "data-active": true }, h(Icon, { name: "sliders-refined", size: 22, strokeWidth: 1.5 }), h("span", { "aria-hidden": true })));
    const fixtureList = h("ul", { className: styles.list },
      ...fixtureCards.map((card, index) => h("li", { key: index }, card)));
    const markup = renderToStaticMarkup(h("main", { className: "workspace-shell", "data-mode": "inventory" },
      h(ShellHeader, { mode: "inventory", availableModes: ["customer", "delivery", "sales", "inventory"], onModeChange: noop }),
      h("div", { className: "workspace-content" }, h("section", { className: `shell-page ${styles.workspace}` },
        fixtureLocations, fixtureSearch, h("p", { className: styles.countModeStatus }, h("span", { "aria-hidden": true }), "재고조사 ON"), fixtureList))));
    const directory = new URL("../../../output/playwright/inventory-layout/", import.meta.url); mkdirSync(directory, { recursive: true });
    writeFileSync(new URL("catalog.html", directory), `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>${markup}</body></html>`);
    expect(css).not.toContain(":global(");
  });
});
