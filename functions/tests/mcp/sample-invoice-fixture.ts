import type { Extraction } from "../../src/mcp/sample-invoice-model.js";
export function sampleFixture(reference = "DEMO-18"): Extraction {
  const names: Record<number,string> = { 1: "들기름 김전", 4: "봄단비 오징어김치전", 6: "봄단비 오징어부추전",
    8: "봄단비 쫀득참나물전", 9: "봄단비 한입녹두전" };
  return { supplier: "사옹원", reference, complete: true,
    rows: Array.from({ length: 9 }, (_, i) => {
      const n=i+1;
      return { rowNumber: n, name: names[n] ?? "봄단비 오징어김치전", brand: n === 1 ? "" : "봄단비", manufacturer: "사옹원", specification: "1kg",
        unit: "봉", quantityUnit: "봉", quantity: n === 1 ? 10 : names[n] ? 2 : 20, boxPackSize: 5, origin: "",
        priceState: names[n] ? "blank" : "numeric", unitPrice: names[n] ? null : n === 2 ? 0 : 5000 };
    }) };
}
