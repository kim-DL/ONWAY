import type { LabelReading } from "./inventory-scan-contract.js";

// Korean labels commonly use 호주 for 오스트레일리아 and 국산 for a domestic ingredient.
const countryNames = new Set(["국", "국내", "외국", "수입", "한국", "호주", "뉴질랜드", "대만"]);
const regions = new Intl.DisplayNames("ko", { type: "region", fallback: "none" });
for (const first of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  for (const last of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const country = regions.of(first + last);
    if (country) countryNames.add(country.replace(/\s/gu, ""));
  }
}

const header = /원산지|원재료|원료명|제조원|제조사|제조국|생산자|판매원|유통사|수입원|알레르기|함량/u;
function printedPair(quote: string) {
  const text = quote.normalize("NFKC").trim();
  // In 소맥분(밀:미국산,호주산), the countries apply to the wheat inside the parentheses.
  const nested = /^[가-힣\w -]+\(([^():]+:[^():]+)\)$/u.exec(text);
  const pair = /^([가-힣A-Za-z][가-힣A-Za-z\d -]{0,29}?)\s*(?::\s*([^():]+)|\(([^():]+)\))$/u.exec(nested?.[1] ?? text);
  if (!pair || header.test(pair[1]!)) return;
  const places = (pair[2] ?? pair[3])!.split(/\s*[,·/]\s*/u).map(place => place.trim());
  if (!places.every(place => countryNames.has(place.replace(/\s/gu, "").replace(/산$/u, "")))) return;
  return pair[1]!.trim() + "(" + places.join(", ") + ")";
}

export function printedIngredientOrigins(raw: unknown): LabelReading["origin"] {
  if (!Array.isArray(raw)) return null;
  const pairs = new Map<string, string>();
  for (const quote of raw) {
    if (typeof quote !== "string" || !quote.trim() || quote.length > 120) continue;
    const pair = printedPair(quote);
    if (pair && !pairs.has(pair)) pairs.set(pair, quote.trim());
  }
  const names: string[] = [], quotes: string[] = [];
  for (const [name, quote] of pairs) {
    if (("원재료: " + [...names, name].join(" · ") + " 등").length > 200 || [...quotes, quote].join(" / ").length > 240) break;
    names.push(name); quotes.push(quote);
  }
  if (!names.length) return null;
  return { value: "원재료: " + names.join(" · ") + (names.length < pairs.size ? " 등" : ""), quote: quotes.join(" / ") };
}
