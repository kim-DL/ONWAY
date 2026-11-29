import { inventoryDateSchema } from "./inventory-contract.js";
import type { LabelReading } from "./inventory-scan-contract.js";

const location = /^(?:소비기한|유통기한)(?:은)?[:|·-]?(?:(?:제품|포장지?|용기|캔|병|봉지)의?)?(뚜껑|캡|밑면|바닥면?|아랫면|밑바닥|하단|윗면|상단|옆면|측면|뒷면|후면|봉합부|접합부|실링부)(?:에|의)?(?:별도|별도일자)?(?:표[기시]|인쇄|기재|날인|각인)(?:된)?(?:일자?|날짜)?(?:까지)?[.]?$/u;
const stamp = /^(?:(\d{4}|\d{2})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{1,2})\.?|(\d{4}|\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일)\s*(?:까지)?$/u;
const productionCode = /^(?:(?:[A-Z]\d{1,3}){1,2}|\d{1,2})$/u;

export function printedExpiryMark(raw: unknown): LabelReading["expiryMark"] {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 140) return;
  const quote = raw.trim();
  const normalized = quote.normalize("NFKC");
  const place = location.exec(normalized.replace(/\s/g, ""))?.[1];
  if (place) return { kind: "location", place, quote };

  // A Korean end marker separates the date from short factory/line codes on the same stamp.
  const end = quote.indexOf("까지");
  const evidence = end < 0 ? quote : quote.slice(0, end + 2);
  if (end >= 0) {
    const tail = quote.slice(end + 2).normalize("NFKC").trim();
    const codes = tail ? tail.split(/\s+/u) : [];
    if (codes.length > 2 || codes.some(code => !productionCode.test(code))) return;
  }
  const parts = stamp.exec(evidence.normalize("NFKC"));
  if (!parts) return;
  const year = (parts[1] ?? parts[5])!;
  if (year.length === 2 && (end < 0 || (parts[1] && Number(year) <= 12))) return;
  const value = [year.length === 2 ? "20" + year : year, (parts[3] ?? parts[6])!.padStart(2, "0"), (parts[4] ?? parts[7])!.padStart(2, "0")].join("-");
  if (inventoryDateSchema.safeParse(value).success) return { kind: "stamp", value, quote: evidence };
}
