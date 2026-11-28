import type { InventoryProduct } from "@/domain/inventory";
import type { LabelReading } from "@/domain/inventory-scan";

type Product = Pick<InventoryProduct, "productId" | "name" | "manufacturer" | "specification" | "status">;
export type VisualClue = NonNullable<LabelReading["visual"]>;
const fold = (text: string) => text.normalize("NFKC").toLocaleLowerCase("ko").replace(/[^\p{L}\p{N}%]/gu, "");
const words = (text: string) => [...new Set(text.normalize("NFKC").toLocaleLowerCase("ko").match(/[\p{L}\p{N}]+/gu) ?? [])]
  .filter(word => word.length > 1 && !/^\d+$/u.test(word));

function amounts(text: string) {
  const numbers = text.normalize("NFKC").toLowerCase().replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu, "").replace(/(\d),(\d{1,2})(?=\s*(?:kg|ml|mg|g|l)\b)/gu, "$1.$2");
  return [...numbers.matchAll(/(\d+(?:\.\d+)?)\s*(kg|ml|mg|g|l|㎖)(?![a-z])/gu)]
    .map(([, number, unit]) => Number(number) * (unit === "kg" || unit === "l" ? 1000 : unit === "mg" ? .001 : 1)
      + (unit === "l" || unit === "ml" || unit === "㎖" ? "ml" : "g"));
}

/** A shortlist for the employee. A photograph never links an item or writes to stock. */
export function catalogCandidates<T extends Product>(products: T[], name: string, visual: VisualClue[], net: string) {
  const primary = [name, ...visual.map(item => item.name)].map(fold).filter(Boolean);
  if (!primary.length) return [];
  const secondary = visual.map(item => fold(item.clues));
  const expected = amounts(net);
  const active = products.filter(product => product.status === "active");
  const entries = active.map(product => ({ product, terms: new Set([...words(product.name), ...words(product.manufacturer)]) }));
  const frequency = new Map<string, number>();
  for (const { terms } of entries) for (const term of terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const ranked: { product: T; score: number }[] = [];
  for (const { product, terms } of entries) {
    const front = product.specification.split("·")[0] ?? "";
    const sizes = /[×*]|\d\s*x\s*\d/iu.test(front) ? [] : amounts(front);
    if (sizes.length > 1) sizes.length = 0;
    if (expected.length && sizes.length && !expected.some(size => sizes.includes(size))) continue;
    const exact = primary.includes(fold(product.name));
    let weight = 0, supported = 0, strongest = 0;
    for (const term of terms) {
      const rarity = Math.log2(1 + (active.length + 1) / (frequency.get(term)! + 1));
      const inName = primary.some(value => value.includes(term));
      if (inName) { supported++; strongest = Math.max(strongest, rarity); }
      if (inName || secondary.some(value => value.includes(term))) weight += rarity * (inName ? 1 : .3);
    }
    if (!exact && (supported === 0 || (supported === 1 && strongest < 1.65))) continue;
    ranked.push({ product, score: weight + (exact ? 20 : 0) + (sizes.length && expected.length ? 2 : 0) });
  }
  return ranked.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name, "ko")
    || a.product.productId.localeCompare(b.product.productId)).slice(0, 3).map(item => item.product);
}
