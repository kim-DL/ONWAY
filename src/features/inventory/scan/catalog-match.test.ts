import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { inventoryLocationMap, type InventoryProduct } from "@/domain/inventory";
import InternalMatches from "./internal-matches";
import { catalogCandidates } from "./catalog-match";
import { receiptLocationHint } from "./location-hint";

const record = (productId: string, name: string, specification = "", active = true) => ({
  productId, name, manufacturer: "", specification, status: active ? "active" as const : "inactive" as const,
});
const catalog = [
  record("small", "온누리 사과 주스", "150ml"), record("big", "온누리 사과 주스", "1 L"),
  record("orange", "온누리 오렌지 주스", "1,000ml"), record("other", "별빛 사과 주스", "150ml"),
  record("archived", "온누리 사과 주스", "150ml", false),
];
it("ranks photographs by visible identity and excludes a conflicting known sales-unit size", () => {
  const visual = [{ name: "온누리 사과주스", clues: "사과 그림과 온누리 로고" }];
  const matched = catalogCandidates(catalog, "", visual, "150 ml");
  expect(matched[0]?.productId).toBe("small");
  expect(matched.map(product => product.productId)).not.toContain("big");
  expect(matched.map(product => product.productId)).not.toContain("archived");
  expect(catalogCandidates(catalog, "", [{ name: "주스", clues: "매대에 사과 그림" }], "")).toEqual([]);
});
it("retains a worker choice for lookalikes and treats inner-piece weight separately", () => {
  const variants = [record("a", "바다 해물만두", "750g · 25g × 30개"), record("b", "바다 해물만두", "25g × 40개")];
  expect(catalogCandidates(variants, "바다 해물만두", [], "25g").map(p => p.productId)).toEqual(["b"]);
  expect(catalogCandidates(variants, "바다 해물만두", [], "").map(p => p.productId)).toEqual(["a", "b"]);
  expect(catalogCandidates(catalog, "", [], "")).toEqual([]);
});

it("shows only compatible known sizes for photographed text when the model has no visual guess", () => {
  const products = [record("family", "별뜰 감자만두", "1.2 kg"), record("retail", "별뜰 감자만두", "750 g · 25 g × 30개")];
  const stock = { ...inventoryLocationMap(0), freezer1: 7 };
  const html = renderToStaticMarkup(createElement(InternalMatches, {
    products: products.map(p => ({ ...p, quantityByLocation: stock })) as InventoryProduct[],
    name: "별뜰 감자만두", visual: [], net: "750 g", maker: "", linked: false, location: "refrigerated",
    onExisting() { throw Error("A suggestion must not select an item"); },
  }));
  expect(html).toContain("750 g");
  expect(html).not.toContain("1.2 kg");
  expect(html).toContain("기존 재고 냉동1 · 이번 입고 냉장");
  expect(html).toContain("품목 등록");
  expect(html.indexOf("750 g")).toBeLessThan(html.indexOf("기존 품목명 검색"));
});

it("compares only positive stock with the selected receipt location", () => {
  const product = { quantityByLocation: inventoryLocationMap(0) };
  expect(receiptLocationHint(product, "refrigerated")).toBeUndefined();
  product.quantityByLocation.freezer1 = 4;
  product.quantityByLocation.freezer2 = 1;
  expect(receiptLocationHint(product, "freezer2")).toBeUndefined();
  expect(receiptLocationHint(product, "sample")).toBe("기존 재고 냉동1·냉동2 · 이번 입고 샘플");
});

it("ranks a confirmed manufacturer first for otherwise identically named packages", () => {
  const products = [
    { ...record("a", "감자만두", "750g"), manufacturer: "초록식품" },
    { ...record("b", "감자만두", "750g"), manufacturer: "잎새식품" },
  ];
  expect(catalogCandidates(products, "감자만두", [], "750 g", "잎새식품")[0]?.productId).toBe("b");
});

it("uses the more fully supported variant when an extra qualifier is absent and honors a printed name over a conflicting visual guess", () => {
  const products = [record("lactose-free", "별뜰 락토프리 중지방 우유"), record("milk", "별뜰 중지방 우유")];
  const clues = [{ name: "별뜰 여름 중지방 우유", clues: "별뜰 로고가 있는 우유팩" }];
  expect(catalogCandidates(products, "계절한정", clues, "")[0]?.productId).toBe("milk");
  const conflicting = [{ name: products[0]!.name, clues: "파란 포장과 목장 그림" }];
  expect(catalogCandidates(products, products[1]!.name, conflicting, "")[0]?.productId).toBe("milk");
});

it("recognizes a joined catalog name when its brand and printed variant are corroborated on the package", () => {
  const records = [record("base", "별뜰 매콤면"), record("bowl", "별뜰매콤면큰사발면"), record("other", "다른쌀국수큰사발면")];
  const visual = [{ name: "별뜰 매콤면 큰컵", clues: "빨간 컵에 별뜰 글자" }];
  expect(catalogCandidates(records, "매콤면 큰사발면", visual, "")[0]?.productId).toBe("bowl");
  expect(catalogCandidates(records, "큰사발면", [], "").map(p => p.productId)).not.toContain("other");
});

it("compares equivalent printed units without assigning a per-piece or case weight to a sales unit", () => {
  const products = [record("wrong", "별뜰 만두", "1킬로그램"), record("right", "별뜰 만두", "0.75 kg"),
    record("inside", "별뜰 만두", "25g × 30개"), record("case", "별뜰 만두", "박스 총중량 12kg")];
  const result = catalogCandidates(products, "별뜰 만두", [], "750그램");
  expect(result[0]?.productId).toBe("right");
  expect(result.map(p => p.productId)).toEqual(expect.arrayContaining(["inside", "case"]));
  expect(result.some(p => p.productId === "wrong")).toBe(false);
  const drinks = [record("cup", "별뜰 우유", "200 밀리리터"), record("bottle", "별뜰 우유", "1,000 ml")];
  expect(catalogCandidates(drinks, "별뜰 우유", [], "1 LITER").map(p => p.productId)).toEqual(["bottle"]);
  const weights = [record("large", "별뜰 만두", "1.001kg"), record("small", "별뜰 만두", "1,000g")];
  expect(catalogCandidates(weights, "별뜰 만두", [], "1001 grams").map(p => p.productId)).toEqual(["large"]);
});
