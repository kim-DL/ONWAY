import { netAmount } from "./net-amount.ts";
import type { InventoryProduct, InventoryProductDraft, InventoryLotDraft } from "@/domain/inventory";
import type { LabelReading, ScanField } from "@/domain/inventory-scan";

export type RegionFields = "all" | "package" | "origin";
export type Suggestion = {
  field: ScanField; value: string; evidence: string; source: string; unit?: string;
  net?: string; inner?: string; replaces?: string;
};
export const scanFieldLabels: Record<ScanField, string> = {
  name: "품목명", manufacturer: "제조사", origin: "원산지", specification: "규격", boxPackSize: "박스 입수", expiry: "이번 입고 소비·유통기한",
};
export const compactScanText = (text: string) => text.normalize("NFKC").replace(/\s/g, "").toLocaleLowerCase("ko");
export const sameText = (a: string, b: string) => compactScanText(a) === compactScanText(b);
export function printedExpiry(reading: LabelReading) {
  if (reading.kind !== "single") return;
  if (reading.expiry) return { ...reading.expiry, confirm: false };
  const mark = reading.expiryMark;
  if (mark?.kind === "stamp") return { value: mark.value, quote: mark.quote, confirm: !/까\s*지\s*$/u.test(mark.quote) };
}
export function labelSuggestions(reading: LabelReading, source: string, fields: RegionFields = "all"): Suggestion[] {
  if (reading.kind !== "single") return [];
  const result: Suggestion[] = [];
  for (const field of ["name", "manufacturer", "origin"] as const) {
    const item = reading[field];
    if (item) result.push({ field, value: item.value, evidence: item.quote, source });
  }
  const spec = [reading.netContent, reading.innerContents].filter(item => item !== null);
  const combined = [...new Set(spec.map(item => item.value))].join(" · ");
  if (spec.length) result.push({ field: "specification", value: combined.length <= 200 ? combined : spec[0]!.value,
    evidence: [...new Set(spec.map(item => item.quote))].join(" / "), source,
    ...(reading.netContent ? { net: reading.netContent.value } : {}), ...(reading.innerContents ? { inner: reading.innerContents.value } : {}) });
  const pack = reading.casePack;
  if (pack) result.push({ field: "boxPackSize", value: String(pack.count), unit: pack.unit, evidence: pack.quote, source });
  if (fields === "package") return result.filter(item => item.field === "specification" || item.field === "boxPackSize");
  if (fields === "origin") return result.filter(item => item.field === "origin");
  // A product photo may be from another delivery. Only suggest an explicit end date.
  const date = printedExpiry(reading);
  if (date && !date.confirm) result.push({ field: "expiry", value: date.value, evidence: date.quote, source });
  return result;
}
export function supplementSpecification(previous: Suggestion[], next: Suggestion): Suggestion {
  if (next.field !== "specification") return next;
  const prior = previous.findLast(item => item.field === "specification"
    && (!item.net || !next.net || sameText(item.net, next.net)
      || (!!netAmount(item.net) && netAmount(item.net) === netAmount(next.net)))
    && (!item.inner || !next.inner || sameText(item.inner, next.inner))
    && ((!item.net && !!next.net) || (!item.inner && !!next.inner)));
  if (!prior) return next;
  const net = next.net ?? prior.net;
  const inner = next.inner ?? prior.inner;
  const value = [net, inner].filter(Boolean).join(" · ");
  if (value.length > 200) return next;
  return { ...next, value, ...(net ? { net } : {}), ...(inner ? { inner } : {}), replaces: prior.value,
    source: [prior.source, next.source].join(" + "), evidence: [...new Set([prior.evidence, next.evidence])].join(" / ") };
}
export function editorValue(field: ScanField, draft: InventoryProductDraft, lot: InventoryLotDraft): string {
  return field === "expiry" ? lot.expiryState === "dated" ? lot.expiryDate ?? "" : "미확인" : String(draft[field] ?? "");
}
function printedInnerUnit(item: Suggestion) {
  if (item.field !== "specification" || !item.inner) return;
  const inner = item.inner.normalize("NFKC").trim();
  const match = inner.match(/^(\d+(?:[.,]\d+)?\s*(?:kg|mg|g|ml|l|킬로그램|그램|밀리리터|리터))\s*[×x*]\s*([1-9]\d{0,3})\s*(봉지|봉|팩|병|캔|통|컵)(?:입)?$/iu);
  if (!match || Number(match[2]) < 2) return;
  return { amount: match[1]!, count: match[2]!, unit: match[3]! };
}
export function innerSalesUnit(item: Suggestion) {
  const inner = printedInnerUnit(item);
  const total = item.net && netAmount(item.net);
  if (inner && total && netAmount(inner.amount, Number(inner.count)) === total) return inner;
}

export type IdentityDifference = { field: "name" | "specification" | "barcode" | "appearance"; before: string; after: string };
export function identityDifference(name: string, specification: string, items: Suggestion[]): IdentityDifference | undefined {
  const nextName = items.find(item => item.field === "name")?.value;
  if (name && nextName && !sameText(name, nextName)) return { field: "name", before: name, after: nextName };
  const nextNet = items.find(item => item.net)?.net;
  const current = netAmount(specification);
  const next = nextNet && netAmount(nextNet);
  if (current && next && current !== next) return { field: "specification", before: specification, after: nextNet! };
}

// A second face can reveal that a provisional weight belonged to a multipack.
export function needsPackChoice(s: Suggestion, current: string, touched: boolean) {
  return !touched && !!s.replaces && sameText(current, s.replaces) && !!printedInnerUnit(s);
}
export function autoFillAllowed(s: Suggestion, current: string, touched: boolean) {
  return !touched && !printedInnerUnit(s) && (!current || (!!s.replaces && sameText(current, s.replaces))) && ["name", "origin", "specification"].includes(s.field);
}
export function similarProducts(products: InventoryProduct[], name: string) {
  const key = compactScanText(name);
  if (key.length < 2) return [];
  const exact: InventoryProduct[] = [], partial: InventoryProduct[] = [];
  for (const product of products) {
    if (product.status !== "active") continue;
    const title = compactScanText(product.name);
    if (title === key) {
      exact.push(product);
      if (exact.length === 5) return exact;
    } else if (partial.length < 5 && title.includes(key)) partial.push(product);
  }
  return [...exact, ...partial].slice(0, 5);
}
