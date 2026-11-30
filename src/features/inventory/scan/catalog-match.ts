import { netAmount } from "./net-amount.ts";
import type { InventoryProduct } from "@/domain/inventory";
import type { LabelReading } from "@/domain/inventory-scan";

type Product = Pick<InventoryProduct, "productId" | "name" | "manufacturer" | "specification" | "status">;
export type VisualClue = NonNullable<LabelReading["visual"]>;
const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}%]/gu, "");
const words = (text: string) => [...new Set(text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
  .filter(word => word.length > 1 && !/^\d+$/u.test(word));

export function prepareCatalog<T extends Product>(products: T[]) {
  const frequency = new Map<string, number>();
  const entries = products.filter(product => product.status === "active").map(product => {
    const titleTerms = words(product.name);
    const terms = new Set([...titleTerms, ...words(product.manufacturer)]);
    for (const term of terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return { product, titleTerms, terms, title: fold(product.name), maker: fold(product.manufacturer), size: netAmount(product.specification) };
  });
  return { entries, frequency };
}

/** A shortlist for the employee. A photograph never links an item or writes to stock. */
export function catalogCandidates<T extends Product>(catalog: T[] | ReturnType<typeof prepareCatalog<T>>, name: string, visual: VisualClue[], net: string, maker = "") {
  const primary = [name, ...visual.map(item => item.name)].map(fold).filter(Boolean);
  if (!primary.length) return [];
  const secondary = visual.map(item => fold(item.clues));
  const clues = [...primary, ...secondary];
  const expected = netAmount(net);
  const printedName = fold(name), manufacturer = fold(maker);
  const printedTerms = words(name);
  const { entries, frequency } = Array.isArray(catalog) ? prepareCatalog(catalog) : catalog;
  const ranked: { product: T; score: number; covered: boolean; printed: number }[] = [];
  for (const { product, titleTerms, terms, title, size, maker: productMaker } of entries) {
    if (expected && size && expected !== size) continue;
    const exact = primary.includes(title);
    // Two observed parts can cover a joined catalog name even if one logo uses different lettering.
    const joined = printedTerms.some(term => {
      if (terms.has(term)) return false;
      const rest = title.endsWith(term) ? title.slice(0, -term.length) : title.startsWith(term) ? title.slice(term.length) : "";
      return rest.length >= 2 && rest !== term && primary.some(value => value.includes(rest));
    });
    let weight = 0, supported = 0, strongest = 0;
    for (const term of terms) {
      const rarity = Math.log2(1 + (entries.length + 1) / (frequency.get(term)! + 1));
      const inName = primary.some(value => value.includes(term));
      if (inName) { supported++; strongest = Math.max(strongest, rarity); }
      if (inName || secondary.some(value => value.includes(term))) weight += rarity * (inName ? 1 : .3);
    }
    if (!exact && !joined && (supported === 0 || (supported === 1 && strongest < 1.65))) continue;
    // Reward an observed variant. A missing qualification alone cannot identify the standard version.
    const covered = titleTerms.length > 0 && titleTerms.every(term => clues.some(value => value.includes(term)));
    const sameMaker = !!manufacturer && manufacturer === productMaker;
    ranked.push({ product, printed: title === printedName ? 2 : Number(joined), covered,
      score: weight + (exact ? 20 : 0) + (sameMaker ? 3 : 0) + (size && expected ? 2 : 0) });
  }
  return ranked.sort((a, b) => b.printed - a.printed || b.score - a.score || Number(b.covered) - Number(a.covered) || a.product.name.localeCompare(b.product.name, "ko")
    || a.product.productId.localeCompare(b.product.productId)).slice(0, 3).map(item => item.product);
}
