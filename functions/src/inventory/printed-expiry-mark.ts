import { inventoryDateSchema } from "./inventory-contract.js";
import type { LabelReading } from "./inventory-scan-contract.js";

const location = /^(?:소비기한|유통기한)(?:은)?[:|·-]?(?:(?:제품|포장지?|용기|캔|병|봉지)의?)?(뚜껑|캡|밑면|바닥면?|아랫면|밑바닥|하단|윗면|상단|옆면|측면|뒷면|후면|봉합부|접합부|실링부)(?:에|의)?(?:별도|별도일자)?(?:표[기시]|인쇄|기재|날인|각인)(?:된)?(?:일자?|날짜)?(?:까지)?[.]?$/u;
const stamp = /^(?:(\d{4})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{1,2})\.?|(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일)\s*(?:까지)?$/u;

export function printedExpiryMark(raw: unknown): LabelReading["expiryMark"] {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 140) return;
  const quote = raw.trim();
  const normalized = quote.normalize("NFKC");
  const place = location.exec(normalized.replace(/\s/g, ""))?.[1];
  if (place) return { kind: "location", place, quote };

  // Bare numbers, ambiguous date order and any neighbouring label need human interpretation.
  const parts = stamp.exec(normalized);
  if (!parts) return;
  const value = [parts[1] ?? parts[5], (parts[3] ?? parts[6])!.padStart(2, "0"), (parts[4] ?? parts[7])!.padStart(2, "0")].join("-");
  if (inventoryDateSchema.safeParse(value).success) return { kind: "stamp", value, quote };
}
