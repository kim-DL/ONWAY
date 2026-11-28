import { z } from "zod";
import { canonicalGtin } from "./inventory-gtin.js";

export { canonicalGtin };
export const gtinSchema = z.string().max(14).refine((value) => canonicalGtin(value) !== null, "바코드 숫자를 확인해주세요.").transform((value) => canonicalGtin(value)!);
export const scanBarcodeLinkSchema = z.object({ code: gtinSchema, level: z.enum(["unit", "case"]) }).strict();
export type ScanBarcodeLink = z.infer<typeof scanBarcodeLinkSchema>;
export const scanBarcodesSchema = z.array(scanBarcodeLinkSchema).min(1).max(3)
  .refine((links) => new Set(links.map((link) => link.code)).size === links.length, "같은 바코드를 중복해서 연결할 수 없습니다.");
