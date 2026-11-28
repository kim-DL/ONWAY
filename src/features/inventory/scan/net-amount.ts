// Use millionths of a gram or a millilitre so equivalent decimal amounts compare as integers.
const metricUnits = [
  [/^(kg|kilograms?|킬로그램)$/u, 1e9, "g"],
  [/^(g|grams?|그램)$/u, 1e6, "g"],
  [/^(mg|milligrams?|밀리그램)$/u, 1e3, "g"],
  [/^(l|lit(?:er|re)s?|리터)$/u, 1e9, "ml"],
  [/^(ml|millilit(?:er|re)s?|밀리리터)$/u, 1e6, "ml"],
] as const;

/** Only a standalone sales-unit amount is comparable. Further segments describe the contents inside it. */
export function netAmount(text: string, count = 1) {
  const front = text.split("·", 1)[0]!.normalize("NFKC").trim().toLowerCase();
  const amount = front.match(/^(?:(?:총\s*)?(?:내용량|중량|용량)\s*[:：]?\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:[.,]\d+)?)\s*([a-z가-힣]+)(?:\s*\/\s*(?:봉|팩|병|컵|캔|통))?$/u);
  if (!amount) return;
  const value = amount[1]!, unit = amount[2]!;
  const grouped = /^[1-9]\d{0,2}(?:,\d{3})+$/u.test(value);
  const decimal = grouped ? value.replaceAll(",", "") : value.replace(",", ".");
  const n = Number(decimal);
  if (!(n > 0 && Number.isFinite(n))) return;
  for (const [pattern, scale, dimension] of metricUnits) {
    if (pattern.test(unit)) return Math.round(n * scale * count) + dimension;
  }
}
