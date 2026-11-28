import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const nextRoot = join(projectRoot, ".next");

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readPageReferenceManifest() {
  const source = readFileSync(join(nextRoot, "server/app/page_client-reference-manifest.js"), "utf8");
  const assignment = source.indexOf("={");
  if (assignment < 0) throw new Error("Unable to parse the page client reference manifest.");
  return JSON.parse(source.slice(assignment + 1).replace(/;\s*$/u, ""));
}

function sizeAsset(asset) {
  const bytes = readFileSync(join(nextRoot, asset));
  return { asset, rawBytes: bytes.length, gzipBytes: gzipSync(bytes).length };
}

function readInitialHtmlAssets(extension = "js") {
  const source = readFileSync(join(nextRoot, "server/app/index.html"), "utf8");
  const tags = source.match(/<(?:script|link)\b[^>]*>/gu) ?? [];
  const assets = [];

  for (const tag of tags) {
    if (/\bnomodule\b/iu.test(tag)) continue;
    const reference = tag.match(/(?:src|href)="\/_next\/(static\/[^"]+\.(?:js|css))"/iu)?.[1];
    if (reference?.endsWith(`.${extension}`)) assets.push(reference);
  }

  return assets;
}

function assertBudget(condition, message) {
  if (!condition) throw new Error(`Phase 16 performance gate failed: ${message}`);
}

const buildManifest = readJson(join(nextRoot, "build-manifest.json"));
const pageManifest = readPageReferenceManifest();
const loadableManifest = readJson(join(nextRoot, "react-loadable-manifest.json"));

const initialAssets = new Set(buildManifest.rootMainFiles);
for (const asset of readInitialHtmlAssets()) initialAssets.add(asset);
for (const clientModule of Object.values(pageManifest.clientModules)) {
  for (const chunk of clientModule.chunks) {
    if (typeof chunk === "string" && chunk.startsWith("static/")) initialAssets.add(chunk);
  }
}
const initial = [...initialAssets].map(sizeAsset);
const initialRawBytes = initial.reduce((sum, asset) => sum + asset.rawBytes, 0);
const initialGzipBytes = initial.reduce((sum, asset) => sum + asset.gzipBytes, 0);

const dynamicEntries = Object.entries(loadableManifest)
  .filter(([key]) => /features[\\/]/u.test(key))
  .map(([boundary, value]) => ({ boundary, files: value.files }));
const dynamicAssets = [...new Set(dynamicEntries.flatMap((entry) => entry.files))].map(sizeAsset);
const stylesheets = readdirSync(join(nextRoot, "static/css"))
  .filter((file) => file.endsWith(".css"))
  .map((file) => sizeAsset(`static/css/${file}`));
const stylesheetRawBytes = stylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const stylesheetGzipBytes = stylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const customerBoundaries = ["customer-workspace", "customer-admin", "customer-editor", "customer-map", "customer-photo-viewer"];
const customerEntries = dynamicEntries.filter((entry) => customerBoundaries.some((name) => entry.boundary.endsWith(`/${name}`)));
const customerAssetNames = new Set(customerEntries.flatMap((entry) => entry.files));
// Next groups the photo transition, school viewer and scoped school gallery.
// Phase 43 migrates the old global gallery here (6,711B raw / 1,928B gzip).
// Phase 48 reuses this unchanged shared asset in the inventory photo viewer.
// Phase 3C reuses the same transition in the delivery photo viewer. Permit
// exactly these four deferred owners, without charging the shared CSS
// twice or increasing the existing school/shared envelope.
const photoViewerNames = ["customer-photo-viewer", "school-photo-gallery", "inventory-photo-viewer", "delivery-photo-viewer"];
const photoViewerEntries = dynamicEntries.filter((entry) => photoViewerNames.some((name) => entry.boundary.endsWith(`/${name}`)));
const photoMorphStylesheets = stylesheets.filter((asset) =>
  readFileSync(join(nextRoot, asset.asset), "utf8").includes("--photo-morph-ui"));
const photoMorphAssets = new Set(photoMorphStylesheets.map((asset) => asset.asset));
const photoMorphRawBytes = photoMorphStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const photoMorphGzipBytes = photoMorphStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const customerStylesheets = stylesheets.filter((asset) => customerAssetNames.has(asset.asset) && !photoMorphAssets.has(asset.asset));
// Delivery-photo Phase 1 is a hidden, independently loaded customer-mode
// workspace. Keep its CSS and JavaScript out of the initial and legacy budgets,
// while retaining the existing customer catalog chunk as an approved shared
// dependency. Existing feature ceilings below remain unchanged.
const deliveryPhotoEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-workspace"));
const galleryEntry = dynamicEntries.find((entry) => entry.boundary.endsWith("/gallery/delivery-photo-gallery"));
const galleryAssets = (galleryEntry?.files ?? []).filter((file) => dynamicEntries.every((entry) => entry === galleryEntry || !entry.files.includes(file)));
const galleryStylesheets = stylesheets.filter((asset) => galleryAssets.includes(asset.asset));
// Staff in every work mode can receive a notice. Its controls load only for
// recipients or when an operator opens the employee's settings.
const noticeEntries = dynamicEntries.filter(entry => entry.boundary.endsWith("/notice-controls"));
const noticeAssets = new Set(noticeEntries.flatMap(entry => entry.files));
const noticeStylesheets = stylesheets.filter(asset => noticeAssets.has(asset.asset));
const noticeJavascriptGzipBytes = [...noticeAssets].filter(asset => asset.endsWith(".js")).reduce((sum, asset) => sum + sizeAsset(asset).gzipBytes, 0);
const noticeStylesheetGzipBytes = noticeStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const galleryJavascriptGzipBytes = galleryAssets.filter((asset) => asset.endsWith(".js")).reduce((sum, asset) => sum + sizeAsset(asset).gzipBytes, 0);
const galleryStylesheetGzipBytes = galleryStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoAssetNames = new Set(deliveryPhotoEntries.flatMap((entry) => entry.files));
const deliveryPhotoExclusiveAssetNames = new Set([...deliveryPhotoAssetNames].filter((asset) => !customerAssetNames.has(asset)));
const deliveryPhotoStylesheets = stylesheets.filter((asset) => deliveryPhotoAssetNames.has(asset.asset));
const deliveryPhotoStylesheetRawBytes = deliveryPhotoStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const deliveryPhotoStylesheetGzipBytes = deliveryPhotoStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoJavascriptGzipBytes = [...deliveryPhotoAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
// Phase 3C keeps customer history and evidence viewing behind two nested event
// boundaries. Phase 3D adds deletion after the viewer opens. The later date
// selector has its own bounded event-loaded assets; existing ceilings stay fixed.
const deliveryPhotoHistoryEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-history"));
const deliveryPhotoHistoryDatesEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-history-dates"));
const deliveryPhotoViewerEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-viewer"));
const deliveryPhotoDeleteEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-delete-action"));
const deliveryPhotoHistoryAssetNames = new Set(deliveryPhotoHistoryEntries.flatMap((entry) => entry.files));
const deliveryPhotoHistoryDatesAssetNames = new Set(deliveryPhotoHistoryDatesEntries.flatMap((entry) => entry.files));
const deliveryPhotoViewerAssetNames = new Set(deliveryPhotoViewerEntries.flatMap((entry) => entry.files));
const deliveryPhotoDeleteAssetNames = new Set(deliveryPhotoDeleteEntries.flatMap((entry) => entry.files));
const deliveryPhotoHistoryStylesheets = stylesheets.filter((asset) =>
  readFileSync(join(nextRoot, asset.asset), "utf8").includes("--delivery-photo-history-ui"));
const deliveryPhotoHistoryStylesheetAssets = new Set(deliveryPhotoHistoryStylesheets.map((asset) => asset.asset));
const deliveryPhotoHistoryStylesheetRawBytes = deliveryPhotoHistoryStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const deliveryPhotoHistoryStylesheetGzipBytes = deliveryPhotoHistoryStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoHistoryDatesStylesheets = stylesheets.filter((asset) =>
  readFileSync(join(nextRoot, asset.asset), "utf8").includes("--delivery-photo-dates-ui"));
const deliveryPhotoHistoryDatesStylesheetAssets = new Set(deliveryPhotoHistoryDatesStylesheets.map((asset) => asset.asset));
const deliveryPhotoHistoryDatesStylesheetRawBytes = deliveryPhotoHistoryDatesStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const deliveryPhotoHistoryDatesStylesheetGzipBytes = deliveryPhotoHistoryDatesStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoHistoryJavascriptGzipBytes = [...deliveryPhotoHistoryAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoHistoryDatesJavascriptGzipBytes = [...deliveryPhotoHistoryDatesAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoViewerJavascriptGzipBytes = [...deliveryPhotoViewerAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoDeleteJavascriptGzipBytes = [...deliveryPhotoDeleteAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoViewerAdditionalStylesheets = stylesheets.filter((asset) =>
  deliveryPhotoViewerAssetNames.has(asset.asset) && !deliveryPhotoHistoryStylesheetAssets.has(asset.asset) && !photoMorphAssets.has(asset.asset));
const deliveryPhotoViewerAdditionalStylesheetRawBytes = deliveryPhotoViewerAdditionalStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const deliveryPhotoViewerAdditionalStylesheetGzipBytes = deliveryPhotoViewerAdditionalStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
// Phase 3B keeps the upload coordinator outside the existing
// workspace entry and loads image decoding/canvas encoding only after a picker
// returns a file. Account for both deferred layers without raising the Phase 3A
// workspace ceiling.
const deliveryPhotoUploadEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-upload-memory"));
const deliveryPhotoUploadAssetNames = new Set(deliveryPhotoUploadEntries.flatMap((entry) => entry.files));
const deliveryPhotoUploadJavascriptGzipBytes = [...deliveryPhotoUploadAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const deliveryPhotoPreparationEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/delivery-photo-preparation"));
const deliveryPhotoPreparationAssetNames = new Set(deliveryPhotoPreparationEntries.flatMap((entry) => entry.files));
const deliveryPhotoPreparationJavascriptGzipBytes = [...deliveryPhotoPreparationAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
// P0 adds separately deferred field-row, local-preview UI and durable worker.
// Give these capabilities explicit small envelopes and account for all assets.
// Workspace and legacy ceilings remain unchanged; capture and durability share 9KiB.
const deliveryPhotoFieldLayers = [
  // The native picker loads in parallel with outbox activation, before capture becomes available.
  { name: "native-picker", boundaries: ["delivery-photo-input-controller"], javascript: 2.5 * 1024, cssRaw: 0, cssGzip: 0 },
  { name: "customer-entry", boundaries: ["delivery-photo-customer-section"], javascript: 6 * 1024, cssRaw: 3 * 1024, cssGzip: 1024 },
  { name: "capture-entry", boundaries: ["delivery-photo-capture-entry"], javascript: 4 * 1024, cssRaw: 3 * 1024, cssGzip: 1024 },
  { name: "row", boundaries: ["delivery-photo-row"], javascript: 2 * 1024, cssRaw: 0, cssGzip: 0 },
  // Load editor styling when the user opens a list editor.
  { name: "editor", boundaries: ["delivery-photo-editor"], javascript: 4 * 1024, cssRaw: 3.5 * 1024, cssGzip: 1024 },
  { name: "preview", boundaries: ["delivery-photo-upload-panel"], javascript: 2 * 1024, cssRaw: 2 * 1024, cssGzip: 1024 },
  { name: "inspection", boundaries: ["delivery-photo-local-preview"], javascript: 2 * 1024, cssRaw: 1024, cssGzip: 512 },
  { name: "durability", boundaries: ["delivery-photo-outbox", "delivery-photo-outbox-lazy", "delivery-photo-outbox-worker"], javascript: 4 * 1024 - 128, cssRaw: 0, cssGzip: 0 },
  { name: "relay", boundaries: ["delivery-photo-create-repository"], javascript: 2 * 1024, cssRaw: 0, cssGzip: 0 },
  // Invoice preparation is independently loaded. Keep every existing envelope;
  // measure this new feature explicitly instead of charging it to legacy CSS.
  { name: "planning-entry", boundaries: ["planning-entry"], javascript: 1.5 * 1024, cssRaw: 1.5 * 1024, cssGzip: .75 * 1024 },
  { name: "invoice-planning", boundaries: ["delivery-planning-sheet"], javascript: 8 * 1024, cssRaw: 9 * 1024, cssGzip: 2.5 * 1024 },
  // Batch review loads only for unresolved rows; alias editing loads on disclosure.
  { name: "photo-batch", boundaries: ["photo-batch-review", "photo-alias-manager"], javascript: 4 * 1024, cssRaw: 3.5 * 1024, cssGzip: 1024 },
  { name: "photo-batch-preparation", boundaries: ["invoice-file"], javascript: 1024, cssRaw: 0, cssGzip: 0 },
  { name: "toolbar", boundaries: ["delivery-photo-toolbar"], javascript: 3 * 1024, cssRaw: 4 * 1024, cssGzip: 1.5 * 1024 },
].map((layer) => {
  const assets = [...new Set(dynamicEntries.filter((entry) => layer.boundaries.some((name) => entry.boundary.endsWith(`/${name}`)))
    .flatMap((entry) => entry.files))];
  const css = stylesheets.filter((asset) => assets.includes(asset.asset) && !deliveryPhotoAssetNames.has(asset.asset));
  return { ...layer, assets, measuredJavascript: assets.filter((asset) => asset.endsWith(".js")).map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0),
    measuredCssRaw: css.reduce((sum, asset) => sum + asset.rawBytes, 0), measuredCssGzip: css.reduce((sum, asset) => sum + asset.gzipBytes, 0) };
});
const deliveryPhotoFieldAssetNames = new Set(deliveryPhotoFieldLayers.flatMap((layer) => layer.assets));
const deliveryPhotoFieldStylesheets = stylesheets.filter((asset) => deliveryPhotoFieldAssetNames.has(asset.asset) && !deliveryPhotoAssetNames.has(asset.asset));
// Phase 40 moves the entire retired global admin layer into a scoped, lazy UI.
// Measure the dock, forms and dialogs together: webpack combines their modules.
// Employee/login boundaries must never acquire these styles.
const adminWorkspaceEntry = dynamicEntries.find((entry) => entry.boundary.endsWith("/admin-workspace"));
const adminInterfaceStylesheets = stylesheets.filter((asset) =>
  adminWorkspaceEntry?.files.includes(asset.asset)
  && readFileSync(join(nextRoot, asset.asset), "utf8").includes("--admin-workspace-ui"));
const adminInterfaceAssets = new Set(adminInterfaceStylesheets.map((asset) => asset.asset));
const adminInterfaceRawBytes = adminInterfaceStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const adminInterfaceGzipBytes = adminInterfaceStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const pinChangeEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/pin-change-dialog"));
const pinChangeAssets = new Set(pinChangeEntries.flatMap((entry) => entry.files));
const pinChangeStylesheets = stylesheets.filter((asset) => pinChangeAssets.has(asset.asset));
const pinChangeCssRawBytes = pinChangeStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const pinChangeCssGzipBytes = pinChangeStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const pinChangeJavascriptGzipBytes = [...pinChangeAssets].filter((asset) => asset.endsWith(".js")).map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
// Phase 45: inventory has a separate lazy boundary shared by staff and admin.
// Account for its new UI separately, never by relaxing existing app budgets.
const inventoryWorkspaceEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/inventory-workspace"));
const inventoryPhotoEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/inventory-photo-viewer"));
// One physical pan/zoom implementation is requested by the inventory viewer,
// saved delivery evidence, local outbox inspection and draft package photos. Keep all old envelopes;
// count the shared files once, including the outbox's shared preview stylesheet.
const inventoryPanZoomEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/photo-pan-zoom"));
const inventoryPanZoomAssets = new Set(inventoryPanZoomEntries.flatMap((entry) => entry.files));
const inventoryPanZoomStylesheets = stylesheets.filter((asset) => inventoryPanZoomAssets.has(asset.asset));
const inventoryPanZoomJavascriptGzipBytes = [...inventoryPanZoomAssets].filter((asset) => asset.endsWith(".js")).map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryPanZoomStylesheetRawBytes = inventoryPanZoomStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const inventoryPanZoomStylesheetGzipBytes = inventoryPanZoomStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const scanEntry = dynamicEntries.find(entry => entry.boundary.endsWith("/scan/registration"));
const regionEntry = dynamicEntries.find(entry => entry.boundary.endsWith("/region") && entry.boundary.includes("scan"));
const decoderEntry = dynamicEntries.find(entry => entry.boundary.endsWith("/camera-zxing"));
const lensEntry = dynamicEntries.find(entry => entry.boundary.endsWith("/camera-lens"));
const scanTools = [
  { name: "capture-focus", js: 1152, css: 0, gzipCss: 0 },
  { name: "live-focus-sample", js: 1536, css: 0, gzipCss: 0 },
  { name: "focus-guide", js: 2560, css: 400, gzipCss: 300 },
  // Only a live camera can request a product range. Its controls and graphics wait for the selection.
  { name: "live-target", js: 1440, css: 960, gzipCss: 512 },
  { name: "package-tracking", js: 1280, css: 0, gzipCss: 0 },
  { name: "live-read", js: 3072, css: 624, gzipCss: 352 },
  { name: "suggestions", js: 1216, css: 0, gzipCss: 0 },
  { name: "camera-options", js: 1152, css: 0, gzipCss: 0 },
  { name: "lens-details", js: 1280, css: 0, gzipCss: 0 },
  { name: "frozen-preview", js: 1400, css: 520, gzipCss: 320 },
  { name: "catalog-review", js: 1400, css: 0, gzipCss: 0 },
  { name: "internal-matches", js: 2240, css: 0, gzipCss: 0 },
].map(tool => ({ ...tool, entry: dynamicEntries.find(entry => entry.boundary.includes("scan") && entry.boundary.endsWith("/" + tool.name)) }));
const scanToolAssets = new Set(scanTools.flatMap(tool => tool.entry?.files ?? []));
const regionAssets = new Set(regionEntry?.files);
const regionStylesheets = stylesheets.filter(asset => regionAssets.has(asset.asset));
const lensAssets = new Set(lensEntry?.files);
const lensStylesheets = stylesheets.filter(asset => lensAssets.has(asset.asset));
const scanAssets = new Set(scanEntry?.files);
const scanStylesheets = stylesheets.filter(asset => scanAssets.has(asset.asset));
const jsGzip = files => (files ?? []).filter(file => file.endsWith(".js")).reduce((sum, file) => sum + sizeAsset(file).gzipBytes, 0);
const scanJavascriptGzipBytes = jsGzip(scanEntry?.files);
const regionJavascriptGzipBytes = jsGzip(regionEntry?.files);
const lensJavascriptGzipBytes = jsGzip(lensEntry?.files);
const lensStylesheetRawBytes = lensStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const lensStylesheetGzipBytes = lensStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const decoderJavascriptGzipBytes = jsGzip(decoderEntry?.files);
const inventoryManufacturerEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/inventory-manufacturer-picker"));
const inventoryManufacturerFieldEntries = dynamicEntries.filter((entry) => entry.boundary.endsWith("/inventory-manufacturer-field"));
const inventoryEntries = [...inventoryWorkspaceEntries, ...inventoryPhotoEntries];
const inventoryWorkspaceAssetNames = new Set(inventoryWorkspaceEntries.flatMap((entry) => entry.files));
const inventoryAssetNames = new Set(inventoryEntries.flatMap((entry) => entry.files));
const inventoryManufacturerAssetNames = new Set(inventoryManufacturerEntries.flatMap((entry) => entry.files));
const inventoryManufacturerFieldAssetNames = new Set(inventoryManufacturerFieldEntries.flatMap((entry) => entry.files));
// The workspace owns its form/detail styles; the lazy viewer can reuse those
// already-loaded styles. Its shared morph/gallery CSS is a separate existing
// envelope. Use file sets rather than sums of per-boundary lists (staff/admin
// and multiple viewers refer to the same physical files).
const inventoryStylesheets = stylesheets.filter((asset) => inventoryAssetNames.has(asset.asset) && !photoMorphAssets.has(asset.asset));
const inventoryManufacturerStylesheets = stylesheets.filter((asset) => inventoryManufacturerAssetNames.has(asset.asset));
const inventoryStylesheetRawBytes = inventoryStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const inventoryStylesheetGzipBytes = inventoryStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryJavascriptGzipBytes = [...inventoryAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryWorkspaceJavascriptGzipBytes = [...inventoryWorkspaceAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryViewerAdditionalAssets = [...inventoryAssetNames].filter((asset) => !inventoryWorkspaceAssetNames.has(asset)).map(sizeAsset);
const inventoryViewerJavascriptGzipBytes = inventoryViewerAdditionalAssets.filter((asset) => asset.asset.endsWith(".js"))
  .reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventorySharedPhotoStylesheets = photoMorphStylesheets.filter((asset) => inventoryAssetNames.has(asset.asset));
const inventorySharedPhotoStylesheetRawBytes = inventorySharedPhotoStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const inventorySharedPhotoStylesheetGzipBytes = inventorySharedPhotoStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryWithPhotoStylesheetRawBytes = inventoryStylesheetRawBytes + inventorySharedPhotoStylesheetRawBytes + inventoryPanZoomStylesheetRawBytes;
const inventoryWithPhotoStylesheetGzipBytes = inventoryStylesheetGzipBytes + inventorySharedPhotoStylesheetGzipBytes + inventoryPanZoomStylesheetGzipBytes;
const inventoryWithPhotoJavascriptGzipBytes = inventoryJavascriptGzipBytes + inventoryPanZoomJavascriptGzipBytes;
const inventoryManufacturerJavascriptGzipBytes = [...inventoryManufacturerAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryManufacturerFieldJavascriptGzipBytes = [...inventoryManufacturerFieldAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const inventoryManufacturerStylesheetRawBytes = inventoryManufacturerStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const inventoryManufacturerStylesheetGzipBytes = inventoryManufacturerStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
// The renewed login owns one stylesheet loaded with the existing auth boundary.
// Keep the initial and authenticated-workspace envelopes unchanged.
const loginEntry = dynamicEntries.find((entry) => entry.boundary.endsWith("/auth-application"));
const loginJavascriptGzipBytes = (loginEntry?.files ?? []).filter((asset) => asset.endsWith(".js"))
  .reduce((total, asset) => total + sizeAsset(asset).gzipBytes, 0);
const loginStylesheets = stylesheets.filter((asset) => loginEntry?.files.includes(asset.asset)
  && readFileSync(join(nextRoot, asset.asset), "utf8").includes(".login-motion__stage"));
const loginStylesheetAssets = new Set(loginStylesheets.map((asset) => asset.asset));
const loginCssRawBytes = loginStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const loginCssGzipBytes = loginStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const legacyStylesheets = stylesheets.filter((asset) => !noticeAssets.has(asset.asset) && !galleryAssets.includes(asset.asset) && !loginStylesheetAssets.has(asset.asset) && !customerAssetNames.has(asset.asset) && !deliveryPhotoAssetNames.has(asset.asset) && !deliveryPhotoFieldAssetNames.has(asset.asset) && !deliveryPhotoHistoryStylesheetAssets.has(asset.asset) && !deliveryPhotoHistoryDatesStylesheetAssets.has(asset.asset) && !adminInterfaceAssets.has(asset.asset) && !pinChangeAssets.has(asset.asset) && !photoMorphAssets.has(asset.asset) && !scanAssets.has(asset.asset) && !scanToolAssets.has(asset.asset) && !lensAssets.has(asset.asset) && !regionAssets.has(asset.asset) && !inventoryAssetNames.has(asset.asset) && !inventoryManufacturerAssetNames.has(asset.asset) && !inventoryPanZoomAssets.has(asset.asset));
const legacyStylesheetRawBytes = legacyStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const legacyStylesheetGzipBytes = legacyStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const customerStylesheetRawBytes = customerStylesheets.reduce((sum, asset) => sum + asset.rawBytes, 0);
const customerStylesheetGzipBytes = customerStylesheets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const customerJavascriptGzipBytes = [...customerAssetNames].filter((asset) => asset.endsWith(".js"))
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const initialStylesheets = new Set(readInitialHtmlAssets("css"));
const initialCss = [...initialStylesheets].map(sizeAsset);
const initialStylesheetRawBytes = initialCss.reduce((sum, asset) => sum + asset.rawBytes, 0);
const initialStylesheetGzipBytes = initialCss.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const workspaceStylesheets = stylesheets.filter((asset) =>
  readFileSync(join(nextRoot, asset.asset), "utf8").includes(".workspace-navigation"));
assertBudget(workspaceStylesheets.length > 0, "authenticated workspace CSS must be present");
for (const asset of workspaceStylesheets) {
  assertBudget(!initialStylesheets.has(asset.asset), "workspace CSS must wait for the authenticated shell");
}
assertBudget(initialStylesheetRawBytes <= 32 * 1024, `initial CSS raw ${initialStylesheetRawBytes}B exceeds 32KiB`);
assertBudget(initialStylesheetGzipBytes <= 8 * 1024, `initial CSS gzip ${initialStylesheetGzipBytes}B exceeds 8KiB`);
// Check the entire auth boundary so a transitive Firestore import cannot move
// the database SDK back onto the anonymous user's critical path unnoticed.
assertBudget(loginJavascriptGzipBytes > 0 && loginJavascriptGzipBytes <= 100 * 1024,
  `login JavaScript gzip ${loginJavascriptGzipBytes}B must fit within 100KiB`);
assertBudget(loginStylesheets.length === 1, "login must retain one isolated stylesheet");
assertBudget(loginCssRawBytes <= 16 * 1024 && loginCssGzipBytes <= 4 * 1024, "login CSS exceeds its 16KiB raw / 4KiB gzip envelope");
for (const asset of loginStylesheets) {
  assertBudget(!initialStylesheets.has(asset.asset), "login decoration must wait for the auth application");
  assertBudget(readFileSync(join(projectRoot, "public/sw.js"), "utf8").includes(asset.asset), "login CSS must remain precached");
}
const legacyDynamicAssets = new Set(dynamicEntries.filter((entry) => !customerEntries.includes(entry)).flatMap((entry) => entry.files));
assertBudget(inventoryWorkspaceEntries.length === 2 && inventoryPhotoEntries.length === 1,
  "inventory must retain two staff/admin workspace entries and one deferred photo viewer");
assertBudget(inventoryManufacturerEntries.length === 1, "inventory manufacturer picker must retain one deferred boundary");
assertBudget(inventoryManufacturerFieldEntries.length === 1, "inventory manufacturer trigger must retain one deferred boundary");
assertBudget(deliveryPhotoEntries.length === 1, "delivery photo workspace must retain one deferred boundary");
assertBudget(deliveryPhotoStylesheets.length === 1, "delivery photo workspace must retain one isolated stylesheet");
assertBudget(deliveryPhotoHistoryEntries.length === 1, "delivery photo history must retain one event-loaded boundary");
assertBudget(deliveryPhotoHistoryDatesEntries.length === 1, "delivery photo date filtering must retain one nested event-loaded boundary");
assertBudget(deliveryPhotoViewerEntries.length === 1, "delivery photo viewer must retain one nested event-loaded boundary");
assertBudget(deliveryPhotoDeleteEntries.length === 1, "delivery photo delete must retain one nested event-loaded boundary");
assertBudget(deliveryPhotoHistoryStylesheets.length === 1, "delivery photo history and viewer must retain one isolated stylesheet");
assertBudget(deliveryPhotoHistoryDatesStylesheets.length === 1, "delivery photo dates must retain one isolated stylesheet");
for (const asset of deliveryPhotoHistoryDatesAssetNames) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `delivery photo dates asset ${asset} must stay event-loaded`);
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => deliveryPhotoHistoryDatesEntries.includes(entry)),
    `delivery photo dates asset ${asset} must not load with unrelated work modes`);
}
assertBudget(deliveryPhotoViewerAdditionalStylesheets.length === 0, "delivery photo viewer must reuse history and photo-morph CSS without another stylesheet");
assertBudget(deliveryPhotoUploadEntries.length === 1, "delivery photo upload memory must retain one workspace runtime boundary");
assertBudget(deliveryPhotoPreparationEntries.length === 2, "delivery photo preparation must retain picker and coordinator event boundaries");
for (const asset of deliveryPhotoAssetNames) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `delivery photo asset ${asset} must stay deferred`);
}
for (const asset of deliveryPhotoExclusiveAssetNames) {
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => deliveryPhotoEntries.includes(entry)
    || asset.endsWith(".css") && entry.boundary.endsWith("/delivery-photo-row")),
    `delivery photo asset ${asset} must not load with unrelated work modes`);
}
for (const [label, assets, owners] of [
  ["history", deliveryPhotoHistoryAssetNames, [...deliveryPhotoHistoryEntries, ...deliveryPhotoViewerEntries]],
  ["viewer", deliveryPhotoViewerAssetNames, deliveryPhotoViewerEntries],
  ["delete", deliveryPhotoDeleteAssetNames, deliveryPhotoDeleteEntries],
]) {
  for (const asset of assets) {
    assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `delivery photo ${label} asset ${asset} must stay event-loaded`);
    if (photoMorphAssets.has(asset) || deliveryPhotoHistoryStylesheetAssets.has(asset)) continue;
    assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => owners.includes(entry)),
      `delivery photo ${label} asset ${asset} must not load with unrelated work modes`);
  }
}
for (const [label, assets, owners] of [
  ["upload runtime", deliveryPhotoUploadAssetNames, deliveryPhotoUploadEntries],
  ["image preparation", deliveryPhotoPreparationAssetNames, deliveryPhotoPreparationEntries],
]) {
  for (const asset of assets) {
    assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `delivery photo ${label} asset ${asset} must stay deferred`);
    assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => owners.includes(entry)),
      `delivery photo ${label} asset ${asset} must not load with unrelated work modes`);
  }
}
assertBudget(scanEntry && decoderEntry && scanStylesheets.length > 0, "scan view and barcode fallback must retain their own deferred entries");
for (const asset of [...scanAssets, ...decoderEntry.files]) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset) && !inventoryWorkspaceAssetNames.has(asset),
    "the scan UI and decoder must load after the inventory workspace");
}
assertBudget(decoderEntry.files.every(file => !scanAssets.has(file)), "barcode fallback must load only after capture");
for (const tool of scanTools) {
  assertBudget(tool.entry && tool.entry.files.every(file => !initialAssets.has(file) && !initialStylesheets.has(file)
    && !scanAssets.has(file) && !inventoryWorkspaceAssetNames.has(file)
    && dynamicEntries.filter(entry => entry.files.includes(file)).every(entry => entry === tool.entry)),
    `scan tool ${tool.name} must stay exclusive to its deferred entry`);
  const css = stylesheets.filter(asset => tool.entry.files.includes(asset.asset));
  assertBudget(jsGzip(tool.entry.files) <= tool.js && css.reduce((n, f) => n + f.rawBytes, 0) <= tool.css
    && css.reduce((n, f) => n + f.gzipBytes, 0) <= tool.gzipCss, `scan tool ${tool.name} exceeds its separate budget`);
}
// Gesture audio, the hold shutter and visual candidates load only on opening the scanner.
// Lens controls load only for a live track. A permission failure or an album photo does not need them.
assertBudget(lensEntry && lensStylesheets.length > 0 && lensEntry.files.every(file =>
  !initialAssets.has(file) && !initialStylesheets.has(file) && !inventoryWorkspaceAssetNames.has(file) && !scanAssets.has(file)
  && dynamicEntries.filter(entry => entry.files.includes(file)).every(entry => entry === lensEntry)), "live lens controls must stay exclusive to the camera track");
const liveLensBudget = 2.75 * 1024;
assertBudget(lensJavascriptGzipBytes <= liveLensBudget && lensStylesheetRawBytes <= 2 * 1024 && lensStylesheetGzipBytes <= 768,
  `live lens controls exceed their budget: JS ${lensJavascriptGzipBytes}B gzip, CSS ${lensStylesheetRawBytes}B raw / ${lensStylesheetGzipBytes}B gzip`);
assertBudget(regionEntry && regionEntry.files.every(file => !scanAssets.has(file) && !initialAssets.has(file) && !initialStylesheets.has(file)
  && dynamicEntries.filter(entry => entry.files.includes(file)).every(entry => entry === regionEntry)), "field region picker must remain deferred");
assertBudget(regionStylesheets.length > 0 && regionStylesheets.reduce((sum, file) => sum + file.rawBytes, 0) <= 1024
  && regionStylesheets.reduce((sum, file) => sum + file.gzipBytes, 0) <= 512, "region picker CSS exceeds its separate budget");
const reviewRegionBudget = 2.375 * 1024;
assertBudget(regionJavascriptGzipBytes <= reviewRegionBudget, `region picker ${regionJavascriptGzipBytes}B gzip exceeds its budget`);
// Target selection and the barcode decoder both stay out of the inventory list and initial app.
const scanBudget = 22 * 1024;
assertBudget(scanJavascriptGzipBytes <= scanBudget && decoderJavascriptGzipBytes <= 16 * 1024, `scan ${scanJavascriptGzipBytes}B / decoder ${decoderJavascriptGzipBytes}B gzip exceeded the deferred scan budget`);
assertBudget(scanStylesheets.reduce((n, file) => n + file.rawBytes, 0) <= 9.75 * 1024
  && scanStylesheets.reduce((n, file) => n + file.gzipBytes, 0) <= 2.875 * 1024, `scan CSS ${scanStylesheets.reduce((n, f) => n + f.rawBytes, 0)}B raw / ${scanStylesheets.reduce((n, f) => n + f.gzipBytes, 0)}B gzip exceeded its budget`);
for (const asset of inventoryManufacturerFieldAssetNames) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `manufacturer trigger asset ${asset} must stay deferred`);
}
for (const asset of inventoryManufacturerAssetNames) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `manufacturer picker asset ${asset} must stay deferred`);
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => inventoryManufacturerEntries.includes(entry)),
    `manufacturer picker asset ${asset} must not merge into the inventory base or unrelated modes`);
}
for (const asset of inventoryStylesheets) {
  assertBudget(!initialStylesheets.has(asset.asset), "inventory CSS must not load on the login page");
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset.asset)).every((entry) => inventoryEntries.includes(entry)),
    "inventory CSS must not load with unrelated work modes");
}
for (const asset of inventoryAssetNames) {
  if (photoMorphAssets.has(asset)) continue;
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `inventory asset ${asset} must not load on the login page`);
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => inventoryEntries.includes(entry)),
    `inventory asset ${asset} must not leak into unrelated work modes`);
}
assertBudget(inventoryPanZoomEntries.length === 4 && inventoryPanZoomStylesheets.length === 1, "shared pan/zoom must retain its four photo-only callers and one isolated stylesheet");
for (const entry of inventoryPanZoomEntries) assertBudget(entry.files.length === inventoryPanZoomAssets.size && entry.files.every((asset) => inventoryPanZoomAssets.has(asset)), "all photo viewers must share the same physical pan/zoom assets");
for (const asset of inventoryPanZoomAssets) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset) && !inventoryAssetNames.has(asset), `pan/zoom asset ${asset} must wait until the photo dialog opens`);
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => inventoryPanZoomEntries.includes(entry)), `pan/zoom asset ${asset} must not leak into other screens`);
}
assertBudget(noticeEntries.length === 1 && noticeStylesheets.length === 1 && noticeJavascriptGzipBytes > 0, "inventory notices must retain a separate controls boundary");
assertBudget(noticeJavascriptGzipBytes <= 4 * 1024 && noticeStylesheetGzipBytes <= 1.5 * 1024, "notice controls exceed their deferred JS or CSS envelope");
for (const asset of noticeAssets) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset) &&
    dynamicEntries.filter(entry => entry.files.includes(asset)).every(entry => noticeEntries.includes(entry)), "notice controls must stay separate from the app shell and work modes");
}
for (const asset of stylesheets.filter((item) => !noticeStylesheets.includes(item) && !inventoryStylesheets.includes(item) && !inventoryManufacturerStylesheets.includes(item) && !inventoryPanZoomStylesheets.includes(item))) {
  assertBudget(!/\.inventory(?:-[\w-]+)?_[\w-]+__/u.test(readFileSync(join(nextRoot, asset.asset), "utf8")),
    `inventory scoped CSS must not be merged into unrelated/shared asset ${asset.asset}`);
}
assertBudget(photoViewerEntries.length === 4 && photoViewerNames.every((name) => photoViewerEntries.filter((entry) => entry.boundary.endsWith(`/${name}`)).length === 1),
  "photo UI must have exactly one customer, school, inventory and delivery viewer boundary");
assertBudget(photoMorphStylesheets.length === 1, "photo transition must retain one small shared CSS module");
for (const asset of photoMorphStylesheets) {
  assertBudget(!initialStylesheets.has(asset.asset), "photo transition CSS must not load on the login page");
  const owners = dynamicEntries.filter((entry) => entry.files.includes(asset.asset));
  assertBudget(owners.length === 4 && photoViewerEntries.every((entry) => owners.includes(entry)),
    "photo transition CSS must load only with the four approved photo viewers");
}
const stylesheetPartitions = [...loginStylesheets, ...legacyStylesheets, ...customerStylesheets, ...deliveryPhotoStylesheets, ...deliveryPhotoFieldStylesheets, ...galleryStylesheets, ...noticeStylesheets, ...deliveryPhotoHistoryStylesheets, ...deliveryPhotoHistoryDatesStylesheets, ...adminInterfaceStylesheets, ...pinChangeStylesheets, ...photoMorphStylesheets, ...inventoryStylesheets, ...inventoryManufacturerStylesheets, ...inventoryPanZoomStylesheets, ...scanStylesheets, ...lensStylesheets, ...regionStylesheets, ...stylesheets.filter(asset => scanToolAssets.has(asset.asset))];
assertBudget(stylesheetPartitions.length === stylesheets.length && new Set(stylesheetPartitions.map((asset) => asset.asset)).size === stylesheets.length,
  "every stylesheet must be accounted for exactly once across feature and shared budgets");
assertBudget(adminInterfaceStylesheets.length === 1, "admin interface must retain its isolated CSS module");
for (const asset of adminInterfaceStylesheets) {
  assertBudget(!initialStylesheets.has(asset.asset), "admin interface CSS must not load on the login page");
  assertBudget(!dynamicEntries.some((entry) => entry !== adminWorkspaceEntry && entry.files.includes(asset.asset)),
    "admin interface CSS must not load with unrelated employee features");
}
for (const name of customerBoundaries) {
  assertBudget(customerEntries.some((entry) => entry.boundary.endsWith(`/${name}`)), `missing isolated dynamic customer boundary: ${name}`);
}
assertBudget(customerStylesheets.length >= 2, "customer UI and map styles must remain separately deferred");
for (const asset of customerStylesheets) {
  assertBudget(!initialStylesheets.has(asset.asset), `customer CSS ${asset.asset} must not load with initial HTML`);
  assertBudget(!legacyDynamicAssets.has(asset.asset), `customer CSS ${asset.asset} must not be charged to unrelated features`);
}
const salesWorkspaceEntry = dynamicEntries.find((entry) =>
  /app-shell[\\/]app-shell\.tsx -> .*sales-workspace$/u.test(entry.boundary));
if (!salesWorkspaceEntry) throw new Error("Missing sales workspace entry for bundle measurement.");
const salesWorkspaceGzipBytes = salesWorkspaceEntry.files
  .map(sizeAsset).reduce((sum, asset) => sum + asset.gzipBytes, 0);
const largestJavascriptGzipBytes = Math.max(
  ...initial.map((asset) => asset.gzipBytes),
  ...dynamicAssets.filter((asset) => asset.asset.endsWith(".js")).map((asset) => asset.gzipBytes),
);

const requiredBoundaries = [
  "auth-application",
  "app-shell",
  "school-search",
  "school-detail",
  "school-photo-gallery",
  "sales-workspace",
  "sales-history-timeline",
  "sales-route-planner",
  "sales-claim-picker",
];
for (const boundary of requiredBoundaries) {
  assertBudget(
    dynamicEntries.some((entry) => entry.boundary.includes(boundary)),
    `missing dynamic boundary: ${boundary}`,
  );
}
const serviceWorker = readFileSync(join(projectRoot, "public/sw.js"), "utf8");
assertBudget(galleryStylesheets.length === 1 && galleryAssets.some((asset) => asset.endsWith(".js")), "the two-day gallery must have its own JS and CSS");
assertBudget(galleryAssets.every((asset) => !initialAssets.has(asset) && !initialStylesheets.has(asset) && !serviceWorker.includes(asset)),
  "gallery-only assets must wait for the gallery button, including on PWA installation");
assertBudget(galleryJavascriptGzipBytes <= 9 * 1024 && galleryStylesheetGzipBytes <= 2.5 * 1024, "the on-demand gallery exceeds its JS or CSS budget");
assertBudget(pinChangeEntries.length === 1 && pinChangeStylesheets.length === 1, "PIN change must retain one event-loaded boundary and stylesheet");
assertBudget(pinChangeCssRawBytes <= 1280 && pinChangeCssGzipBytes <= 640 && pinChangeJavascriptGzipBytes <= 2304, "PIN change exceeds its isolated account-settings budget");
for (const asset of pinChangeAssets) {
  assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), "PIN change must not load on app entry");
  assertBudget(dynamicEntries.filter((entry) => entry.files.includes(asset)).every((entry) => pinChangeEntries.includes(entry)), "PIN change assets must load only when its form opens");
  assertBudget(serviceWorker.includes(asset), "PIN change assets must remain precached");
}
for (const layer of deliveryPhotoFieldLayers) {
  assertBudget(layer.assets.length > 0 && layer.boundaries.every((name) => dynamicEntries.some((entry) => entry.boundary.endsWith(`/${name}`))), `missing delivery photo ${layer.name} boundary`);
  assertBudget(layer.measuredJavascript <= layer.javascript, `delivery photo ${layer.name} JavaScript gzip ${layer.measuredJavascript}B exceeds ${layer.javascript}B`);
  assertBudget(layer.measuredCssRaw <= layer.cssRaw && layer.measuredCssGzip <= layer.cssGzip, `delivery photo ${layer.name} CSS exceeds its own envelope`);
  for (const asset of layer.assets) {
    assertBudget(!initialAssets.has(asset) && !initialStylesheets.has(asset), `delivery photo ${layer.name} asset must stay deferred`);
    assertBudget(serviceWorker.includes(asset), `delivery photo ${layer.name} asset must remain precached`);
  }
}
for (const tool of ["sales-route-planner", "sales-claim-picker", "admin-workspace", ...customerBoundaries, "delivery-photo-workspace", "delivery-photo-history", "delivery-photo-history-dates", "delivery-photo-viewer", "delivery-photo-upload-memory", "delivery-photo-preparation", "inventory-workspace", "inventory-photo-viewer", "photo-pan-zoom"]) {
  const entry = dynamicEntries.find(({ boundary }) => boundary.endsWith(tool));
  assertBudget(entry?.files.every((asset) => serviceWorker.includes(asset)),
    `deferred ${tool} assets must remain in the PWA precache`);
}

assertBudget(initialRawBytes <= 520 * 1024, `initial JavaScript raw ${initialRawBytes}B exceeds 520KiB`);
assertBudget(initialGzipBytes <= 160 * 1024, `initial JavaScript gzip ${initialGzipBytes}B exceeds 160KiB`);
assertBudget(largestJavascriptGzipBytes <= 90 * 1024, `largest JavaScript chunk gzip ${largestJavascriptGzipBytes}B exceeds 90KiB`);
// Keep retired design layers out of the shipped payload (phase 31 baseline:
// 297,293B raw / 55,570B gzip before cleanup). Existing CSS retains exactly its
// phase-31 limits; the new, exclusively deferred customer feature has its own
// measured envelope. Phase 34 replaces the detail view and adds employee editing
// with explicit pin/address confirmation: measured 29,617B raw / 6,588B gzip CSS
// and 21,478B gzip JS before final contact-disclosure polish. Retired home/detail
// CSS was removed. Initial and legacy limits remain unchanged; only this deferred
// feature receives a bounded allowance for the added UI and safety behavior.
// Phase 35 adds private photo preview/picker + safe upload lifecycle and the
// compact card treatment. Measured 35,759B raw / 7,860B gzip customer CSS and
// 26,889B gzip deferred customer JS. The added allowance stays in this isolated
// feature; initial, school/sales and shared stylesheet budgets are unchanged.
// Phase 37 adds the district/dong directory, separately loaded private photo
// viewer, camera/album controls and region lookup/retry behavior. Measured
// 47,069B raw / 9,483B gzip CSS and 32,001B gzip JS across these customer-only
// boundaries. Keep initial/legacy budgets unchanged and a narrow feature margin.
// Phase 38 shares one photo preparation between preview/save, protects native
// album reads and compacts the search header. Measured 48,640B raw / 9,727B gzip
// CSS and 33,090B gzip JS after AVIF brand validation, without a new dependency.
// Only the deferred
// customer envelope grows; initial and existing school/sales limits stay fixed.
assertBudget(legacyStylesheetRawBytes <= 235 * 1024, `legacy CSS raw ${legacyStylesheetRawBytes}B exceeds 235KiB`);
assertBudget(legacyStylesheetGzipBytes <= 44.5 * 1024, `legacy CSS gzip ${legacyStylesheetGzipBytes}B exceeds 44.5KiB`);
assertBudget(adminInterfaceRawBytes <= 64 * 1024, `admin interface CSS raw ${adminInterfaceRawBytes}B exceeds 64KiB`);
assertBudget(adminInterfaceGzipBytes <= 10 * 1024, `admin interface CSS gzip ${adminInterfaceGzipBytes}B exceeds 10KiB`);
assertBudget(photoMorphRawBytes <= 6.75 * 1024, `deferred photo UI CSS raw ${photoMorphRawBytes}B exceeds 6.75KiB`);
assertBudget(photoMorphGzipBytes <= 1.9375 * 1024, `deferred photo UI CSS gzip ${photoMorphGzipBytes}B exceeds 1.9375KiB`);
assertBudget(legacyStylesheetRawBytes + photoMorphRawBytes <= (235 + 3.5) * 1024, "combined school/shared CSS raw must retain the pre-redesign envelope");
// Phase 46 adds the accessible four-mode picker beside the brand. After
// removing superseded mode-control rules and shortening scoped selectors,
// allocate only 512B for its net shared CSS growth. Individual legacy/photo,
// initial JS and unrelated feature limits remain unchanged.
assertBudget(legacyStylesheetGzipBytes + photoMorphGzipBytes <= (44.5 + 1.625) * 1024, "combined school/shared CSS gzip exceeds the mode-picker envelope");
assertBudget(customerStylesheetRawBytes <= 48 * 1024, `customer CSS raw ${customerStylesheetRawBytes}B exceeds 48KiB`);
assertBudget(customerStylesheetGzipBytes <= 9.75 * 1024, `customer CSS gzip ${customerStylesheetGzipBytes}B exceeds 9.75KiB`);
// Phase 41 adds cancellable WAAPI geometry and photo/dialog lifecycle handling.
// Measured 34,663B gzip; retain a narrow margin without raising initial JS limits.
// Phase 47: abortable album reads, incomplete-read fallback and a guarded
// document-picker recovery add shared photo reliability code. Measured 35,876B
// gzip in deferred customer boundaries. Allocate 1KiB, with no new dependency
// and no change to initial JS, school/sales, CSS or inventory budgets.
// P2-B adds the memory-only revalidation coordinator and freshness state to the
// existing customer boundary. Measured 36,705B gzip; add only 512B while the
// initial, inventory, school/sales and stylesheet budgets remain unchanged.
// Invoice planning reuses the customer schema/search boundary. The new split
// measures 36,939B (+75B over its previous envelope); allocate 128B here only.
// Displayed-address directions add an authenticated lookup and guarded popup lifecycle.
// Lookup code loads on click; the customer boundary measures 37,373B (+434B).
// Allow 512B more here, preserving the existing delivery-photo and initial JS caps.
assertBudget(customerJavascriptGzipBytes <= 36 * 1024 + 640, `deferred customer JavaScript gzip ${customerJavascriptGzipBytes}B exceeds 36KiB + 640B`);
assertBudget(deliveryPhotoStylesheetRawBytes <= 6 * 1024, `delivery photo CSS raw ${deliveryPhotoStylesheetRawBytes}B exceeds 6KiB`);
assertBudget(deliveryPhotoStylesheetGzipBytes <= 2 * 1024, `delivery photo CSS gzip ${deliveryPhotoStylesheetGzipBytes}B exceeds 2KiB`);
// Only the planning entry and session/date-bound mount live in this workspace.
// Its new measured 10,450B receives 256B; the planning UI has separate caps.
assertBudget(deliveryPhotoJavascriptGzipBytes <= 10 * 1024 + 256, `delivery photo JavaScript gzip ${deliveryPhotoJavascriptGzipBytes}B exceeds 10KiB + 256B`);
assertBudget(deliveryPhotoHistoryStylesheetRawBytes <= 5.5 * 1024, `delivery photo history/viewer CSS raw ${deliveryPhotoHistoryStylesheetRawBytes}B exceeds 5.5KiB`);
assertBudget(deliveryPhotoHistoryStylesheetGzipBytes <= 1.75 * 1024, `delivery photo history/viewer CSS gzip ${deliveryPhotoHistoryStylesheetGzipBytes}B exceeds 1.75KiB`);
assertBudget(deliveryPhotoHistoryJavascriptGzipBytes <= 3.5 * 1024, `delivery photo history JavaScript gzip ${deliveryPhotoHistoryJavascriptGzipBytes}B exceeds 3.5KiB`);
assertBudget(deliveryPhotoHistoryDatesStylesheetRawBytes <= 1024, `delivery photo dates CSS raw ${deliveryPhotoHistoryDatesStylesheetRawBytes}B exceeds 1KiB`);
assertBudget(deliveryPhotoHistoryDatesStylesheetGzipBytes <= 512, `delivery photo dates CSS gzip ${deliveryPhotoHistoryDatesStylesheetGzipBytes}B exceeds 512B`);
assertBudget(deliveryPhotoHistoryDatesJavascriptGzipBytes <= 2.25 * 1024, `delivery photo dates JavaScript gzip ${deliveryPhotoHistoryDatesJavascriptGzipBytes}B exceeds 2.25KiB`);
assertBudget(deliveryPhotoViewerJavascriptGzipBytes <= 3 * 1024, `delivery photo viewer JavaScript gzip ${deliveryPhotoViewerJavascriptGzipBytes}B exceeds 3KiB`);
assertBudget(deliveryPhotoDeleteJavascriptGzipBytes <= 1.75 * 1024, `delivery photo delete JavaScript gzip ${deliveryPhotoDeleteJavascriptGzipBytes}B exceeds 1.75KiB`);
// Source-first persistence and the immutable outbox retain their combined 9KiB
// envelope. Transfer 128B from durability to the capture/retry coordinator.
assertBudget(deliveryPhotoUploadJavascriptGzipBytes <= 5 * 1024 + 128, `delivery photo upload runtime JavaScript gzip ${deliveryPhotoUploadJavascriptGzipBytes}B exceeds 5KiB + 128B`);
assertBudget(deliveryPhotoPreparationJavascriptGzipBytes <= 3 * 1024, `delivery photo image preparation JavaScript gzip ${deliveryPhotoPreparationJavascriptGzipBytes}B exceeds 3KiB`);
assertBudget(salesWorkspaceGzipBytes <= 14 * 1024, `sales workspace gzip ${salesWorkspaceGzipBytes}B exceeds 14KiB`);
// Phase 49: personal accessible count toggle, guarded More actions, read-only
// lot confirmations and two-state expiry entry. Retired and overwritten CSS
// was removed first. Measured inventory-only CSS 28,656B raw / 6,480B gzip;
// allocate a narrow 28.5KiB / 6.5KiB feature envelope. The shared photo CSS
// remains 6,711/1,928B and JS stays within its unchanged 24KiB budget. Initial,
// school/sales/customer/admin assets and all isolation checks remain unchanged.
// P2-B's coordinator and freshness state measure 25,028B gzip. Give this lazy
// boundary a 1KiB allowance without changing any initial or unrelated budget.
// Box entry adds a responsive three-field calculator, packaging input and live
// total, inset units and keyboard focus frames. Final measured CSS is
// 30,878B raw / 7,050B gzip. Allocate 2KiB raw / 512B gzip to this deferred
// feature only; initial assets and every JS limit stay fixed.
assertBudget(inventoryStylesheetRawBytes <= 30.5 * 1024, `inventory CSS raw ${inventoryStylesheetRawBytes}B exceeds 30.5KiB`);
assertBudget(inventoryStylesheetGzipBytes <= 7 * 1024, `inventory CSS gzip ${inventoryStylesheetGzipBytes}B exceeds 7KiB`);
// Retained-DOM groups, memoized list and reorder-safe focus restoration:
// 25,861B gzip vs the previous 25,563B (+298B). Allocate 384B over 25KiB;
// initial assets, CSS, other features and the
// complete inventory/photo 31KiB envelope below remain unchanged.
// The direct/scan choice and draft handoff measured 26,064 B gzip. Allocate
// 128 B to the existing inventory boundary. Scan UI and decoder have separate
// event-loaded budgets above, and the complete inventory/photo limit applies below.
// Priming audio in the opening tap and resolving the staff default measured 26,196 B.
// The location management form loads only when an operator opens settings.
assertBudget(inventoryJavascriptGzipBytes <= 25.75 * 1024, `inventory JavaScript gzip ${inventoryJavascriptGzipBytes}B exceeds 25.75KiB`);
assertBudget(inventoryViewerJavascriptGzipBytes <= 2.25 * 1024, `inventory photo viewer JavaScript gzip ${inventoryViewerJavascriptGzipBytes}B exceeds 2.25KiB`);
assertBudget(inventoryPanZoomJavascriptGzipBytes <= 6 * 1024, `inventory pan/zoom JavaScript gzip ${inventoryPanZoomJavascriptGzipBytes}B exceeds 6KiB`);
assertBudget(inventoryPanZoomStylesheetRawBytes <= 2 * 1024 && inventoryPanZoomStylesheetGzipBytes <= .75 * 1024, "inventory pan/zoom CSS exceeds its 2KiB raw / .75KiB gzip allowance");
assertBudget(inventoryWithPhotoJavascriptGzipBytes <= 31 * 1024, "complete inventory and photo flow exceeds 31KiB gzip");

const report = {
  generatedAt: new Date().toISOString(),
  budgets: {
    initialRawBytes: 520 * 1024,
    initialGzipBytes: 160 * 1024,
    largestJavascriptGzipBytes: 90 * 1024,
    loginJavascriptGzipBytes: 100 * 1024,
    loginCssRawBytes: 16 * 1024,
    loginCssGzipBytes: 4 * 1024,
    initialStylesheetRawBytes: 32 * 1024,
    initialStylesheetGzipBytes: 8 * 1024,
    legacyStylesheetRawBytes: 235 * 1024,
    legacyStylesheetGzipBytes: 44.5 * 1024,
    adminInterfaceRawBytes: 64 * 1024,
    adminInterfaceGzipBytes: 10 * 1024,
    pinChangeCssRawBytes: 1280,
    pinChangeCssGzipBytes: 640,
    pinChangeJavascriptGzipBytes: 2304,
    photoMorphRawBytes: 6.75 * 1024,
    photoMorphGzipBytes: 1.9375 * 1024,
    combinedSchoolStylesheetRawBytes: (235 + 3.5) * 1024,
    combinedSchoolStylesheetGzipBytes: (44.5 + 1.625) * 1024,
    customerStylesheetRawBytes: 48 * 1024,
    customerStylesheetGzipBytes: 9.75 * 1024,
    customerJavascriptGzipBytes: 36 * 1024 + 640,
    deliveryPhotoStylesheetRawBytes: 6 * 1024,
    deliveryPhotoStylesheetGzipBytes: 2 * 1024,
    deliveryPhotoJavascriptGzipBytes: 10 * 1024 + 256,
    galleryJavascriptGzipBytes: 9 * 1024,
    galleryStylesheetGzipBytes: 2.5 * 1024,
    noticeJavascriptGzipBytes: 4 * 1024,
    noticeStylesheetGzipBytes: 1.5 * 1024,
    deliveryPhotoHistoryStylesheetRawBytes: 5.5 * 1024,
    deliveryPhotoHistoryStylesheetGzipBytes: 1.75 * 1024,
    deliveryPhotoHistoryJavascriptGzipBytes: 3.5 * 1024,
    deliveryPhotoHistoryDatesStylesheetRawBytes: 1024,
    deliveryPhotoHistoryDatesStylesheetGzipBytes: 512,
    deliveryPhotoHistoryDatesJavascriptGzipBytes: 2.25 * 1024,
    deliveryPhotoViewerJavascriptGzipBytes: 3 * 1024,
    deliveryPhotoDeleteJavascriptGzipBytes: 1.75 * 1024,
    deliveryPhotoUploadJavascriptGzipBytes: 5 * 1024,
    deliveryPhotoPreparationJavascriptGzipBytes: 3 * 1024,
    salesWorkspaceGzipBytes: 14 * 1024,
    inventoryStylesheetRawBytes: 30.5 * 1024,
    inventoryStylesheetGzipBytes: 7 * 1024,
    inventoryJavascriptGzipBytes: 25.75 * 1024,
    scanJavascriptGzipBytes: scanBudget,
    lensJavascriptGzipBytes: liveLensBudget,
    lensStylesheetRawBytes: 2 * 1024,
    lensStylesheetGzipBytes: 768,
    regionJavascriptGzipBytes: reviewRegionBudget,
    decoderJavascriptGzipBytes: 16 * 1024,
    inventoryViewerJavascriptGzipBytes: 2.25 * 1024,
  },
  measurements: {
    initialAssetCount: initial.length,
    initialRawBytes,
    initialGzipBytes,
    largestJavascriptGzipBytes,
    loginJavascriptGzipBytes,
    loginCssRawBytes,
    loginCssGzipBytes,
    initialStylesheetRawBytes,
    initialStylesheetGzipBytes,
    dynamicBoundaryCount: dynamicEntries.length,
    noticeJavascriptGzipBytes,
    noticeStylesheetGzipBytes,
    dynamicAssetCount: dynamicAssets.length,
    stylesheetRawBytes,
    stylesheetGzipBytes,
    legacyStylesheetRawBytes,
    legacyStylesheetGzipBytes,
    adminInterfaceRawBytes,
    adminInterfaceGzipBytes,
    pinChangeCssRawBytes,
    pinChangeCssGzipBytes,
    pinChangeJavascriptGzipBytes,
    photoMorphRawBytes,
    photoMorphGzipBytes,
    customerStylesheetRawBytes,
    customerStylesheetGzipBytes,
    customerJavascriptGzipBytes,
    deliveryPhotoStylesheetRawBytes,
    deliveryPhotoStylesheetGzipBytes,
    deliveryPhotoJavascriptGzipBytes,
    galleryJavascriptGzipBytes,
    galleryStylesheetGzipBytes,
    deliveryPhotoHistoryStylesheetRawBytes,
    deliveryPhotoHistoryStylesheetGzipBytes,
    deliveryPhotoHistoryJavascriptGzipBytes,
    deliveryPhotoHistoryDatesStylesheetRawBytes,
    deliveryPhotoHistoryDatesStylesheetGzipBytes,
    deliveryPhotoHistoryDatesJavascriptGzipBytes,
    deliveryPhotoViewerJavascriptGzipBytes,
    deliveryPhotoDeleteJavascriptGzipBytes,
    deliveryPhotoViewerAdditionalStylesheetRawBytes,
    deliveryPhotoViewerAdditionalStylesheetGzipBytes,
    deliveryPhotoUploadJavascriptGzipBytes,
    deliveryPhotoPreparationJavascriptGzipBytes,
    salesWorkspaceGzipBytes,
    inventoryStylesheetRawBytes,
    inventoryStylesheetGzipBytes,
    inventoryJavascriptGzipBytes,
    scanJavascriptGzipBytes,
    lensJavascriptGzipBytes,
    lensStylesheetRawBytes,
    lensStylesheetGzipBytes,
    regionJavascriptGzipBytes,
    decoderJavascriptGzipBytes,
    inventoryWorkspaceJavascriptGzipBytes,
    inventoryViewerJavascriptGzipBytes,
    inventoryPanZoomJavascriptGzipBytes,
    inventoryPanZoomStylesheetRawBytes,
    inventoryPanZoomStylesheetGzipBytes,
    inventoryWithPhotoJavascriptGzipBytes,
    inventoryManufacturerJavascriptGzipBytes,
    inventoryManufacturerFieldJavascriptGzipBytes,
    inventoryManufacturerStylesheetRawBytes,
    inventoryManufacturerStylesheetGzipBytes,
    inventorySharedPhotoStylesheetRawBytes,
    inventorySharedPhotoStylesheetGzipBytes,
    inventoryWithPhotoStylesheetRawBytes,
    inventoryWithPhotoStylesheetGzipBytes,
  },
  inventoryAssetAccounting: {
    workspaceAssets: [...inventoryWorkspaceAssetNames],
    viewerAdditionalAssets: inventoryViewerAdditionalAssets,
    panZoomAssets: [...inventoryPanZoomAssets].map(sizeAsset),
    exclusiveStylesheets: inventoryStylesheets,
    sharedPhotoStylesheets: inventorySharedPhotoStylesheets,
    manufacturerPickerAssets: [...inventoryManufacturerAssetNames].map(sizeAsset),
    manufacturerFieldAssets: [...inventoryManufacturerFieldAssetNames].map(sizeAsset),
    note: "Shared photo styles count once in global totals; inventoryWithPhoto measurements describe the complete visited flow, not an additional budget charge.",
  },
  deliveryPhotoFieldLayers,
  initial,
  dynamicEntries,
  stylesheets,
  status: "passed",
};

writeFileSync(
  join(nextRoot, "diagnostics/phase16-performance.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);

console.log(JSON.stringify(report.measurements, null, 2));
console.log("Phase 16 production bundle performance gate passed.");
