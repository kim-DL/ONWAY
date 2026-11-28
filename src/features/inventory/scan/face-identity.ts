import type { LabelReading } from "@/domain/inventory-scan";
import { netAmount } from "./net-amount.ts";
import { compactScanText, identityDifference, sameText, type IdentityDifference, type Suggestion } from "./review-model.ts";

export type ReadFace = Partial<Pick<LabelReading, "name" | "netContent" | "visual">>;

// Compare only a Han logo and its Hangul reading. Keep every flavour, size word and numeral.
function corroboratedLogo(front: ReadFace, next: ReadFace, current: string) {
  if (!front.name || !next.name || !sameText(current, front.name.value)) return false;
  const amount = netAmount(front.netContent?.value ?? "");
  if (!amount || amount !== netAmount(next.netContent?.value ?? "")) return false;
  const left = compactScanText(front.name.value), right = compactScanText(next.name.value);
  const han = /\p{Script=Han}/u, hangul = /[가-힣]/u;
  const [logo, korean] = han.test(left) ? [left, right] : [right, left];
  if (!han.test(logo) || han.test(korean) || logo.length !== korean.length) return false;
  let shared = 0;
  for (let i = 0; i < logo.length; i++) {
    if (logo[i] === korean[i]) {
      if (hangul.test(korean[i]!)) shared++;
    } else if (!han.test(logo[i]!) || !hangul.test(korean[i]!)) return false;
  }
  if (shared < 2 || logo.localeCompare(korean, "ko", { sensitivity: "base" }) !== 0) return false;
  const logoFace = han.test(left) ? front : next;
  return compactScanText(logoFace.visual?.name ?? "").includes(korean);
}

export function comparePackageFace(name: string, specification: string, items: Suggestion[], next: ReadFace & Pick<LabelReading, "faceComparison">, earlier: ReadFace[]): IdentityDifference | undefined {
  const comparison = next.faceComparison;
  // A bare stamp is linked to a labelled face through its own employee confirmation.
  if (comparison && (comparison.verdict === "different" || (comparison.verdict === "uncertain" && (items.length || next.name || next.visual)))) {
    return { field: "appearance", before: comparison.first, after: comparison.second };
  }
  const difference = identityDifference(name, specification, items);
  const printed = earlier.flatMap(face => face.name ? [face.name.value] : []);
  if (difference?.field === "name") {
    const acceptedSpelling = printed.some(value => sameText(value, difference.before))
      && printed.some(value => sameText(value, difference.after));
    if (acceptedSpelling || earlier.some(face => corroboratedLogo(face, next, name))) {
      return identityDifference("", specification, items);
    }
  }
  if (difference) return difference;
  // Faces with just a stamped date or an origin have no new product identity to compare.
  const incoming = [next.name?.value, next.visual?.name].filter((v): v is string => !!v);
  const prior = earlier.flatMap(face => [face.name?.value, face.visual?.name]).filter((v): v is string => !!v);
  if (!prior.length) return;
  if (!incoming.length) {
    const lotField = items.find(item => item.field === "expiry" || item.field === "origin");
    if (!comparison && lotField) return { field: "appearance", before: prior[0]!, after: lotField.evidence };
    return;
  }
  const nextName = next.name?.value;
  if (nextName && printed.length && !printed.some(value => sameText(value, nextName))) {
    return { field: "name", before: printed[0]!, after: nextName };
  }
  if (comparison?.verdict === "same") return;
  const candidates = earlier.flatMap(face => face.visual ? [face.visual.name] : []);
  const candidate = next.visual?.name;
  if (candidate && candidates.length && !candidates.some(value => sameText(value, candidate))) {
    return { field: "appearance", before: comparison?.first ?? candidates[0]!, after: comparison?.second ?? candidate };
  }
  if (prior.some(before => incoming.some(after => sameText(before, after)))) return;
  return { field: "appearance", before: prior[0]!, after: incoming[0]! };
}
