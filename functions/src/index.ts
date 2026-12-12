import { onCall } from "firebase-functions/v2/https";

export {
  downloadCsvExport,
  expireCsvExports,
  exportCsv,
  getCsvExportOptions,
  previewCsvExport,
} from "./export/callables.js";
import { setGlobalOptions } from "firebase-functions/v2/options";

export { expireSchoolPhotoVersions } from "./photo/retired-versions.js";
export { employeeLogin, employeeLogout } from "./auth/callables.js";
export { changeEmployeePin } from "./auth/employee-pin-callables.js";
export { listGoogleAdminAccess, registerGoogleAdminAccess, disableGoogleAdminAccess } from "./admin/google-admin-access-callables.js";
export { getCustomerCatalogVersion, listCustomers, saveCustomer, searchCustomerLocations, reverseCustomerLocation } from "./customer/callables.js";
export { uploadCustomerPhoto, getCustomerPhoto, expireCustomerPhotos } from "./customer/customer-photo-callables.js";
export {
  createDeliveryPhoto,
  deleteDeliveryPhoto,
  expireDeliveryPhotos,
  getDeliveryPhoto,
  getDeliveryPhotoDay,
  getDeliveryPhotoRoute,
  listDeliveryPhotos,
  saveDeliveryPhotoDay,
  saveDeliveryPhotoRoute,
} from "./delivery-photo/delivery-photo-callables.js";
export { analyzeInventoryProductLabel, lookupInventoryBarcode, bindInventoryProductBarcode, searchInventoryFoodProducts, recordInventoryRegistrationOutcome } from "./inventory/scan-callables.js";
export { acknowledgeInventoryInbox, configureInventoryPush, deliverInventoryPush } from "./inventory/notice-delivery.js";
export {
  getInventoryContext, getInventoryLocationAssignments, setInventoryLocationAssignments, listInventoryProducts, getInventoryProductSummary, getInventoryProduct, saveInventoryProduct,
  recordInventoryMovement, recordInventoryCount, updateInventoryLot,
  assignInventoryNoticeRecipient, setInventoryNoticePreference,
  setInventoryProductStatus, deleteInventoryProduct, updateInventorySettings,
  listInventoryHistory, listInventoryManufacturers, createInventoryManufacturer, updateInventoryManufacturer,
  uploadInventoryPhoto, getInventoryPhoto, expireInventoryPhotos,
} from "./inventory/callables.js";
export {
  activateAdminSession,
  createEmployee,
  getAdminWorkspace,
  listAdminAuditLogs,
  reserveEmployeePin,
  revokeEmployeeSessions,
  rotateEmployeePin,
  updateEmployee,
  updateActivityTags,
  updatePublicAppSettings,
} from "./admin/callables.js";
export { updateSchoolFieldProfile } from "./field/callables.js";
export {
  deleteSchoolPhoto,
  finalizePhotoUpload,
  getSchoolPhoto,
  preparePhotoUpload,
  restoreSchoolPhoto,
} from "./photo/callables.js";
export {
  changeSalesAssignment,
  claimSalesAssignments,
  createSalesAssignments,
  createSalesCycle,
  optimizeSalesRoute,
  recordSalesVisit,
  releaseSalesAssignments,
  updateSalesVisit,
  updateSalesCyclePromotedProducts,
  updateSalesProfile,
} from "./sales/callables.js";
export {
  applyNeisSchoolSync,
  confirmKakaoMatch,
  matchSchoolWithKakao,
  previewNeisSchoolSync,
} from "./sync/callables.js";

export { getDeliveryPlanningContext, saveDeliveryPlanningSettings, analyzeDeliveryInvoice, confirmDeliveryInvoice,
  analyzeDeliveryPhotoBatch, confirmDeliveryPhotoBatch, getDeliveryPhotoAliases, updateDeliveryPhotoAlias,
  recommendDeliveryRoute, applyDeliveryRoute } from "./delivery-planning/planning-callables.js";

setGlobalOptions({
  region: "asia-northeast3",
  maxInstances: 10,
});

export const phase0Health = onCall(
  { enforceAppCheck: process.env.FUNCTIONS_EMULATOR !== "true" },
  () => ({
    service: "onnuriway-functions",
    status: "ok",
    version: 1,
  }),
);

export { employeeMcp } from "./mcp/function.js";
