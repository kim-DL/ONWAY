import { createHash, randomUUID } from "node:crypto";
import { FieldPath, FieldValue, Timestamp, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { getAdminFirestore } from "../shared/firebase-admin.js";
import { verifyInventoryTransactionActor, type InventoryAccess, type InventoryActor } from "./inventory-authorization.js";
import { inventoryCycle, inventoryToday, nextInventorySettings } from "./inventory-calendar.js";
import {
  INVENTORY_COMPANY_ID, INVENTORY_CYCLE_PATH, INVENTORY_LOCATIONS, INVENTORY_MAX_LOTS,
  INVENTORY_PRODUCT_PATH, INVENTORY_SETTINGS_PATH, inventoryEventSchema, inventoryInitialStockSchema, inventoryLocationMap, inventoryLotSchema,
  inventoryActorDisplayNameSchema, inventoryAuditReasonSchema, inventoryDateSchema, inventoryIdSchema, inventoryLotChangeSchema, inventoryStatusChangeSchema, inventoryPackageQuantityMatches,
  type DeleteInventoryProductInput, type InventoryCountInput, type InventoryEvent, type InventoryLocation,
  type InventoryLot, type InventoryLotChange, type InventoryMovementInput, type InventoryMutationResult, type InventoryProduct, type InventoryStatusChange,
  type InventoryProductSaveResult, type InventorySettings, type SetInventoryProductStatusInput,
  type UpdateInventoryLotInput, type UpdateInventorySettingsInput, inventoryProductSchema,
  inventoryMovementInputSchema, inventoryCountInputSchema, updateInventoryLotInputSchema,
} from "./inventory-contract.js";
import {
  INVENTORY_MANUFACTURER_PATH, inventoryManufacturerSchema, inventoryMutationResultWithManufacturerSchema,
  inventoryProductWithManufacturerSchema,
  type SaveInventoryProductWithManufacturerInput,
} from "./inventory-manufacturer-contract.js";
import { eligibleLocationEmployee, locationAssignments, locationAssignmentsPath } from "./inventory-location-assignments.js";
import type { SaveLocationAssignments } from "./inventory-location-contract.js";
import { resolveInventoryPhotoChange } from "./inventory-photo-store.js";
import { prepareBarcodeLinks, barcodePath } from "./inventory-barcode-store.js";
import type { BarcodeMatch, bindBarcodeInput } from "./inventory-scan-contract.js";
import type { z } from "zod";
import { inventoryProductRecord, inventoryProductWire, summarizeInventoryLotGroups,
  type InventoryProductRecord } from "./inventory-stock-summary.js";

import { datesFromDocument, inventoryLotFromDocument, inventoryProductFromDocument, persisted, settingsFromDocument } from "./inventory-document-codec.js";
import { projectInventoryInspection } from "./inventory-inspection-projection.js";
import { activeSortedLots, ensureQuantity, summarizeInventoryLots } from "./inventory-lot-calculations.js";
import { NOTICE_FEED_PATH, NOTICE_POLICY_PATH, NOTICE_ROSTER_PATH, type NoticeCommand } from "./inventory-notification-contract.js";
import { fieldStage, fieldCompute, fieldTransactionAttempt, fieldTransaction } from "../shared/field-latency.js";
import { boundedScan, type ScanOptions } from "../shared/bounded-scan.js";
import { observeRead } from "../shared/read-observation.js";
import { inventorySearchMatcher, inventorySearchText } from "./inventory-search.js";
import { inventoryAlerts, inventoryAlertWindow, inventoryTotalQuantity } from "./inventory-alerts.js";
import { inventoryOverviewAccumulator } from "./inventory-overview.js";
import { inventoryQuantityMatchSchema, type InventoryQuantityMatch } from "./inventory-quantity-match.js";

export { inventoryLotFromDocument, inventoryProductFromDocument } from "./inventory-document-codec.js";
export { summarizeInventoryLots } from "./inventory-lot-calculations.js";

const REQUEST_PATH = "companies/onnuri/inventoryRequests";
type NoticeRecipient = { employeeId: string; channel: string };
function withoutMutationDetail<T>(result: T) {
  return result && typeof result === "object" && "detail" in result
    ? Object.fromEntries(Object.entries(result).filter(([key]) => key !== "detail")) : result;
}
function conflict(product: InventoryProduct): never {
  throw new HttpsError("aborted", "다른 직원이 먼저 변경했습니다. 최신 재고를 확인하고 다시 저장해주세요.",
    { reason: "inventory-revision", revision: product.revision, stockRevision: product.stockRevision });
}
function checkStockRevision(product: InventoryProduct, revision: number) {
  if (product.stockRevision !== revision) conflict(product);
  if (product.status !== "active") throw new HttpsError("failed-precondition", "사용 중인 상품의 재고만 변경할 수 있습니다.", { reason: "inventory-inactive" });
}
export type InventoryStockCommand =
  | { operation: "movement"; input: InventoryMovementInput }
  | { operation: "count"; input: InventoryCountInput }
  | { operation: "lot"; input: UpdateInventoryLotInput };
export interface InventoryMutationControl {
  /** Server-only policy. A preview executes the SAME validation/calculation with discarded writes. */
  preview?: boolean;
  before: (transaction: Transaction, replayed: boolean) => Promise<void>;
  /** Related writes staged after all canonical reads, in the same transaction. */
  after?: (transaction: Transaction) => void;
}
function discardedWrites(transaction: Transaction): Transaction {
  let staged = false;
  const proxy = new Proxy(transaction, { get(target, key) {
    if (["set", "create", "update", "delete"].includes(String(key))) return () => { staged = true; return proxy; };
    const member = Reflect.get(target, key);
    if (typeof member !== "function") return member;
    return (...args: unknown[]) => {
      if (staged && ["get", "getAll"].includes(String(key))) throw new Error("Preview read after write");
      return Reflect.apply(member, target, args);
    };
  } });
  return proxy;
}
export class InventoryService {
  constructor(private readonly db: Firestore = getAdminFirestore(), private readonly now: () => Date = () => new Date(),
    private readonly control?: InventoryMutationControl) {}
  /** Transport-independent stock command entrypoint; no second business implementation. */
  async stockCommand(command: InventoryStockCommand, actor: InventoryActor, control: InventoryMutationControl) {
    const service = new InventoryService(this.db, this.now, control);
    switch (command.operation) {
      case "movement": return service.move(inventoryMovementInputSchema.parse(command.input), actor);
      case "count": return service.count(inventoryCountInputSchema.parse(command.input), actor);
      case "lot": return service.updateLot(updateInventoryLotInputSchema.parse(command.input), actor);
    }
  }
  private productRef(productId: string) { return this.db.doc(`${INVENTORY_PRODUCT_PATH}/${productId}`); }
  private lotRef(productId: string, lotId: string) { return this.db.doc(`${INVENTORY_PRODUCT_PATH}/${productId}/lots/${lotId}`); }
  private lotsQuery(productId: string) {
    // Retain exhausted lots for history/reversal, but bound the active working set.
    return this.db.collection(`${INVENTORY_PRODUCT_PATH}/${productId}/lots`).where("quantity", ">", 0).limit(INVENTORY_MAX_LOTS + 1);
  }
  private parseLots(docs: Array<{ data(): DocumentData }>) {
    if (docs.length > INVENTORY_MAX_LOTS) throw new HttpsError("resource-exhausted", "이 상품의 재고 묶음이 너무 많습니다. 관리자에게 확인해주세요.");
    return docs.map((doc) => inventoryLotFromDocument(doc.data()));
  }
  private async product(transaction: Transaction, productId: string) {
    const snapshot = await observeRead("firestore", () => transaction.get(this.productRef(productId)));
    if (!snapshot.exists) throw new HttpsError("not-found", "상품을 찾을 수 없습니다.");
    return inventoryProductRecord(datesFromDocument(snapshot.data()!));
  }
  private async replayedProduct(transaction: Transaction, productId: string, allowDeleted = false) {
    const product = await this.product(transaction, productId);
    if (!allowDeleted && product.status === "deleted") throw new HttpsError("not-found", "삭제된 상품입니다.");
    return inventoryProductWire(product);
  }
  private async mutation<T>(operation: string,
    input: { requestId: string; includeDetail?: boolean | undefined; refreshOnReplay?: boolean | undefined; includeSummary?: boolean | undefined; includeManufacturerReference?: boolean | undefined },
    actor: InventoryActor, access: InventoryAccess, action: (transaction: Transaction, now: Date, employee: DocumentData | undefined) => Promise<T>,
    replay?: (transaction: Transaction) => Promise<T>): Promise<T> {
    // Response expansion is not part of a stock command's identity. A delayed
    // request made by an older client remains the same command after an update.
    const command = Object.fromEntries(Object.entries(input).filter(([key]) => !["includeDetail", "refreshOnReplay", "includeSummary", "includeManufacturerReference", "includePackaging"].includes(key)));
    const fingerprint = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    const receiptRef = this.db.doc(`${REQUEST_PATH}/${input.requestId}`);
    return fieldStage("transaction", () => this.db.runTransaction(async (realTransaction) => {
      const transaction = fieldTransaction(this.control?.preview ? discardedWrites(realTransaction) : realTransaction);
      fieldTransactionAttempt();
      // Revalidate even an exact retry after the employee was disabled/revoked.
      const employee = await fieldStage("transactionAuthorization", () => verifyInventoryTransactionActor(this.db, transaction, actor, access));
      const receipt = await fieldStage("receipt", () => transaction.get(receiptRef));
      await this.control?.before(transaction, receipt.exists);
      if (receipt.exists) {
        const stored = receipt.data()!;
        if (stored.operation !== operation || stored.actorUid !== actor.uid || stored.fingerprint !== fingerprint) {
          throw new HttpsError("already-exists", "요청 식별자가 이미 다른 내용에 사용되었습니다.", { reason: "inventory-request-collision" });
        }
        // The command is already committed: never run its writes a second time.
        // Opt-in metadata/status clients receive today's canonical product so a
        // delayed retry cannot overwrite newer list quantities or revive a row.
        // Authorization and this read share the same transaction; the original
        // permanent receipt is intentionally left untouched.
        if (input.refreshOnReplay && replay) return replay(transaction);
        const result = stored.result as T;
        return result && typeof result === "object" && "replayed" in result
          ? { ...withoutMutationDetail(result), replayed: true } as T : result;
      }
      const now = this.now();
      const result = await action(transaction, now, employee);
      this.control?.after?.(transaction);
      // Permanent inventory receipt: never add TTL. Expiring retry protection
      // would allow an old, delayed stock command to be applied a second time.
      // Do not permanently duplicate up to 200 lots in every receipt, or replay
      // an old working set over stock changed since the original commit.
      const receiptResult = withoutMutationDetail(result);
      transaction.create(receiptRef, { operation, actorUid: actor.uid, fingerprint, result: receiptResult, createdAt: Timestamp.fromDate(now) });
      return result;
    }));
  }
  private audit(transaction: Transaction, input: { requestId: string }, actor: InventoryActor, now: Date,
    eventType: string, targetId: string, changedFields: string[], reason = "",
    inventoryChange?: { inventoryStatusChange?: InventoryStatusChange; inventoryLotChange?: InventoryLotChange }) {
    const logId = `inventory-${input.requestId}`;
    transaction.create(this.db.doc(`auditLogs/${logId}`), { logId, eventType, actorUid: actor.uid,
      actorEmployeeId: actor.employeeId, targetType: "inventory", targetId, schoolId: null, cycleId: null,
      changedFields, changeReason: inventoryAuditReasonSchema.parse(reason) || null, requestId: input.requestId, appVersion: null,
      createdAt: Timestamp.fromDate(now), ...inventoryChange });
  }
  async context(at = this.now()) {
    const settings = settingsFromDocument((await observeRead("firestore", () => this.db.doc(INVENTORY_SETTINGS_PATH).get())).data());
    const today = inventoryToday(at);
    return { settings, cycle: inventoryCycle(settings, today), today };
  }
  async list(afterId: string | null) {
    return this.catalogPage(afterId, false);
  }
  async listActive(afterId: string | null) {
    return this.catalogPage(afterId, true);
  }
  private async catalogPage(afterId: string | null, activeOnly: boolean) {
    const collection = this.db.collection(INVENTORY_PRODUCT_PATH);
    // Equality + ascending document ID uses the existing status single-field index.
    let query = (activeOnly ? collection.where("status", "==", "active") : collection).orderBy(FieldPath.documentId()).limit(101);
    if (afterId) query = query.startAfter(afterId);
    // MCP catalog summaries never need the per-lot inspection map (up to 200 entries).
    // Keep the PWA listing's original projection and response contract unchanged.
    if (activeOnly) query = query.select(...Object.keys(inventoryProductSchema.shape), "manufacturerId");
    const snapshot = await observeRead("firestore", () => query.get(), (value) => value.docs.length);
    const docs = snapshot.docs.slice(0, 100);
    return { products: docs.map((doc) => inventoryProductFromDocument(doc.data())).filter((product) => product.status !== "deleted"),
      nextCursor: snapshot.docs.length > 100 ? docs.at(-1)!.id : null };
  }
  async productSummary(productId: string, actor: InventoryActor) {
    return this.db.runTransaction(async (transaction) => {
      await verifyInventoryTransactionActor(this.db, transaction, actor, "read");
      const snapshot = await transaction.get(this.productRef(productId));
      if (!snapshot.exists || snapshot.get("status") === "deleted") return null;
      const product = inventoryProductFromDocument(snapshot.data()!);
      if (product.lotSummary) return product;
      // Pre-summary documents still need their own lots to produce the same card.
      const lots = await transaction.get(this.lotsQuery(productId));
      return { ...product, lotSummary: summarizeInventoryLotGroups(this.parseLots(lots.docs)) };
    });
  }
  async detail(productId: string, actor: InventoryActor, includeManagementDates = false) {
    return this.db.runTransaction(async (transaction) => {
      await verifyInventoryTransactionActor(this.db, transaction, actor, "read");
      const [product, lotsSnapshot] = await Promise.all([
        this.product(transaction, productId), observeRead("firestore", () => transaction.get(this.lotsQuery(productId)), (value) => value.docs.length),
      ]);
      if (product.status === "deleted") throw new HttpsError("not-found", "삭제된 상품입니다.");
      const lots = activeSortedLots(this.parseLots(lotsSnapshot.docs));
      const origins = [...new Set(lots.map(lot => lot.originLotId))];
      const managementDates = new Map<string,string | null>();
      if (includeManagementDates && origins.length) {
        const docs = await observeRead("firestore", () => transaction.getAll(...origins.map(id =>
          this.productRef(productId).collection("sampleLotManagement").doc(id))), records => records.length);
        for (const doc of docs) managementDates.set(doc.id, doc.exists ? inventoryDateSchema.parse(doc.get("managementDate")) : null);
      }
      return { product: { ...inventoryProductWire(product), lotSummary: summarizeInventoryLotGroups(lots) }, lots,
        ...(includeManagementDates ? { managementDates } : {}) };
    });
  }

  private scan(matches: (product: InventoryProduct) => boolean, options: ScanOptions) {
    return boundedScan(async (cursor) => {
      const page = await this.listActive(cursor);
      return { items: page.products, nextCursor: page.nextCursor };
    }, (product) => product.productId, (product) => product.status === "active" && matches(product), options);
  }
  search(query: string, options: ScanOptions = {}) {
    const matches = inventorySearchMatcher(query);
    return this.scan((product) => matches(inventorySearchText(product)), options);
  }
  async searchMany(queries: string[], options: ScanOptions = {}) {
    const matchers = queries.map(inventorySearchMatcher);
    const page = await this.scan((product) => {
      const text = inventorySearchText(product);
      return matchers.some((matches) => matches(text));
    }, options);
    const matches = queries.map((query, index) => ({ query, productIds: page.items
      .filter((product) => matchers[index]!(inventorySearchText(product))).map((product) => product.productId) }));
    return { ...page, matches };
  }
  async overview(threshold: number, days: number, exampleLimit: number, options: ScanOptions = {}) {
    const now = options.now ?? Date.now, deadline = now() + Math.min(5_000, Math.max(1, options.maxDurationMs ?? 5_000));
    const at = this.now(), { cycle } = await this.context(at), window = inventoryAlertWindow(days, at);
    const summary = inventoryOverviewAccumulator(threshold, window, cycle, exampleLimit);
    let cursor = options.afterId ?? null, pagesScanned = 0, recordsScanned = 0;
    let stoppedBecause: "complete" | "page_budget" | "time_budget" = "complete";
    do {
      const page = await this.listActive(cursor);
      pagesScanned++; recordsScanned += page.products.length;
      page.products.forEach(summary.include);
      if (page.nextCursor !== null && page.nextCursor === cursor) throw new Error("Non-advancing inventory cursor");
      cursor = page.nextCursor;
      if (cursor === null) break;
      if (pagesScanned >= Math.min(5, Math.max(1, options.maxPages ?? 5))) { stoppedBecause = "page_budget"; break; }
      if (now() >= deadline) { stoppedBecause = "time_budget"; break; }
    } while (cursor !== null);
    return { counts: summary.counts, examples: summary.examples, cycle, ...window, nextCursor: cursor,
      page: { returnedCount: summary.counts.activeProducts, hasMore: cursor !== null, complete: cursor === null,
        startedFromBeginning: options.afterId == null, pagesScanned, recordsScanned, stoppedBecause } };
  }
  lowStock(threshold: number, options: ScanOptions = {}) {
    return this.scan((product) => inventoryTotalQuantity(product) <= threshold, options);
  }
  async alerts(threshold: number, days: number, options: ScanOptions = {}) {
    const window = inventoryAlertWindow(days, this.now());
    const page = await this.scan((product) => {
      const alerts = inventoryAlerts(product, threshold, window);
      return alerts.lowStock || alerts.expiringLocations.length > 0;
    }, options);
    return { ...page, window, items: page.items.map((product) => ({ product, ...inventoryAlerts(product, threshold, window) })) };
  }
  async readProducts(productIds: string[], actor: InventoryActor) {
    if (productIds.length < 1 || productIds.length > 20 || new Set(productIds).size !== productIds.length) {
      throw new HttpsError("invalid-argument", "상품은 중복 없이 1~20개를 지정해주세요.");
    }
    return this.db.runTransaction(async (transaction) => {
      await verifyInventoryTransactionActor(this.db, transaction, actor, "read");
      const snapshots = await observeRead("firestore", () => transaction.getAll(...productIds.map((id) => this.productRef(id))), (value) => value.length);
      const products = snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => inventoryProductFromDocument(snapshot.data()!))
        .filter((product) => product.status !== "deleted");
      const found = new Set(products.map((product) => product.productId));
      return { products, missingProductIds: productIds.filter((id) => !found.has(id)) };
    });
  }
  async lookupBarcode(code: string, actor: InventoryActor): Promise<BarcodeMatch> {
    return this.db.runTransaction(async (tx) => {
      await verifyInventoryTransactionActor(this.db, tx, actor, "write");
      const link = (await tx.get(this.db.doc(barcodePath(code)))).data();
      if (!link) return { status: "missing" };
      const product = await this.product(tx, link.productId);
      if (product.status !== "active") return { status: "inactive" };
      return { status: "matched", productId: product.productId, name: product.name, level: link.level };
    });
  }
  async bindBarcode(input: z.infer<typeof bindBarcodeInput>, actor: InventoryActor) {
    return this.mutation("bindInventoryProductBarcode", input, actor, "write", async (tx, now) => {
      const product = await this.product(tx, input.productId);
      if (product.revision !== input.expectedRevision) conflict(product);
      if (product.status !== "active") throw new HttpsError("failed-precondition", "사용 중인 품목에만 연결할 수 있습니다.");
      const commit = await prepareBarcodeLinks(this.db, tx, input.scanBarcodes, product.productId, actor, now);
      commit();
      this.audit(tx, input, actor, now, "INVENTORY_PRODUCT_UPDATED", product.productId, ["barcode"]);
      return { productId: product.productId };
    });
  }
  async save(input: SaveInventoryProductWithManufacturerInput, actor: InventoryActor): Promise<InventoryProductSaveResult> {
    return this.mutation("saveInventoryProduct", input, actor, "write", async (transaction, now) => {
      const productId = input.productId ?? input.requestId;
      const snapshot = await transaction.get(this.productRef(productId));
      const current = snapshot.exists ? inventoryProductRecord(datesFromDocument(snapshot.data()!)) : null;
      if (input.initialStock !== undefined && (input.productId !== null || input.expectedRevision !== null || current !== null
        || !inventoryInitialStockSchema.safeParse(input.initialStock).success)) {
        throw new HttpsError("invalid-argument", "초기 수량은 새 상품에 1 이상으로 입력해주세요.", { reason: "inventory-initial-stock" });
      }
      if (input.productId && !current) throw new HttpsError("not-found", "상품을 찾을 수 없습니다.");
      if (current?.status === "deleted") throw new HttpsError("failed-precondition", "삭제된 상품은 수정할 수 없습니다.");
      if ((current?.revision ?? null) !== input.expectedRevision) {
        if (current) conflict(current);
        throw new HttpsError("aborted", "상품 버전을 확인해주세요.");
      }
      const unitChanged = current !== null && (current.unitLabel !== input.draft.unitLabel || current.unitsPerBox !== input.draft.unitsPerBox);
      if (current?.hasHistory && unitChanged) {
        throw new HttpsError("failed-precondition", "이력이 있는 상품은 재고 단위를 바꿀 수 없습니다. 규격이 달라졌다면 새 상품으로 등록해주세요.", { reason: "inventory-unit-locked" });
      }
      const packagingChanged = current !== null && input.draft.boxPackSize !== undefined
        && (current.boxPackSize ?? null) !== input.draft.boxPackSize;
      if (input.initialStock && !inventoryPackageQuantityMatches(input.initialStock.quantity, input.initialStock.packageQuantity)) {
        throw new HttpsError("invalid-argument", "박스 계산과 초기 수량이 일치하지 않습니다.");
      }
      const clearManufacturerReference = input.clearManufacturerReference === true;
      const manufacturerId = clearManufacturerReference ? undefined : input.draft.manufacturerId ?? current?.manufacturerId;
      let draft = { ...input.draft,
        ...(input.draft.boxPackSize === undefined && current?.boxPackSize !== undefined ? { boxPackSize: current.boxPackSize } : {}),
        ...(clearManufacturerReference ? { manufacturer: "" } : {}) };
      if (clearManufacturerReference) delete draft.manufacturerId;
      if (manufacturerId) {
        const manufacturerSnapshot = await transaction.get(this.db.doc(`${INVENTORY_MANUFACTURER_PATH}/${manufacturerId}`));
        if (!manufacturerSnapshot.exists) throw new HttpsError("failed-precondition", "선택한 제조사를 찾을 수 없습니다.", { reason: "inventory-manufacturer-missing" });
        const data = manufacturerSnapshot.data()!;
        const date = (value: unknown) => value instanceof Timestamp ? value.toDate().toISOString() : value;
        const manufacturer = inventoryManufacturerSchema.parse({ ...data, createdAt: date(data.createdAt), updatedAt: date(data.updatedAt) });
        const newlyLinked = current?.manufacturerId !== manufacturerId;
        if (newlyLinked && !manufacturer.active) {
          throw new HttpsError("failed-precondition", "비활성 제조사는 새 상품에 연결할 수 없습니다.", { reason: "inventory-manufacturer-inactive" });
        }
        draft = { ...draft, manufacturerId, manufacturer: newlyLinked ? manufacturer.name : current!.manufacturer };
      }
      if (input.scanBarcodes && current && current.status !== "active") throw new HttpsError("failed-precondition", "사용 중인 품목에만 연결할 수 있습니다.");
      const commitBarcodes = await prepareBarcodeLinks(this.db, transaction, input.scanBarcodes, productId, actor, now);
      const photo = await resolveInventoryPhotoChange(this.db, transaction, input, current, actor, Timestamp.fromDate(now));
      commitBarcodes();
      const updated = inventoryProductWithManufacturerSchema.parse({ ...draft,
        productId, companyId: INVENTORY_COMPANY_ID, status: current?.status ?? "active", revision: (current?.revision ?? 0) + 1,
        // A first-receipt form may already have converted boxes using the old
        // unit definition. Invalidate that stock snapshot when units change.
        stockRevision: (current?.stockRevision ?? 0) + (unitChanged || packagingChanged ? 1 : 0), hasHistory: current?.hasHistory ?? false,
        quantityByLocation: current?.quantityByLocation ?? inventoryLocationMap(0),
        nearestExpiryByLocation: current?.nearestExpiryByLocation ?? inventoryLocationMap(null),
        lastCountByLocation: current?.lastCountByLocation ?? inventoryLocationMap(null), photo: photo.photo ?? null,
        ...(current?.lotSummary ? { lotSummary: current.lotSummary } : !current ? { lotSummary: summarizeInventoryLotGroups([]) } : {}),
        createdAt: current?.createdAt ?? now.toISOString(), updatedAt: now.toISOString(),
        createdBy: current?.createdBy ?? actor.employeeId, updatedBy: actor.employeeId });
      const changedFields = [...Object.keys(draft), ...(clearManufacturerReference && current?.manufacturerId ? ["manufacturerId"] : []),
        ...(input.photoChange ? ["photo"] : []), ...(input.scanBarcodes ? ["barcode"] : [])];
      if (input.initialStock) {
        const locationId = input.draft.defaultLocationId;
        const lot = inventoryLotSchema.parse({ ...input.initialStock.lot,
          lotId: `${input.requestId}-${locationId}`, originLotId: input.requestId, productId, locationId,
          quantity: input.initialStock.quantity, revision: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() });
        // The first receipt, photo claim, product and permanent retry receipt
        // share this transaction. One audit represents the combined creation;
        // writeStock must not also create the same request's second audit ID.
        const result = this.writeStock(transaction, { requestId: input.requestId, productId, locationId, reason: "신규 상품 초기 입고", ...(input.initialStock.packageQuantity ? { packageQuantity: input.initialStock.packageQuantity } : {}), includeDetail: input.includeDetail },
          actor, now, updated, [lot], [lot], "receive",
          [{ lotId: lot.lotId, locationId, before: 0, after: lot.quantity, delta: lot.quantity }], null, undefined,
          { eventType: "INVENTORY_PRODUCT_CREATED", changedFields: [...changedFields, "quantity", "lots"] });
        photo.commit(productId);
        return { ...result.product, ...(result.detail ? { detail: result.detail } : {}) };
      }
      transaction.set(this.productRef(productId), persisted({ ...updated, ...(current?.inspectionByLot ? { inspectionByLot: current.inspectionByLot } : {}) }));
      photo.commit(productId);
      this.audit(transaction, input, actor, now, current ? "INVENTORY_PRODUCT_UPDATED" : "INVENTORY_PRODUCT_CREATED", productId,
        changedFields);
      return { ...updated, ...(!current && input.includeDetail ? { detail: { product: updated, lots: [] } } : {}) };
    }, (transaction) => this.replayedProduct(transaction, input.productId ?? input.requestId));
  }
  private writeStock(transaction: Transaction, input: { requestId: string; productId: string; locationId: InventoryLocation; reason: string; includeDetail?: boolean | undefined; packageQuantity?: InventoryEvent["packageQuantity"] },
    actor: InventoryActor, now: Date, product: InventoryProductRecord, lots: InventoryLot[], changedLots: InventoryLot[],
    kind: InventoryEvent["kind"], lines: InventoryEvent["lines"], cycleId: string | null = null,
    lotMetadataChange?: InventoryEvent["lotMetadataChange"],
    auditOverride?: { eventType: string; changedFields: string[] }): InventoryMutationResult {
    const { quantityChanged, stockRevision, lastCountByLocation, inspectionByLot } = projectInventoryInspection({
      product, lots, lines, kind, locationId: input.locationId, cycleId, now, employeeId: actor.employeeId,
    });
    const next = inventoryProductWithManufacturerSchema.parse({ ...inventoryProductWire(product), ...summarizeInventoryLots(lots), stockRevision,
      lotSummary: summarizeInventoryLotGroups(lots),
      hasHistory: true, updatedAt: now.toISOString(), updatedBy: actor.employeeId,
      lastCountByLocation });
    const event = inventoryEventSchema.parse({ eventId: input.requestId, productId: input.productId, kind,
      locationId: input.locationId, lines: lines.map((line) => {
        const lot = lots.find((item) => item.lotId === line.lotId);
        return lot ? { ...line, lotLabel: lot.label, expiryState: lot.expiryState, expiryDate: lot.expiryDate } : line;
      }), reason: input.reason, actorEmployeeId: actor.employeeId,
      createdAt: now.toISOString(), cycleId, unitLabel: product.unitLabel, unitsPerBox: product.unitsPerBox, stockRevision,
      ...(input.packageQuantity ? { packageQuantity: input.packageQuantity } : {}),
      ...(lotMetadataChange ? { lotMetadataChange } : {}) });
    for (const lot of changedLots) transaction.set(this.lotRef(input.productId, lot.lotId), persisted(lot));
    transaction.set(this.productRef(input.productId), persisted({ ...next, inspectionByLot }));
    // Per-product history avoids composite indexes and never rewrites an event.
    transaction.create(this.db.doc(`${INVENTORY_PRODUCT_PATH}/${input.productId}/events/${input.requestId}`), persisted(event));
    this.audit(transaction, input, actor, now, auditOverride?.eventType ?? `INVENTORY_${kind.toUpperCase()}`, input.productId,
      auditOverride?.changedFields ?? (kind.startsWith("count_") ? ["count", ...(quantityChanged ? ["quantity"] : [])] : [kind === "lot_update" ? "lot" : "quantity"]), input.reason,
      lotMetadataChange ? { inventoryLotChange: inventoryLotChangeSchema.parse({ productName: product.name, unitLabel: product.unitLabel, ...lotMetadataChange }) } : undefined);
    return inventoryMutationResultWithManufacturerSchema.parse({ product: next, event, replayed: false,
      ...(input.includeDetail ? { detail: { product: next, lots: activeSortedLots(lots) } } : {}) });
  }
  async move(input: InventoryMovementInput, actor: InventoryActor): Promise<InventoryMutationResult> {
    if (!inventoryPackageQuantityMatches(input.quantity, input.packageQuantity)) {
      throw new HttpsError("invalid-argument", "박스 계산과 저장 수량이 일치하지 않습니다.");
    }
    return this.mutation("recordInventoryMovement", input, actor, "write", async (transaction, now, employee) => {
      const [product, activeSnapshot, settingsSnapshot] = await Promise.all([
        this.product(transaction, input.productId), transaction.get(this.lotsQuery(input.productId)),
        transaction.get(this.db.doc(INVENTORY_SETTINGS_PATH)),
      ]);
      checkStockRevision(product, input.expectedStockRevision);
      const today = inventoryToday(now);
      const cycle = inventoryCycle(settingsFromDocument(settingsSnapshot.data()), today);
      if (input.inspectionCycleId && input.inspectionCycleId !== cycle.cycleId) throw new HttpsError("aborted", "실사 회차가 바뀌었습니다. 이번 회차를 다시 확인해주세요.", { reason: "inventory-cycle", cycle });
      const inspectionCycleId = input.inspectionCycleId || (today === cycle.startDate ? cycle.cycleId : null);
      const activeLots = this.parseLots(activeSnapshot.docs);
      let current: InventoryLot | null = null;
      if (input.lotId) {
        // A positive source is already locked by the working-set query. Read
        // separately only when receiving into a previously exhausted lot.
        current = activeLots.find((lot) => lot.lotId === input.lotId) ?? null;
        if (!current) {
          const snapshot = await transaction.get(this.lotRef(input.productId, input.lotId));
          if (!snapshot.exists) throw new HttpsError("not-found", "재고 묶음을 찾을 수 없습니다.");
          current = inventoryLotFromDocument(snapshot.data()!);
        }
        if (current.productId !== input.productId || current.locationId !== input.locationId) throw new HttpsError("invalid-argument", "재고 묶음의 상품과 장소를 확인해주세요.");
      }
      const before = current?.quantity ?? 0;
      const after = ensureQuantity(input.kind === "adjust" ? input.quantity : before + (input.kind === "receive" ? input.quantity : -input.quantity));
      const changedLots: InventoryLot[] = [];
      const source = inventoryLotSchema.parse(current ? { ...current, quantity: after, revision: current.revision + 1, updatedAt: now.toISOString() }
        : { ...input.newLot, lotId: `${input.requestId}-${input.locationId}`, originLotId: input.requestId, productId: input.productId,
          locationId: input.locationId, quantity: after, revision: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() });
      changedLots.push(source);
      const lines: InventoryEvent["lines"] = [{ lotId: source.lotId, locationId: source.locationId, before, after, delta: after - before }];
      if (input.kind === "transfer") {
        const destinationId = `${source.originLotId}-${input.toLocationId!}`;
        const destinationSnapshot = await transaction.get(this.lotRef(input.productId, destinationId));
        const destination = destinationSnapshot.exists ? inventoryLotFromDocument(destinationSnapshot.data()!) : null;
        if (destination && (destination.originLotId !== source.originLotId || destination.productId !== product.productId
          || destination.locationId !== input.toLocationId || destination.expiryDate !== source.expiryDate || destination.expiryState !== source.expiryState)) {
          throw new HttpsError("failed-precondition", "이동할 재고 묶음 정보를 다시 확인해주세요.");
        }
        const destinationBefore = destination?.quantity ?? 0;
        const nextDestination = inventoryLotSchema.parse({ ...source, ...destination, lotId: destinationId,
          locationId: input.toLocationId, quantity: ensureQuantity(destinationBefore + input.quantity),
          revision: (destination?.revision ?? 0) + 1, createdAt: destination?.createdAt ?? now.toISOString(), updatedAt: now.toISOString() });
        changedLots.push(nextDestination);
        lines.push({ lotId: destinationId, locationId: nextDestination.locationId, before: destinationBefore,
          after: nextDestination.quantity, delta: input.quantity });
      }
      const changedIds = new Set(changedLots.map((lot) => lot.lotId));
      const all = [...activeLots.filter((lot) => !changedIds.has(lot.lotId)), ...changedLots];
      if (all.filter((lot) => lot.quantity > 0).length > INVENTORY_MAX_LOTS) throw new HttpsError("resource-exhausted", "상품별 보관 중인 묶음은 200개까지 등록할 수 있습니다.");
      // Read the audience before any writes. Membership and stock serialize
      // together, even if an employee turns notifications off during a save.
      const recipients = input.kind !== "transfer" && after !== before ? await this.noticeRecipients(transaction) : [];
      const result = this.writeStock(transaction, input, actor, now, product, all, changedLots, input.kind, lines, inspectionCycleId);
      const audience = recipients.filter(member => member.employeeId !== actor.employeeId).map(member => member.channel);
      if (audience.length) {
        const name = inventoryActorDisplayNameSchema.safeParse(employee?.displayName);
        transaction.create(this.db.doc(`${NOTICE_FEED_PATH}/${input.requestId}`), {
          productId: product.productId, productName: product.name, unitLabel: product.unitLabel,
          actorDisplayName: name.success ? name.data : null,
          kind: input.kind, locationId: input.locationId, delta: after - before, stockRevision: result.product.stockRevision,
          audience, createdAt: FieldValue.serverTimestamp(),
        });
      }
      return result;
    });
  }
  async count(input: InventoryCountInput, actor: InventoryActor): Promise<InventoryMutationResult> {
    return this.mutation("recordInventoryCount", input, actor, "write", async (transaction, now) => {
      // Independent reads share one wait, after membership and retry receipt
      // checks. Everything remains within this transaction and before writes.
      // The cycle document path is already known from the validated input.
      // Read it alongside the other transaction documents, rather than adding
      // another sequential network round trip after checking the cycle ID.
      const cycleRef = this.db.doc(`${INVENTORY_CYCLE_PATH}/${input.cycleId}`);
      const [product, settingsSnapshot, lotsSnapshot, cycleSnapshot] = await fieldStage("countReads", () => Promise.all([
        this.product(transaction, input.productId), transaction.get(this.db.doc(INVENTORY_SETTINGS_PATH)),
        transaction.get(this.lotsQuery(input.productId)), transaction.get(cycleRef),
      ]));
      checkStockRevision(product, input.expectedStockRevision);
      const settings = settingsFromDocument(settingsSnapshot.data());
      const cycle = inventoryCycle(settings, inventoryToday(now));
      if (cycle.cycleId !== input.cycleId) throw new HttpsError("aborted", "실사 회차가 바뀌었습니다. 이번 회차를 다시 확인해주세요.", { reason: "inventory-cycle", cycle });
      const lots = this.parseLots(lotsSnapshot.docs);
      const selected = lots.filter((lot) => lot.locationId === input.locationId);
      if (!selected.length && product.defaultLocationId !== input.locationId) throw new HttpsError("failed-precondition", "재고가 없는 상품은 기본 보관 장소에서 확인해주세요.");
      if (selected.length !== input.counts.length || selected.some((lot) => !input.counts.some((count) => count.lotId === lot.lotId))) {
        throw new HttpsError("aborted", "묶음 목록이 변경되었습니다. 현재 장소의 모든 묶음을 다시 확인해주세요.", { reason: "inventory-count-lots" });
      }
      const quantities = new Map(input.counts.map((count) => [count.lotId, count.quantity]));
      const selectedById = new Map(selected.map((lot) => [lot.lotId, lot]));
      const changedLots = selected.map((lot) => {
        const quantity = quantities.get(lot.lotId)!;
        return inventoryLotSchema.parse({ ...lot, quantity, revision: lot.revision + (quantity !== lot.quantity ? 1 : 0), updatedAt: quantity !== lot.quantity ? now.toISOString() : lot.updatedAt });
      });
      const lines = changedLots.map((lot) => { const before = selectedById.get(lot.lotId)!.quantity;
        return { lotId: lot.lotId, locationId: lot.locationId, before, after: lot.quantity, delta: lot.quantity - before }; });
      const changed = lines.some((line) => line.delta !== 0);
      if (input.matchOnly && changed) throw new HttpsError("aborted", "현재 수량과 일치하지 않습니다. 최신 재고를 다시 확인해주세요.", { reason: "inventory-count-mismatch" });
      if (changed && !input.reason) throw new HttpsError("invalid-argument", "실사 수량이 다르면 조정 사유를 입력해주세요.");
      // cycleRef and cycleSnapshot were read in parallel above.
      const all = [...lots.filter((lot) => lot.locationId !== input.locationId), ...changedLots];
      const result = fieldCompute("countCompute", () => this.writeStock(transaction, input, actor, now, product, all,
        changedLots.filter((lot) => selectedById.get(lot.lotId)!.quantity !== lot.quantity),
        changed ? "count_adjust" : "count_match", lines, cycle.cycleId));
      if (!cycleSnapshot.exists) transaction.create(cycleRef, { ...cycle, createdAt: Timestamp.fromDate(now) });
      transaction.set(this.db.doc(`${INVENTORY_CYCLE_PATH}/${cycle.cycleId}/entries/${input.productId}-${input.locationId}`), {
        productId: input.productId, locationId: input.locationId, ...result.product.lastCountByLocation[input.locationId]!,
        eventId: input.requestId, quantities: input.counts });
      return result;
    });
  }
  async updateLot(input: UpdateInventoryLotInput, actor: InventoryActor): Promise<InventoryMutationResult> {
    return this.mutation("updateInventoryLot", input, actor, "write", async (transaction, now) => {
      const [product, snapshot, activeSnapshot] = await Promise.all([
        this.product(transaction, input.productId), transaction.get(this.lotRef(input.productId, input.lotId)),
        transaction.get(this.lotsQuery(input.productId)),
      ]);
      checkStockRevision(product, input.expectedStockRevision);
      if (!snapshot.exists) throw new HttpsError("not-found", "재고 묶음을 찾을 수 없습니다.");
      const lot = inventoryLotFromDocument(snapshot.data()!);
      const related = await transaction.getAll(...INVENTORY_LOCATIONS.map((location) => this.lotRef(input.productId, `${lot.originLotId}-${location}`)));
      const active = this.parseLots(activeSnapshot.docs);
      // A transferred batch is the same physical expiry lot at every location.
      const changedLots = related.filter((item) => item.exists).map((item) => {
        const current = inventoryLotFromDocument(item.data()!);
        return inventoryLotSchema.parse({ ...current, ...input.draft, revision: current.revision + 1, updatedAt: now.toISOString() });
      });
      const changedIds = new Set(changedLots.map((item) => item.lotId));
      return this.writeStock(transaction, { ...input, locationId: lot.locationId }, actor, now, product,
        [...active.filter((item) => !changedIds.has(item.lotId)), ...changedLots], changedLots, "lot_update",
        changedLots.map((item) => ({ lotId: item.lotId, locationId: item.locationId, before: item.quantity, after: item.quantity, delta: 0 })), null,
        { originLotId: lot.originLotId, before: { label: lot.label, expiryState: lot.expiryState, expiryDate: lot.expiryDate }, after: input.draft });
    });
  }
  async status(input: SetInventoryProductStatusInput | DeleteInventoryProductInput, actor: InventoryActor, deleted = false): Promise<InventoryProduct> {
    return this.mutation(deleted ? "deleteInventoryProduct" : "setInventoryProductStatus", input, actor, "write", async (transaction, now) => {
      const product = await this.product(transaction, input.productId);
      if (product.revision !== input.expectedRevision) conflict(product);
      if (product.status === "deleted") throw new HttpsError("failed-precondition", "이미 삭제된 상품입니다.");
      const status = deleted ? "deleted" : (input as SetInventoryProductStatusInput).status;
      // These are lifecycle transitions, not stock disposal. Retain quantities,
      // lots, history and the private photo reference on the tombstone. Deleted
      // products/photos are hidden by their read APIs; no zeroing or file expiry
      // may silently erase the evidence needed to audit this employee action.
      const next = inventoryProductWithManufacturerSchema.parse({ ...inventoryProductWire(product), status,
        revision: product.revision + 1, updatedAt: now.toISOString(), updatedBy: actor.employeeId });
      transaction.set(this.productRef(input.productId), persisted({ ...next, ...(product.inspectionByLot ? { inspectionByLot: product.inspectionByLot } : {}) }));
      this.audit(transaction, input, actor, now, deleted ? "INVENTORY_PRODUCT_DELETED" : "INVENTORY_PRODUCT_STATUS_CHANGED", input.productId, ["status"], input.reason,
        { inventoryStatusChange: inventoryStatusChangeSchema.parse({ productName: product.name, unitLabel: product.unitLabel,
          before: { status: product.status, quantityByLocation: product.quantityByLocation },
          after: { status: next.status, quantityByLocation: next.quantityByLocation } }) });
      // Tombstones keep all stock/count history, request receipts and IDs intact.
      return next;
    }, (transaction) => this.replayedProduct(transaction, input.productId, true));
  }
  async updateSettings(input: UpdateInventorySettingsInput, actor: InventoryActor): Promise<InventorySettings> {
    return this.mutation("updateInventorySettings", input, actor, "admin", async (transaction, now) => {
      const ref = this.db.doc(INVENTORY_SETTINGS_PATH);
      const current = settingsFromDocument((await transaction.get(ref)).data());
      if (current.revision !== input.expectedRevision) throw new HttpsError("aborted", "설정이 변경되었습니다. 다시 확인해주세요.");
      const next = nextInventorySettings(current, input.weekday, input.urgentDays, now, actor.employeeId);
      transaction.set(ref, persisted(next));
      this.audit(transaction, input, actor, now, "INVENTORY_SETTINGS_UPDATED", "settings", ["weekday", "urgentDays"]);
      return next;
    });
  }
  async saveLocationAssignments(input: SaveLocationAssignments, actor: InventoryActor) {
    return this.mutation("setInventoryLocationAssignments", input, actor, "admin", async (transaction, now) => {
      const ref = this.db.doc(locationAssignmentsPath);
      const current = locationAssignments((await transaction.get(ref)).data());
      if (current.revision !== input.expectedRevision) throw new HttpsError("aborted", "담당 구역이 변경됐어요. 최신 담당자를 확인해주세요.");
      const changed = INVENTORY_LOCATIONS.filter(location => input.owners[location] !== current.owners[location]);
      if (!changed.length) return current;
      const ids = [...new Set(changed.map(location => input.owners[location]).filter((id): id is string => id !== null))];
      const employees = ids.length ? await transaction.getAll(...ids.map(id => this.db.doc(`employees/${id}`))) : [];
      if (employees.some(doc => !eligibleLocationEmployee(doc.id, doc.data()))) {
        throw new HttpsError("failed-precondition", "재고를 입력할 수 있는 활성 직원을 선택해주세요.");
      }
      const next = { revision: current.revision + 1, owners: input.owners };
      transaction.set(ref, { ...next, updatedBy: actor.employeeId, updatedAt: Timestamp.fromDate(now) });
      this.audit(transaction, input, actor, now, "INVENTORY_LOCATION_OWNERS_UPDATED", "locationOwners", changed);
      return next;
    });
  }
  private async noticeRecipients(transaction: Transaction): Promise<NoticeRecipient[]> {
    return (await transaction.get(this.db.doc(NOTICE_ROSTER_PATH))).data()?.recipients ?? [];
  }
  async changeNoticePolicy(input: NoticeCommand, actor: InventoryActor) {
    const assignment = "assigned" in input;
    const employeeId = assignment ? input.employeeId : actor.employeeId;
    return this.mutation(assignment ? "assignInventoryNoticeRecipient" : "setInventoryNoticePreference",
      input, actor, assignment ? "admin" : "read", async (transaction, now) => {
        const ref = this.db.doc(`${NOTICE_POLICY_PATH}/${employeeId}`);
        const current = (await transaction.get(ref)).data();
        if (!assignment && current?.assigned !== true) throw new HttpsError("permission-denied", "알림 수신 대상으로 지정되지 않았습니다.");
        if ((current?.revision ?? 0) !== input.expectedRevision) throw new HttpsError("aborted", "수신 설정이 변경되었습니다. 최신 설정을 확인해주세요.");
        if (assignment && input.assigned) {
          const employee = (await transaction.get(this.db.doc(`employees/${employeeId}`))).data();
          if (employee?.status !== "active" || employee.employeeId !== employeeId)
            throw new HttpsError("failed-precondition", "활성 직원을 선택해주세요.");
        }
        const assigned = assignment ? input.assigned : true;
        const enabled = assignment ? current?.enabled !== false : input.enabled;
        const revision = input.expectedRevision + 1;
        const recipients = (await this.noticeRecipients(transaction)).filter(member => member.employeeId !== employeeId);
        // Personal mute pauses delivery on the same channel. A revoked grant
        // retires the channel so a new assignment starts a new inbox.
        const channel: string | null = assigned ? current?.channel ?? randomUUID() : null;
        if (channel && enabled) recipients.push({ employeeId, channel });
        transaction.set(this.db.doc(NOTICE_ROSTER_PATH), { recipients });
        transaction.set(ref, { assigned, enabled, revision, channel,
          readTime: channel === current?.channel ? current?.readTime ?? 0 : 0,
          readId: channel === current?.channel ? current?.readId ?? "" : "" });
        this.audit(transaction, input, actor, now, assignment ? "INVENTORY_NOTICE_RECIPIENT_UPDATED" : "INVENTORY_NOTICE_PREFERENCE_UPDATED",
          employeeId, [assignment ? "assigned" : "enabled"], (assignment ? assigned : enabled) ? "켜짐" : "꺼짐");
        return { revision };
      });
  }
  /** Read only returned products' latest button events, without scanning general history. */
  async lastQuantityMatches(productIds: string[]) {
    if (productIds.length > 100 || new Set(productIds).size !== productIds.length || productIds.some((id) => !inventoryIdSchema.safeParse(id).success)) {
      throw new HttpsError("invalid-argument", "상품은 중복 없이 최대100개를 지정해주세요.");
    }
    const result = new Map<string, InventoryQuantityMatch | null>();
    let next = 0, failed = false;
    await Promise.all(Array.from({ length: Math.min(8, productIds.length) }, async () => {
      while (!failed) {
        const productId = productIds[next++];
        if (productId === undefined) return;
        try {
          const query = this.db.collection(`${INVENTORY_PRODUCT_PATH}/${productId}/events`)
            .where("kind", "==", "count_match").orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc")
            .select(...Object.keys(inventoryQuantityMatchSchema.shape)).limit(1);
          const snapshot = await observeRead("firestore", () => query.get(), (value) => value.docs.length);
          const doc = snapshot.docs[0];
          const event = doc ? inventoryQuantityMatchSchema.parse(datesFromDocument(doc.data())) : null;
          if (event && (event.productId !== productId || event.eventId !== doc!.id)) {
            throw new HttpsError("failed-precondition", "실사확인 이력의 상품을 확인해주세요.");
          }
          result.set(productId, event);
        } catch (error) { failed = true; throw error; }
      }
    }));
    return result;
  }
  async history(productId: string, afterId: string | null, includeActorNames = false) {
    // History remains accessible for inactive/deleted products via a known ID.
    const collection = this.db.collection(`${INVENTORY_PRODUCT_PATH}/${productId}/events`);
    let query = collection.orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc").limit(51);
    if (afterId) {
      const cursor = await collection.doc(afterId).get();
      if (!cursor.exists) throw new HttpsError("invalid-argument", "기록 목록을 다시 불러와주세요.");
      query = query.startAfter(cursor);
    }
    const snapshot = await query.get();
    const docs = snapshot.docs.slice(0, 50);
    const events = docs.map((item) => inventoryEventSchema.parse(datesFromDocument(item.data())));
    const nextCursor = snapshot.docs.length > 50 ? docs.at(-1)!.id : null;
    if (!includeActorNames || !events.length) return { events, nextCursor };

    const actorIds = new Set(events.map((event) => event.actorEmployeeId));
    const refs = Array.from(actorIds, (id) => this.db.doc(`employees/${id}`));
    const employees = await this.db.getAll(...refs, { fieldMask: ["employeeId", "displayName"] });
    const names = new Map<string, string>();
    for (const employee of employees) {
      const name = inventoryActorDisplayNameSchema.safeParse(employee.get("displayName"));
      if (name.success && employee.get("employeeId") === employee.id) names.set(employee.id, name.data);
    }
    return { events: events.map((event) => ({ ...event, actorDisplayName: names.get(event.actorEmployeeId) ?? null })), nextCursor };
  }
}
