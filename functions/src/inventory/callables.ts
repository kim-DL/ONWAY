import { setPrivateCallableResponse } from "../shared/private-callable-response.js";
import { logger } from "firebase-functions";
import { HttpsError, onCall, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { z } from "zod";
import { InvalidPhotoError } from "../photo/photo-processor.js";
import { requireInventoryActor, inventoryActorCanWrite, type InventoryAccess, type InventoryActor } from "./inventory-authorization.js";
import {
  getInventoryPhotoInputSchema, inventoryContextSchema, inventoryHistoryInputSchema, inventoryHistoryPageSchema,
  inventoryPhotoDownloadSchema, inventoryPhotoUploadResultSchema, inventorySettingsSchema, updateInventorySettingsInputSchema,
  uploadInventoryPhotoInputSchema,
} from "./inventory-contract.js";
import {
  createInventoryManufacturerInputSchema, deleteInventoryProductWithManufacturerInputSchema,
  getInventoryProductWithManufacturerInputSchema, inventoryCountWithManufacturerInputSchema,
  inventoryListPageWithManufacturerSchema, inventoryListWithManufacturerInputSchema, inventoryManufacturerListSchema,
  inventoryManufacturerSchema, inventoryMovementWithManufacturerInputSchema, inventoryMutationResultWithManufacturerSchema,
  inventoryProductDetailWithManufacturerSchema, inventoryProductSaveResultWithManufacturerSchema, inventoryProductWithManufacturerSchema,
  listInventoryManufacturersInputSchema, saveInventoryProductWithManufacturerInputSchema,
  setInventoryProductStatusWithManufacturerInputSchema, updateInventoryLotWithManufacturerInputSchema,
  updateInventoryManufacturerInputSchema,
} from "./inventory-manufacturer-contract.js";
import { InventoryManufacturerService } from "./inventory-manufacturer-service.js";
import { InventoryPhotoDependencyError, InventoryPhotoService, inventoryPhotoErrorDiagnostic } from "./inventory-photo-service.js";
import { InventoryService } from "./inventory-service.js";
import { assignNoticeRecipientSchema, setNoticePreferenceSchema } from "./inventory-notification-contract.js";
import { getAdminFirestore } from "../shared/firebase-admin.js";
import { locationRoster, personalLocations } from "./inventory-location-assignments.js";
import { locationAssignmentsSchema, locationRosterSchema, saveLocationAssignmentsSchema } from "./inventory-location-contract.js";
import { inventorySummaryResponse } from "./inventory-stock-summary.js";
import { fieldStage, fieldCompute, observeFieldCount } from "../shared/field-latency.js";

const options = { enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== "true", region: "asia-northeast3" as const, maxInstances: 6 };
function safeInventoryError(error: unknown): HttpsError {
  if (error instanceof HttpsError) return error;
  if (error instanceof InvalidPhotoError) return new HttpsError("invalid-argument", error.message);
  if (error instanceof InventoryPhotoDependencyError) {
    logger.error("Inventory photo operation failed.", inventoryPhotoErrorDiagnostic(error));
    return new HttpsError("unavailable", "사진을 처리하지 못했습니다. 연결을 확인하고 다시 시도해주세요.");
  }
  // Never log request bodies, photos, private notes or dependency errors.
  logger.error("Inventory operation failed.", { category: error instanceof z.ZodError ? "contract" : "internal" });
  return new HttpsError("internal", "재고 요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.");
}
export function inventoryHandler<T, R>(inputSchema: z.ZodType<T>, resultSchema: z.ZodType<R>, access: InventoryAccess,
  action: (input: T, actor: InventoryActor) => Promise<R>, filterProductCompatibility = true) {
  return async (request: CallableRequest<unknown>): Promise<R> => {
    setPrivateCallableResponse(request);
    try {
      const actor = await fieldStage("authorizationBefore", () => requireInventoryActor(request, access));
      const input = inputSchema.safeParse(request.data);
      if (!input.success) throw new HttpsError("invalid-argument", "입력한 재고 정보를 확인해주세요.");
      const result = await action(input.data, actor);
      // A session revoked during I/O must not receive private data. Mutations
      // are additionally revalidated inside their committing transaction.
      await fieldStage("authorizationAfter", () => requireInventoryActor(request, access));
      const includeSummary = input.data !== null && typeof input.data === "object" && "includeSummary" in input.data && input.data.includeSummary === true;
      const includeManufacturerReference = input.data !== null && typeof input.data === "object"
        && "includeManufacturerReference" in input.data && input.data.includeManufacturerReference === true;
      const includePackaging = input.data !== null && typeof input.data === "object" && "includePackaging" in input.data && input.data.includePackaging === true;
      const wireResult = filterProductCompatibility
        ? inventorySummaryResponse(result, includeSummary, includeManufacturerReference, includePackaging)
        : result;
      return fieldCompute("responseValidation", () => resultSchema.parse(wireResult));
    } catch (error) { throw safeInventoryError(error); }
  };
}
const handler = inventoryHandler;
const empty = z.object({}).strict();
const noticeRevision = z.object({ revision: z.number().int().positive() }).strict();
export const assignInventoryNoticeRecipient = onCall(options, handler(assignNoticeRecipientSchema, noticeRevision, "admin",
  (input, actor) => new InventoryService().changeNoticePolicy(input, actor), false));
export const setInventoryNoticePreference = onCall(options, handler(setNoticePreferenceSchema, noticeRevision, "read",
  (input, actor) => new InventoryService().changeNoticePolicy(input, actor), false));
export const getInventoryLocationAssignments = onCall(options, handler(empty, locationRosterSchema, "admin",
  () => locationRoster(getAdminFirestore()), false));
export const setInventoryLocationAssignments = onCall(options, handler(saveLocationAssignmentsSchema, locationAssignmentsSchema, "admin",
  (input, actor) => new InventoryService().saveLocationAssignments(input, actor), false));
const contextInput = z.object({ includeAssignedLocations: z.literal(true).optional() }).strict();
export const getInventoryContext = onCall(options, handler(contextInput, inventoryContextSchema, "read", async (input, actor) => {
  const canWrite = inventoryActorCanWrite(actor);
  const [context, assigned] = await Promise.all([new InventoryService().context(),
    input.includeAssignedLocations && canWrite ? personalLocations(getAdminFirestore(), actor.employeeId) : undefined]);
  return { ...context, canWrite, canAdmin: actor.isAdmin, ...(assigned ? { assignedLocations: assigned } : {}) };
}, false));
export const listInventoryProducts = onCall(options, handler(inventoryListWithManufacturerInputSchema, inventoryListPageWithManufacturerSchema, "read", (input) => new InventoryService().list(input.afterId)));
export const getInventoryProductSummary = onCall(options, handler(getInventoryProductWithManufacturerInputSchema, inventoryProductWithManufacturerSchema.nullable(), "read",
  (input, actor) => new InventoryService().productSummary(input.productId, actor)));
export const getInventoryProduct = onCall(options, handler(getInventoryProductWithManufacturerInputSchema, inventoryProductDetailWithManufacturerSchema, "read", (input, actor) => new InventoryService().detail(input.productId, actor)));
export const saveInventoryProduct = onCall(options, handler(saveInventoryProductWithManufacturerInputSchema, inventoryProductSaveResultWithManufacturerSchema, "write", (input, actor) => new InventoryService().save(input, actor)));
export const recordInventoryMovement = onCall(options, handler(inventoryMovementWithManufacturerInputSchema, inventoryMutationResultWithManufacturerSchema, "write", (input, actor) => new InventoryService().move(input, actor)));
const countHandler = handler(inventoryCountWithManufacturerInputSchema, inventoryMutationResultWithManufacturerSchema, "write", (input, actor) => new InventoryService().count(input, actor));
export const recordInventoryCount = onCall(options, (request) => observeFieldCount(() => countHandler(request)));
export const updateInventoryLot = onCall(options, handler(updateInventoryLotWithManufacturerInputSchema, inventoryMutationResultWithManufacturerSchema, "write", (input, actor) => new InventoryService().updateLot(input, actor)));
export const setInventoryProductStatus = onCall(options, handler(setInventoryProductStatusWithManufacturerInputSchema, inventoryProductWithManufacturerSchema, "write", (input, actor) => new InventoryService().status(input, actor)));
export const deleteInventoryProduct = onCall(options, handler(deleteInventoryProductWithManufacturerInputSchema, inventoryProductWithManufacturerSchema, "write", (input, actor) => new InventoryService().status(input, actor, true)));
export const updateInventorySettings = onCall(options, handler(updateInventorySettingsInputSchema, inventorySettingsSchema, "admin", (input, actor) => new InventoryService().updateSettings(input, actor)));
export const listInventoryHistory = onCall(options, handler(inventoryHistoryInputSchema, inventoryHistoryPageSchema, "read", (input) => new InventoryService().history(input.productId, input.afterId, input.includeActorNames)));
export const listInventoryManufacturers = onCall(options, handler(listInventoryManufacturersInputSchema, inventoryManufacturerListSchema, "read", () => new InventoryManufacturerService().list(), false));
export const createInventoryManufacturer = onCall(options, handler(createInventoryManufacturerInputSchema, inventoryManufacturerSchema, "write", (input, actor) => new InventoryManufacturerService().create(input, actor), false));
export const updateInventoryManufacturer = onCall(options, handler(updateInventoryManufacturerInputSchema, inventoryManufacturerSchema, "admin", (input, actor) => new InventoryManufacturerService().update(input, actor), false));
// Sharp decodes bounded but potentially large photos. Keep one decode per
// instance instead of sharing its 1 GiB memory across concurrent uploads.
export const uploadInventoryPhoto = onCall({ ...options, maxInstances: 4, concurrency: 1, memory: "1GiB", timeoutSeconds: 120 },
  handler(uploadInventoryPhotoInputSchema, inventoryPhotoUploadResultSchema, "write", (input, actor) => new InventoryPhotoService().upload(input, actor)));
export const getInventoryPhoto = onCall(options, handler(getInventoryPhotoInputSchema, inventoryPhotoDownloadSchema, "read", (input, actor) => new InventoryPhotoService().get(input, actor)));
export const expireInventoryPhotos = onSchedule({ schedule: "every 24 hours", region: "asia-northeast3", maxInstances: 1, timeoutSeconds: 120 }, async () => {
  const removed = await new InventoryPhotoService().expire();
  if (removed) logger.info("Expired inventory photos removed.", { count: removed });
});
