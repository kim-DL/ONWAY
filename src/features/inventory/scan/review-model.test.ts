import { expect, it } from "vitest";
import { autoFillAllowed, identityDifference, innerSalesUnit, labelSuggestions, needsPackChoice, supplementSpecification, type Suggestion } from "./review-model";
it("offers expiry and case packs from a product photo without applying them automatically", () => {
  const printed = (value: string) => ({ value, quote: value });
  const items = labelSuggestions({ kind: "single", name: printed("검증 만두"), manufacturer: null, origin: null,
    netContent: printed("750g"), innerContents: printed("25g × 30개"), casePack: { count: 8, unit: "봉", quote: "1박스 8봉" },
    expiry: printed("2027-02-01") }, "사진 1");
  expect(items.find(i => i.field === "specification")?.value).toBe("750g · 25g × 30개");
  expect(items.find(i => i.field === "expiry")).toMatchObject({ source: "사진 1", value: "2027-02-01" });
  expect(items.filter(i => autoFillAllowed(i, "", false)).map(i => i.field)).toEqual(["name", "specification"]);
  expect(items.some(i => autoFillAllowed(i, "직원이 쓴 값", false) || autoFillAllowed(i, "", true))).toBe(false);
});
it("offers a stamped end only for explicit confirmation and never for a targeted origin or pack crop", () => {
  const base = { kind: "single" as const, name: null, manufacturer: null, origin: null, expiry: null,
    netContent: null, innerContents: null, casePack: null };
  const mark = { kind: "stamp" as const, value: "2027-05-03", quote: "27.05.03 까 지" };
  const reading = { ...base, expiryMark: mark };
  const items = labelSuggestions(reading, "사진 1");
  expect(items).toEqual([{ field: "expiry", value: mark.value, evidence: mark.quote, source: "사진 1" }]);
  expect(autoFillAllowed(items[0]!, "", false)).toBe(false);
  for (const fields of ["origin", "package"] as const) expect(labelSuggestions(reading, "사진 1", fields)).toEqual([]);
  expect(labelSuggestions({ ...reading, kind: "multiple" }, "사진 1")).toEqual([]);
  expect(labelSuggestions({ ...base, expiryMark: { ...mark, quote: "2027.05.03" } }, "사진 1")).toEqual([]);
});
it("offers the printed inner and outer sales units without converting them to case stock", () => {
  const printed = (value: string) => ({ value, quote: value });
  const reading = { kind: "single" as const, name: null, manufacturer: null, origin: null, casePack: null, expiry: null };
  for (const [outer, inner, amount, count] of [["600 g", "120 g×5봉지", "120 g", "5"], ["500 g", "125 g×4봉지", "125 g", "4"]] as const) {
    const [spec] = labelSuggestions({ ...reading, netContent: printed(outer), innerContents: printed(inner) }, "사진 2");
    expect(innerSalesUnit(spec!)).toEqual({ amount, count, unit: "봉지" });
    expect(autoFillAllowed(spec!, "", false)).toBe(false);
    expect(labelSuggestions({ ...reading, netContent: printed(outer), innerContents: printed(inner) }, "사진 2")).toHaveLength(1);
  }
  const spec = (net: string, inner: string): Suggestion => ({ field: "specification", value: net + " · " + inner, net, inner, evidence: inner, source: "사진 2" });
  expect(innerSalesUnit(spec("0.6 kg", "120 g × 5팩"))?.amount).toBe("120 g");
  expect(innerSalesUnit(spec("600 g", "120 g × 4팩"))).toBeUndefined();
  expect(autoFillAllowed(spec("600 g", "120 g × 4팩"), "", false)).toBe(false);
  expect(autoFillAllowed(spec("750 g", "25 g × 30개"), "", false)).toBe(true);
  expect(innerSalesUnit(spec("600 g", "120 ml × 5병"))).toBeUndefined();
  const front: Suggestion = { field: "specification", value: "0.6 kg", net: "0.6 kg", source: "사진 1", evidence: "0.6 kg" };
  const combined = supplementSpecification([front], spec("600 g", "120 g × 5봉지"));
  expect(needsPackChoice(combined, "0.6 kg", false)).toBe(true);
  expect(needsPackChoice(combined, "0.6 kg", true)).toBe(false);
  expect(needsPackChoice(combined, "120 g", false)).toBe(false);
});

it("holds the other face's fields when the printed name or unit weight changes", () => {
  const spec = (net: string): Suggestion => ({ field: "specification", net, value: net, evidence: net, source: "사진 2" });
  expect(identityDifference("만두", "0.75 kg · 30개입", [spec("750g")])).toBeUndefined();
  expect(identityDifference("만두", "750 g", [spec("1.2 kg")])).toEqual({ field: "specification", before: "750 g", after: "1.2 kg" });
  expect(identityDifference("만두", "한 박스 12 kg", [spec("750 g")])).toBeUndefined();
  expect(identityDifference("만두", "", [{ ...spec(""), field: "name", value: "새우만두" }])?.field).toBe("name");
});

it("supplements a prior front-face weight with back-face contents while preserving employee edits", () => {
  const front: Suggestion = { field: "specification", value: "750g", net: "750g", source: "사진 1", evidence: "내용량 750g" };
  const back: Suggestion = { field: "specification", value: "30개입", inner: "30개입", source: "사진 2", evidence: "1봉 30개입" };
  const result = supplementSpecification([front], back);
  expect(result.value).toBe("750g · 30개입"); expect(result.replaces).toBe("750g");
  expect(autoFillAllowed(result, "750g", false)).toBe(true);
  expect(autoFillAllowed(result, "직접 입력", true)).toBe(false);
  expect(autoFillAllowed(result, "", true)).toBe(false);
});
