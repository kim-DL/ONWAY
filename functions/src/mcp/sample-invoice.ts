import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import type { z } from "zod";
import { getAdminFirestore } from "../shared/firebase-admin.js";
import { INVENTORY_PRODUCT_PATH, inventoryMovementInputSchema } from "../inventory/inventory-contract.js";
import { INVENTORY_MANUFACTURER_NAME_PATH, normalizeInventoryManufacturerName, inventoryProductDraftWithManufacturerSchema, inventoryProductWithManufacturerSchema } from "../inventory/inventory-manufacturer-contract.js";
import { InventoryService, type InventoryMutationControl } from "../inventory/inventory-service.js";
import { assertInventoryAccess } from "../inventory/inventory-authorization.js";
import type { McpPrincipal } from "./authorization.js";
import type { InventoryWriteAuthorization } from "./inventory-write.js";
import type { DeliveryFile } from "./delivery-files.js";
import { mcpError } from "./errors.js";
import { prepareSampleRows, normalize, skuSchema, type Extraction, type SampleRow, type SampleDecision,
  samplePreviewInput, sampleCommitInput } from "./sample-invoice-model.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const actorKey = (actor: McpPrincipal) => digest(JSON.stringify([actor.uid, actor.employeeId, actor.sessionVersion,
  actor.permissionsVersion, actor.isAdmin, [...actor.roleScopes].sort()]));
const invalid = () => new HttpsError("invalid-argument", "카드의 명세서와 선택한 행을 확인해주세요.");
const stale = () => new HttpsError("aborted", "재고나 상품 후보가 변경됐습니다. 다시 미리보기 해주세요.");
const requireConsent = () => new HttpsError("permission-denied", "재고 변경 동의가 필요합니다.", { reason: "mcp-write-consent" });
type Preview = z.infer<typeof samplePreviewInput>;
type Commit = z.infer<typeof sampleCommitInput>;
type Plan = { actor: string; binding: string; approvalHash: string; validUntil: number; contentHash: string;
  sourceRows: Record<string,string>; layoutKey: string; rows: SampleRow[]; managementDate: string | null; locked?: string; documentKey?: string };
type Receipt = { productId: string; quantity: number; sourceRow: number; originLotId: string };
class AlreadyReceived extends Error {}
const draftSchema = inventoryProductDraftWithManufacturerSchema.safeExtend({ boxPackSize: inventoryProductWithManufacturerSchema.shape.boxPackSize });
export class SampleInvoices {
  constructor(private readonly read: (file: DeliveryFile) => Promise<{ contentHash: string; document: Extraction }>,
    private readonly db: Firestore = getAdminFirestore()) {}
  private async catalog(tx?: Transaction) {
    const query = this.db.collection(INVENTORY_PRODUCT_PATH).select(...Object.keys(skuSchema.shape)).limit(1001);
    const docs = tx ? await tx.get(query) : await query.get();
    if (docs.size > 1000) throw new HttpsError("resource-exhausted", "상품 후보 전체를 확인할 수 없습니다.");
    return docs.docs.map(doc => {
      const sku = skuSchema.parse(doc.data());
      if (sku.productId !== doc.id) throw new HttpsError("failed-precondition", "상품 식별 정보를 확인해주세요.");
      return sku;
    });
  }
  async preview(input: Preview, actor: McpPrincipal, auth: InventoryWriteAuthorization) {
    assertInventoryAccess(actor, "write");
    if (input.requireWriteAccess && !auth.canWrite) throw requireConsent();
    const { contentHash, document } = await this.read(input.files[0]!);
    const catalog = await this.catalog();
    let rows: SampleRow[];
    try { rows = prepareSampleRows(document, input, catalog); } catch { throw invalid(); }
    const sourceRows = Object.fromEntries(document.rows.map(row => [String(row.rowNumber), digest(JSON.stringify([
      normalize(row.name), row.quantity, normalize(row.quantityUnit), normalize(row.unit), row.priceState, row.unitPrice,
    ]))]));
    const layoutKey = digest(JSON.stringify(sourceRows));
    const [linked, similar] = await Promise.all([
      this.db.doc(`mcpPrivate/sample-file-${contentHash}`).get(),
      this.db.collection(`mcpPrivate/sample-layout-${layoutKey}/references`).limit(6).get(),
    ]);
    const previousReferences = similar.docs.map(doc => ({ supplier: String(doc.get("supplier")), reference: String(doc.get("reference")) }));
    const supplier: string = linked.get("supplier") ?? document.supplier;
    const reference: string = linked.get("reference") ?? document.reference;
    const documentKey = digest(JSON.stringify([normalize(supplier), normalize(reference)]));
    const past = supplier && reference && rows.length ? await this.db.getAll(...rows.map(row => this.rowReceipt(documentKey, row.rowNumber))) : [];
    const savedRows = rows.filter((_, index) => past[index]?.exists).map(row => row.rowNumber);
    const planId = randomUUID(), approvalToken = randomBytes(32).toString("base64url");
    const validUntil = Date.now() + 15 * 60_000;
    const plan: Plan = { rows, sourceRows, layoutKey, managementDate: input.managementDate, actor: actorKey(actor), binding: auth.binding,
      approvalHash: digest(approvalToken), validUntil, contentHash };
    if (Buffer.byteLength(JSON.stringify(plan)) > 650_000) throw new HttpsError("resource-exhausted", "명세서 후보가 너무 많습니다.");
    await this.db.doc(`mcpPrivate/sample-plan-${planId}`).create({ ...plan, expiresAtTTL: Timestamp.fromMillis(validUntil + 86400_000) });
    return { summary: { status: "ok", state: "awaiting_approval", supplier, reference, savedRows, previousReferences, identityBound: linked.exists, managementDate: input.managementDate, rows, validUntil,
      selection: input.selection, sourceCount: document.rows.length, canWrite: auth.canWrite }, approval: { planId, approvalToken } };
  }
  private rowReceipt(documentKey: string, sourceRow: number) {
    return this.db.doc(`mcpPrivate/sample-row-${documentKey}-${sourceRow}`);
  }
  private authorize(plan: Plan | undefined, input: Commit, actor: McpPrincipal, auth: InventoryWriteAuthorization): asserts plan is Plan {
    if (!plan || plan.actor !== actorKey(actor) || plan.binding !== auth.binding ||
        !timingSafeEqual(Buffer.from(plan.approvalHash), Buffer.from(digest(input.approvalToken)))) {
      throw new HttpsError("permission-denied", "승인 카드를 확인해주세요.");
    }
    if (plan.validUntil <= Date.now()) throw new HttpsError("failed-precondition", "승인 시간이 지났습니다.", { reason: "mcp-preview-expired" });
  }
  async commit(input: Commit, actor: McpPrincipal, auth: InventoryWriteAuthorization) {
    assertInventoryAccess(actor, "write");
    if (!auth.canWrite) throw requireConsent();
    const planRef = this.db.doc(`mcpPrivate/sample-plan-${input.planId}`);
    const documentKey = digest(JSON.stringify([normalize(input.supplier), normalize(input.reference)]));
    const choices = [...input.decisions].sort((a,b) => a.rowNumber - b.rowNumber);
    const lock = digest(JSON.stringify([documentKey, choices]));
    const plan = await this.db.runTransaction(async tx => {
      await auth.check(tx);
      const plan = (await tx.get(planRef)).data() as Plan | undefined;
      this.authorize(plan, input, actor, auth);
      if (plan.locked && plan.locked !== lock) throw stale();
      for (const choice of choices) {
        const row = plan.rows.find(r => r.rowNumber === choice.rowNumber);
        if (!row || row.kind === "blocked" || !row.baseQuantity) throw invalid();
        if (row.kind === "new" ? choice.productId !== null : !row.candidates.some(c => c.status === "active" &&
          normalize(c.unitLabel) === normalize(row.unit) && c.productId === choice.productId)) throw invalid();
      }
      if (input.runRows.some(n => !choices.some(c => c.rowNumber === n))) throw invalid();
      const alias = this.db.doc(`mcpPrivate/sample-file-${plan.contentHash}`);
      const known = await tx.get(alias);
      if (known.exists && known.get("documentKey") !== documentKey) throw invalid();
      if (!known.exists) tx.create(alias, { documentKey, supplier: input.supplier, reference: input.reference });
      if (!plan.locked) {
        tx.set(this.db.doc(`mcpPrivate/sample-layout-${plan.layoutKey}/references/${documentKey}`),
          { supplier: input.supplier, reference: input.reference });
        tx.update(planRef, { locked: lock, documentKey });
      }
      return plan;
    });
    const results = [];
    for (const number of input.runRows) {
      const row = plan.rows.find(r => r.rowNumber === number)!;
      const choice = choices.find(c => c.rowNumber === number)!;
      try {
        await this.receive(input, plan, documentKey, row, choice, actor, auth);
        results.push({ rowNumber: number, state: "saved", message: "저장 완료" });
      } catch (e) {
        if (e instanceof AlreadyReceived) results.push({ rowNumber: number, state: "already_saved", message: "이미 입고한 원본 행" });
        else {
          const detail = mcpError(e);
          results.push({ rowNumber: number, state: "failed", code: detail.code,
            message: e instanceof HttpsError && (e.details as { reason?: string } | null)?.reason === "sample-source-mismatch"
              ? "이전에 입고한 행과 사진의 행 번호·내용이 다릅니다. 원본 명세서와 식별번호를 확인해주세요."
              : e instanceof HttpsError && e.code === "aborted" ? "상품 또는 재고가 바뀌었습니다. 새 미리보기에서 확인해주세요." : detail.message });
        }
      }
    }
    return { status: "ok", results };
  }
  private async receive(input: Commit, plan: Plan, documentKey: string, row: SampleRow, choice: SampleDecision,
    actor: McpPrincipal, auth: InventoryWriteAuthorization) {
    const receiptRef = this.rowReceipt(documentKey, row.rowNumber);
    const ledger = this.db.doc(`mcpPrivate/sample-document-${documentKey}`);
    const requestId = randomUUID(), productId = choice.productId ?? requestId;
    const candidate = row.candidates.find(c => c.productId === choice.productId);
    const progress = this.db.doc(`mcpPrivate/sample-plan-${input.planId}`);
    const version: number = candidate ? (await progress.get()).get(`stockVersions.${productId}`) ?? candidate.stockRevision : 0;
    const receipt: Receipt = { productId, quantity: row.baseQuantity!, sourceRow: row.rowNumber, originLotId: requestId };
    const lot = { label: "샘플", expiryState: choice.confirmedExpiry ? "dated" as const : "unknown" as const, expiryDate: choice.confirmedExpiry };
    const control: InventoryMutationControl = {
      before: async tx => {
        await auth.check(tx);
        this.authorize(plan, input, actor, auth);
        const [past, source] = await tx.getAll(receiptRef, ledger);
        const anchors = (source!.get("anchors") ?? {}) as Record<string,string>;
        if (Object.entries(anchors).some(([n, signature]) => plan.sourceRows[n] !== signature)) {
          throw new HttpsError("failed-precondition", "원본 행 불일치", { reason: "sample-source-mismatch" });
        }
        if (past!.exists) throw new AlreadyReceived();
        if (candidate) {
          const current = await tx.get(this.db.doc(`${INVENTORY_PRODUCT_PATH}/${productId}`));
          if (current.get("revision") !== candidate.revision || current.get("stockRevision") !== version) throw stale();
        } else {
          // Recheck absence inside the transaction, including registrations since preview.
          const [checked] = prepareSampleRows({ complete: true, supplier: "", reference: "", rows: [row] },
            { files: [], requireWriteAccess: false, selection: [row.rowNumber], managementDate: plan.managementDate }, await this.catalog(tx));
          if (checked?.kind !== "new") throw stale();
        }
      },
      after: tx => {
        tx.set(ledger, { anchors: { [String(row.rowNumber)]: plan.sourceRows[String(row.rowNumber)]! } }, { merge: true });
        tx.create(receiptRef, { ...receipt, actorUid: actor.uid, createdAt: Timestamp.now() });
        if (plan.managementDate) tx.create(this.db.doc(`${INVENTORY_PRODUCT_PATH}/${productId}/sampleLotManagement/${requestId}`),
          { managementDate: plan.managementDate, originLotId: requestId, sourceRow: row.rowNumber, documentKey });
        tx.update(progress, { [`stockVersions.${productId}`]: version + 1 });
      },
    };
    const inventory = new InventoryService(this.db, () => new Date(), control);
    if (candidate) {
      await inventory.move(inventoryMovementInputSchema.parse({ requestId, productId, expectedStockRevision: version, kind: "receive",
        locationId: "sample", quantity: receipt.quantity, lotId: null, newLot: lot, reason: `명세서 샘플 입고 · ${row.rowNumber}행` }), actor);
    } else {
      const maker = await this.db.doc(`${INVENTORY_MANUFACTURER_NAME_PATH}/${digest(normalizeInventoryManufacturerName(row.manufacturer))}`).get();
      const draft = draftSchema.parse({ name: row.name, manufacturer: row.manufacturer,
        ...(maker.get("active") === true ? { manufacturerId: maker.get("manufacturerId") } : {}), specification: row.specification,
        origin: row.origin, unitLabel: row.unit, unitsPerBox: 1, boxPackSize: row.boxPackSize, defaultLocationId: "sample", note: "", urgent: false });
      await inventory.save({ requestId, productId: null, expectedRevision: null, draft, initialStock: { quantity: receipt.quantity, lot } }, actor);
    }
  }
}
