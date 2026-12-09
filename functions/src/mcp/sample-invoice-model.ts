import { z } from "zod";
import { inventoryDateSchema, inventoryIdSchema, inventoryQuantitySchema } from "../inventory/inventory-contract.js";
import { deliveryFileSchema } from "./delivery-files.js";

const cell = z.string().trim().max(200);
const pack = z.number().int().positive().max(1_000_000);
const rowNumber = z.number().int().positive().max(9999);
const unique = (numbers: number[]) => new Set(numbers).size === numbers.length;
export const samplePreviewInput = z.object({
  files: z.array(deliveryFileSchema).length(1),
  selection: z.union([z.literal("blank_price"), z.array(rowNumber).min(1).max(60).refine(unique)]),
  requireWriteAccess: z.boolean().default(false), managementDate: inventoryDateSchema.nullable(), missingOrigin: cell.optional(),
}).strict();
const decision = z.object({ rowNumber, productId: inventoryIdSchema.nullable(), confirmedExpiry: inventoryDateSchema.nullable().default(null) }).strict();
export const sampleCommitInput = z.object({
  planId: z.uuid(), approvalToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  supplier: cell.min(1), reference: cell.min(1),
  runRows: z.array(rowNumber).min(1).max(4).refine(unique),
  decisions: z.array(decision).min(1).max(60).refine(rows => unique(rows.map(r => r.rowNumber))),
}).strict();
export const sampleChatApprovalInput = z.object({
  planId: z.uuid().describe("직전에 사용자에게 보여 준 카드의 chatApproval.planId"),
  userMessage: z.string().trim().min(1).max(300).describe("카드 확인 후 사용자가 보낸 최신 승인 메시지 원문. 요약하거나 문구·행을 덧붙이지 마세요."),
}).strict();

export function sampleChatSelection(message: string): "all" | number[] | null {
  const text = message.normalize("NFKC").trim().replace(/[.!。！]+$/u, "").replace(/\s+/gu, " ").trim();
  const command = /(?:승인|등록|입고)\s*(?:할게(?:요)?|할께(?:요)?|합니다|해\s*(?:줘(?:요)?|주세요))$/u.exec(text);
  if (!command) return null;
  const scope = text.slice(0, command.index).trim();
  if (!scope || /^(?:전부|모두|전체|이 카드)$/u.test(scope)) return "all";
  if (!/^[1-9]\d{0,3}\s*번?(?:\s*(?:[,·ㆍ、]|과|와|및)\s*[1-9]\d{0,3}\s*번?)*\s*(?:행(?:만)?|만)$/u.test(scope)) return null;
  const selected = [...scope.matchAll(/\d+/gu)].map(m => Number(m[0]));
  return selected.length <= 60 && unique(selected) ? selected : null;
}
export type SampleDecision = z.infer<typeof decision>;
const extractedRow = z.object({
  rowNumber, name: cell, brand: cell, manufacturer: cell, specification: cell, origin: cell,
  unit: cell.max(20), quantityUnit: cell.max(20), quantity: inventoryQuantitySchema.positive().nullable(),
  boxPackSize: pack.nullable(), priceState: z.enum(["blank", "numeric", "unreadable"]),
  unitPrice: z.number().nonnegative().nullable(),
}).strict();
export const invoiceExtraction = z.object({ complete: z.boolean(), supplier: cell, reference: cell,
  rows: z.array(extractedRow).min(1).max(60) }).strict();
export type Extraction = z.infer<typeof invoiceExtraction>;
type Line = z.infer<typeof extractedRow>;
export const skuSchema = z.object({ productId: inventoryIdSchema, name: cell.min(1), manufacturer: cell,
  specification: cell, unitLabel: cell, status: z.enum(["active","inactive","deleted"]), revision: z.number().int(),
  stockRevision: z.number().int() });
const sampleRowSchema = extractedRow.extend({ baseQuantity: inventoryQuantitySchema.nullable(), kind: z.enum(["existing","new","review","blocked"]),
  message: z.string(), candidates: z.array(skuSchema), matchedId: inventoryIdSchema.nullable() });
export const samplePreviewResult = z.object({ status: z.literal("ok"), state: z.literal("awaiting_approval"),
  supplier: cell, reference: cell, savedRows: z.array(rowNumber), previousReferences: z.array(z.object({ supplier: cell, reference: cell })).max(6), identityBound: z.boolean(), managementDate: inventoryDateSchema.nullable(), rows: z.array(sampleRowSchema),
  validUntil: z.number().int(), selection: samplePreviewInput.shape.selection, sourceCount: z.number().int(), canWrite: z.boolean(),
  chatApproval: z.object({ planId: z.uuid(), eligibleRows: z.array(rowNumber), canApproveAll: z.boolean() }).nullable(),
}).strict();
const sampleRowResult = z.object({ rowNumber, state: z.enum(["saved","already_saved","failed"]), message: z.string(),
  code: z.string().optional() }).strict();
export const sampleCommitResult = z.object({ status: z.literal("ok"), results: z.array(sampleRowResult).max(4) }).strict();
export const sampleChatApprovalResult = z.object({ status: z.literal("ok"), results: z.array(sampleRowResult).max(60),
  remainingRows: z.array(rowNumber).max(60) }).strict();
export type Sku = z.infer<typeof skuSchema>;
export const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
function nameParts(name: string, spec: string) {
  const size = normalize(spec).replace(/\/[^/]+$/u, "");
  const strip = (s: string) => size && s.endsWith(size) ? s.slice(0, -size.length) : s;
  const whole = strip(normalize(name));
  const words = name.trim().split(/\s+/u).map(normalize).filter(w => w !== size);
  return { whole, core: strip(words.at(-1) ?? "") };
}
function similarName(a: string, b: string) {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const grams = (s: string) => new Set(Array.from(s.slice(1), (_, i) => s.slice(i, i + 2)));
  const left = grams(a), right = grams(b);
  return Array.from(left).filter(g => right.has(g)).length * 2 / (left.size + right.size) >= 0.65;
}
function productFields(row: Line, supplier: string): Line {
  // This supplier prints its own maker and family in the item cell. Only
  // resolve its known notation when the document and row corroborate it.
  const supplierName = normalize(supplier).replace(/^(?:\(주\)|주식회사)/u, "");
  if (supplierName !== "사옹원") return row;
  const item = row.name.normalize("NFKC").match(/^(?:\(\s*냉동\s*\)\s*)?사옹원\s*\/\s*(.+)$/u);
  if (!item && row.manufacturer !== "사옹원") return row;
  if (row.manufacturer && normalize(row.manufacturer).replace(/^(?:\(주\)|주식회사)/u, "") !== supplierName) return row;
  let label = (item?.[1] ?? row.name).trim();
  let specification = row.specification;
  // The printed suffix is net weight per base unit followed by box count.
  const suffix = /\s*(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\s*[*×x]\s*(\d+)\s*([^\s\d]+)$/iu.exec(label);
  if (suffix && Number(suffix[3]) === row.boxPackSize && normalize(suffix[4]!) === normalize(row.unit)) {
    specification = suffix[1] + suffix[2]!.toLowerCase();
    label = label.slice(0, suffix.index).trim();
  }
  const family = /^봄단비\s*\/?\s*/u.exec(label);
  if (family && (!row.brand || row.brand === "봄단비" || row.brand === "사옹원")) {
    const product = label.slice(family[0].length).trim();
    if (product) return { ...row, manufacturer: "사옹원", specification, brand: "봄단비", name: "봄단비 " + product };
  }
  return { ...row, manufacturer: "사옹원", specification, name: label };
}
export function prepareSampleRows(doc: Extraction, input: z.infer<typeof samplePreviewInput>, catalog: Sku[]) {
  if (!doc.complete || !unique(doc.rows.map(r => r.rowNumber)) || doc.rows.some(r => (r.priceState === "numeric") !== (r.unitPrice !== null))) {
    throw new Error("incomplete invoice");
  }
  const selected = input.selection;
  if (Array.isArray(selected) && selected.some(n => !doc.rows.some(r => r.rowNumber === n))) throw new Error("missing source row");
  return doc.rows.filter(r => selected === "blank_price" ? r.priceState !== "numeric" : selected.includes(r.rowNumber)).map(printed => {
    const row = productFields(printed, doc.supplier);
    const qty = baseQuantity(row);
    const source = nameParts(row.name, row.specification);
    const candidates = catalog.filter(p => {
      if (p.status === "deleted") return false;
      const other = nameParts(p.name, row.specification);
      // OCR can insert spaces inside a name or leave packaging after it. Keep
      // a contained catalog name as a review candidate even in that case.
      return similarName(source.core, other.core) || similarName(source.whole, other.whole);
    });
    // A shared last word is only a review hint. Remove a prefix for automatic
    // matching only when the printed document independently identifies it as the brand.
    const words = row.name.trim().split(/\s+/u);
    const withoutBrand = row.brand && normalize(words[0] ?? "") === normalize(row.brand)
      ? nameParts(words.slice(1).join(" "), row.specification).whole : "";
    const exact = candidates.filter(p => {
      const other = nameParts(p.name,row.specification);
      const size = normalize(row.specification).replace(/\/[^/]+$/u,"");
      const productSize = normalize(p.specification).replace(/\/[^/]+$/u,"");
      return p.status === "active" && normalize(p.unitLabel) === normalize(row.unit) &&
        !!row.manufacturer && normalize(p.manufacturer) === normalize(row.manufacturer) &&
        !!size && (productSize ? productSize === size : normalize(p.name).endsWith(size)) &&
        (source.whole === other.whole || withoutBrand === other.whole);
    });
    const origin = row.origin || input.missingOrigin || "";
    const blocked = selected === "blank_price" && row.priceState === "unreadable" ? "단가 판독 불가"
      : !row.name || !row.unit || qty === null ? "품목 또는 수량·단위 확인 필요" : "";
    const kind = blocked ? "blocked" : candidates.length === 1 && exact.length === 1 ? "existing"
      : candidates.length ? "review" : !row.manufacturer || !row.specification || !origin ? "blocked" : "new";
    return { ...row, origin, baseQuantity: qty, kind, message: blocked || (kind === "blocked" ? "신규 등록 정보 확인 필요" : ""),
      candidates, matchedId: kind === "existing" ? exact[0]!.productId : null };
  });
}
function baseQuantity(row: Line) {
  if (!row.quantity || !row.unit) return null;
  if (normalize(row.quantityUnit) === normalize(row.unit)) return row.quantity;
  if (!["박스","box","상자"].includes(normalize(row.quantityUnit)) || !row.boxPackSize) return null;
  const total = inventoryQuantitySchema.safeParse(row.quantity * row.boxPackSize);
  return total.success ? total.data : null;
}
export type SampleRow = ReturnType<typeof prepareSampleRows>[number];
