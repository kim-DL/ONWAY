// GS1 comparison form. Preserve the check digit and packaging indicator.
export function canonicalGtin(raw: string): string | null {
  const digits = raw.trim();
  if (!/^(?:\d{8}|\d{12,14})$/.test(digits) || /^0+$/.test(digits)) return null;
  const padded = digits.padStart(14, "0");
  let sum = 0;
  for (let i = 0; i < 14; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return sum % 10 === 0 ? padded : null;
}
