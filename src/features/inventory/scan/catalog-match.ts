import type { InventoryProduct } from "@/domain/inventory";
import type { LabelReading } from "@/domain/inventory-scan";

type Product = Pick<InventoryProduct, "productId" | "name" | "manufacturer" | "specification" | "status">;
export type VisualClue = NonNullable<LabelReading["visual"]>;
const fold = (text: string) => text.normalize("NFKC").toLocaleLowerCase("ko").replace(/[^\p{L}\p{N}%]/gu, "");
const words = (text: string) => [...new Set(text.normalize("NFKC").toLocaleLowerCase("ko").match(/[\p{L}\p{N}]+/gu) ?? [])]
  .filter(word => word.length > 1 && !/^\d+$/u.test(word));

// Use millionths of a gram or a millilitre so equivalent decimal amounts compare as integers.
const metricUnits = [
  [/^(kg|kilograms?|킬로그램)$/u, 1e9, "g"],
  [/^(g|grams?|그램)$/u, 1e6, "g"],
  [/^(mg|milligrams?|밀리그램)$/u, 1e3, "g"],
  [/^(l|lit(?:er|re)s?|리터)$/u, 1e9, "ml"],
  [/^(ml|millilit(?:er|re)s?|밀리리터)$/u, 1e6, "ml"],
] as const;

/** Only a standalone sales-unit amount is comparable. Further segments describe the contents inside it. */
function netAmount(text: string) {
  const front = text.split("·", 1)[0]!.normalize("NFKC").trim().toLowerCase();
  const amount = front.match(/^(?:(?:총\s*)?(?:내용량|중량|용량)\s*[:：]?\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:[.,]\d+)?)\s*([a-z가-힣]+)(?:\s*\/\s*(?:봉|팩|병|컵|캔|통))?$/u);
  if (!amount) return;
  const value = amount[1]!, unit = amount[2]!;
  const grouped = /^[1-9]\d{0,2}(?:,\d{3})+$/u.test(value);
  const decimal = grouped ? value.replaceAll(",", "") : value.replace(",", ".");
  const n = Number(decimal);
  if (!(n > 0 && Number.isFinite(n))) return;
  for (const [pattern, scale, dimension] of metricUnits) {
    if (pattern.test(unit)) return Math.round(n * scale) + dimension;
  }
}

/** A shortlist for the employee. A photograph never links an item or writes to stock. */
export function catalogCandidates<T extends Product>(products: T[], name: string, visual: VisualClue[], net: string, maker = "") {
  const primary = [name, ...visual.map(item => item.name)].map(fold).filter(Boolean);
  if (!primary.length) return [];
  const secondary = visual.map(item => fold(item.clues));
  const clues = [...primary, ...secondary];
  const expected = netAmount(net);
  const printedName = fold(name), manufacturer = fold(maker);
  const printedTerms = words(name);
  const active = products.filter(product => product.status === "active");
  const entries = active.map(product => ({ product, terms: new Set([...words(product.name), ...words(product.manufacturer)]) }));
  const frequency = new Map<string, number>();
  for (const { terms } of entries) for (const term of terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const ranked: { product: T; score: number; covered: boolean; printed: number }[] = [];
  for (const { product, terms } of entries) {
    const size = netAmount(product.specification);
    if (expected && size && expected !== size) continue;
    const title = fold(product.name);
    const exact = primary.includes(title);
    // Two observed parts can cover a joined catalog name even if one logo uses different lettering.
    const joined = printedTerms.some(term => {
      if (terms.has(term)) return false;
      const rest = title.endsWith(term) ? title.slice(0, -term.length) : title.startsWith(term) ? title.slice(term.length) : "";
      return rest.length >= 2 && rest !== term && primary.some(value => value.includes(rest));
    });
    let weight = 0, supported = 0, strongest = 0;
    for (const term of terms) {
      const rarity = Math.log2(1 + (active.length + 1) / (frequency.get(term)! + 1));
      const inName = primary.some(value => value.includes(term));
      if (inName) { supported++; strongest = Math.max(strongest, rarity); }
      if (inName || secondary.some(value => value.includes(term))) weight += rarity * (inName ? 1 : .3);
    }
    if (!exact && !joined && (supported === 0 || (supported === 1 && strongest < 1.65))) continue;
    // Reward an observed variant. A missing qualification alone cannot identify the standard version.
    const titleTerms = words(product.name);
    const covered = titleTerms.length > 0 && titleTerms.every(term => clues.some(value => value.includes(term)));
    const sameMaker = !!manufacturer && manufacturer === fold(product.manufacturer);
    ranked.push({ product, printed: title === printedName ? 2 : Number(joined), covered,
      score: weight + (exact ? 20 : 0) + (sameMaker ? 3 : 0) + (size && expected ? 2 : 0) });
  }
  return ranked.sort((a, b) => b.printed - a.printed || b.score - a.score || Number(b.covered) - Number(a.covered) || a.product.name.localeCompare(b.product.name, "ko")
    || a.product.productId.localeCompare(b.product.productId)).slice(0, 3).map(item => item.product);
}
