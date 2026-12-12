import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { customerSchema, getCustomerChoseong, normalizeCustomerName, type Customer } from "@/domain/customer";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { CustomerCardDirectionsLink } from "@/features/customers/customer-directions-link";
import { DeliveryPhotoRow } from "./delivery-photo-row";
import { DeliveryPhotoInputController } from "./delivery-photo-input-controller";
import { DeliveryPhotoWorkspace } from "./delivery-photo-workspace";
import DeliveryPhotoToolbar from "./delivery-photo-toolbar";

const session: AuthenticatedSession = {
  uid: "uid_1",
  displayName: "홍길동",
  claims: { employeeId: "employee_1", sessionVersion: 1, permissionsVersion: 1, roleScopes: ["delivery"] },
};

const customer: Customer = customerSchema.parse({
  customerId: "customer_1", companyId: "onnuri", name: "농진", normalizedName: normalizeCustomerName("농진"), choseongName: getCustomerChoseong("농진"),
  district: "서구", administrativeDong: "탄방동", officialAddress: "", deliveryAddress: "", deliveryPoint: null,
  accessPassword: "00123*", accessPasswordState: "registered", deliveryLocationDescription: "", contacts: [], status: "active",
  noticeType: "none", changeNote: "", revision: 1, createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z",
  createdBy: "EMP-ADMIN", updatedBy: "EMP-ADMIN",
});

describe("delivery photo field workspace", () => {
  it("renders the loading shell while capture is unavailable", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoWorkspace, { session }));
    expect(html).toContain("납품사진");
    expect(html).toContain("불러오는 중");
    expect(html).not.toContain("data-camera-customer");
  });

  it("mounts exactly one native input for each source when capture is ready", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoInputController, { coordinator: null, jobs: [], names: new Map() }));
    expect(html).toContain('aria-label="납품사진 카메라 촬영"');
    expect(html).toContain('capture="environment"');
    expect(html).toContain('aria-label="납품사진 앨범 선택"');
    expect(html.match(/type="file"/gu)).toHaveLength(2);
  });

  it("places management next to search and keeps the time-based welcome in the header", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoToolbar, {
      name: session.displayName, query: "", onQueryChange: () => undefined },
    createElement("button", { type: "button" }, "납품처 관리")));
    expect(html).toContain('aria-label="납품사진 거래처 검색"');
    expect(html).toContain("data-greeting-visual");
    expect(html).toContain("납품처 관리");
    expect(html).not.toContain("새로고침");
  });

  it("keeps narrow-screen containers shrinkable and touch controls at least 44px", () => {
    const css = readFileSync(fileURLToPath(new URL("./photo.module.css", import.meta.url)), "utf8");
    expect(css).toMatch(/\.workspace\s*\{[^}]*min-width:\s*0/u);
    expect(css).toMatch(/\.list\s*\{[^}]*min-width:0/u);
    expect(css).toContain("min-height:44px");
    expect(css).toContain("@media(max-width:380px)");
    expect(css).toContain(":focus-visible");
  });

  it.each([
    { value: customer, expected: `탄방동 · 출입비번 ${customer.accessPassword}` },
    { value: { ...customer, accessPasswordState: "none" as const }, expected: "탄방동 · 출입비번 없음" },
    { value: { ...customer, administrativeDong: "" }, expected: `행정동 미등록 · 출입비번 ${customer.accessPassword}` },
    { value: { ...customer, administrativeDong: "", accessPasswordState: "unknown" as const }, expected: "행정동 미등록 · 출입비번 미등록" },
  ])("shows the administrative area and distinguishes all three access states", ({ value, expected }) => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoRow, { customer: value, blocked: null,
      onView: () => undefined, onCapture: () => undefined }));
    expect(html.replace(/<[^>]*>/gu, "")).toContain(expected);
    if (value.accessPasswordState !== "registered") expect(html).not.toContain(customer.accessPassword);
  });

  it("opens customer actions from the name and keeps capture separate from the latest confirmed record", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoRow, { customer, count: 3, latestAt: "2026-09-24T01:42:00.000Z", blocked: null,
      onView: () => undefined, onCapture: () => undefined }));
    expect(html).toContain("3장 · 10:42");
    expect(html).toContain('aria-label="농진 사진 기록"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-label="농진 카메라 촬영"');
    expect(html).toContain('data-recorded="true"');
    expect(html).not.toContain("더보기");
    expect(html.match(/<button/gu)).toHaveLength(2);
  });

  it("keeps history and capture available before a customer has a photo today", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoRow, { customer, blocked: null,
      directions: createElement(CustomerCardDirectionsLink, { customer, iconOnly: true }),
      onView: () => undefined, onCapture: () => undefined }));
    expect(html).toContain('aria-label="농진 사진 기록"');
    expect(html).toContain('aria-label="농진 카메라 촬영"');
    expect(html).not.toContain("data-recorded");
    expect(html).not.toMatch(/href=|길안내|주소 미등록/u);
  });

  it("keeps closed customers available for inspection without exposing access or capture controls", () => {
    const html = renderToStaticMarkup(createElement(DeliveryPhotoRow, { customer: { ...customer, status: "closed" }, blocked: null,
      directions: "길안내", onView: () => undefined, onCapture: () => undefined }));
    expect(html).toContain('aria-label="농진 사진 기록"');
    expect(html).toContain("영업 종료");
    expect(html).not.toContain(customer.accessPassword);
    expect(html).not.toMatch(/카메라 촬영|길안내/u);
  });

  it("keeps photo bytes out of browser key-value stores and service worker caches; only the explicit outbox may persist unsent files", () => {
    const files = ["delivery-photo-workspace.tsx", "delivery-photo-domain.ts", "delivery-photo-upload-state.ts", "delivery-photo-memory.ts",
      "delivery-photo-upload-memory.ts", "delivery-photo-input-controller.tsx", "delivery-photo-preparation.ts", "use-delivery-photo-data.ts",
      "delivery-photo-history.tsx", "delivery-photo-thumbnail.tsx", "delivery-photo-viewer.tsx", "use-delivery-photo-image.ts"];
    const source = files.map((file) => readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), "utf8")).join("\n");
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|serviceWorker|CacheStorage|BackgroundSync/u);
    const outbox = readFileSync(fileURLToPath(new URL("./delivery-photo-outbox.ts", import.meta.url)), "utf8");
    expect(outbox).toContain("onnuriway:private:delivery-photo-outbox:v1");
    expect(outbox).not.toMatch(/localStorage|sessionStorage|CacheStorage|BackgroundSync|fileBase64/u);
  });
});
