import { expect, it } from "vitest";
import { catalogCandidates } from "./catalog-match";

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
