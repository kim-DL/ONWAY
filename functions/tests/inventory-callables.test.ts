import type { CallableRequest } from "firebase-functions/v2/https";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inventoryLocationMap, inventoryProductSchema } from "../src/inventory/inventory-contract.js";
import { defaultInventorySettings } from "../src/inventory/inventory-calendar.js";
import { summarizeInventoryLotGroups } from "../src/inventory/inventory-stock-summary.js";

const fixture = vi.hoisted(() => ({ authorize: vi.fn(), save: vi.fn(), count: vi.fn(), history: vi.fn(), status: vi.fn(), settings: vi.fn(),
  manufacturerList: vi.fn(), manufacturerCreate: vi.fn(), manufacturerUpdate: vi.fn(), trace: [] as string[] }));
vi.mock("../src/inventory/inventory-authorization.js", () => ({
  requireInventoryActor: fixture.authorize, inventoryActorCanWrite: () => true,
}));
vi.mock("../src/inventory/inventory-service.js", () => ({ InventoryService: class {
  save = fixture.save;
  count = fixture.count;
  history = fixture.history;
  status = fixture.status;
  updateSettings = fixture.settings;
} }));
vi.mock("../src/inventory/inventory-manufacturer-service.js", () => ({ InventoryManufacturerService: class {
  list = fixture.manufacturerList;
  create = fixture.manufacturerCreate;
  update = fixture.manufacturerUpdate;
} }));
import {
  createInventoryManufacturer, deleteInventoryProduct, listInventoryHistory, listInventoryManufacturers, recordInventoryCount,
  saveInventoryProduct, setInventoryProductStatus, updateInventoryManufacturer, updateInventorySettings,
} from "../src/inventory/callables.js";

const actor = { uid: "uid-stock", employeeId: "EMP-STOCK", roleScopes: ["delivery"], isAdmin: false,
  sessionVersion: 1, permissionsVersion: 1 };
const requestId = "eac0f1a2-966f-4c3b-bc40-fd477fe5cd03";
const draft = { name: "검증 상품", manufacturer: "", specification: "", origin: "", unitLabel: "봉", unitsPerBox: 8,
  defaultLocationId: "freezer1" as const, note: "", urgent: false };
const product = inventoryProductSchema.parse({ ...draft, productId: "product-one", companyId: "onnuri", status: "active",
  revision: 1, stockRevision: 0, hasHistory: true, quantityByLocation: inventoryLocationMap(0),
  nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null), photo: null,
  createdAt: "2026-09-11T01:00:00.000Z", updatedAt: "2026-09-11T01:00:00.000Z", createdBy: actor.employeeId, updatedBy: actor.employeeId });
const input = { requestId, productId: null, expectedRevision: null, draft };
const countInput = { requestId, productId: product.productId, expectedStockRevision: 0,
  locationId: "freezer1", cycleId: "week-2026-09-11", counts: [], reason: "", includeDetail: true };
function request(data: unknown) {
  const headers = vi.fn();
  return { headers, value: { data, rawRequest: { res: { setHeader: headers } } } as unknown as CallableRequest<unknown> };
}
beforeEach(() => {
  vi.clearAllMocks(); fixture.trace.length = 0;
  fixture.authorize.mockImplementation(async () => { fixture.trace.push("authorize"); return actor; });
  fixture.save.mockImplementation(async () => { fixture.trace.push("commit"); return product; });
});

it("rechecks inventory read access before returning actor names and accepts legacy clients", async () => {
  fixture.history.mockResolvedValue({ events: [], nextCursor: null });
  await listInventoryHistory.run(request({ productId: product.productId }).value);
  await listInventoryHistory.run(request({ productId: product.productId, includeActorNames: true }).value);
  expect(fixture.history.mock.calls).toEqual([[product.productId, null, undefined], [product.productId, null, true]]);
  expect(fixture.authorize.mock.calls.map(([, access]) => access)).toEqual(["read", "read", "read", "read"]);
  fixture.authorize.mockResolvedValueOnce(actor).mockRejectedValueOnce(Object.assign(new Error("revoked"), { code: "permission-denied" }));
  await expect(listInventoryHistory.run(request({ productId: product.productId, includeActorNames: true }).value)).rejects.toThrow();
});

it("returns box metadata only to opted-in clients, including nested committed detail", async () => {
  const packed = { ...product, boxPackSize: 10 };
  fixture.save.mockResolvedValue({ ...packed, detail: { product: packed, lots: [] } });
  const legacy = await saveInventoryProduct.run(request({ ...input, includeDetail: true }).value);
  expect(legacy).not.toHaveProperty("boxPackSize");
  expect(legacy.detail!.product).not.toHaveProperty("boxPackSize");
  const current = await saveInventoryProduct.run(request({ ...input, includeDetail: true, includePackaging: true }).value);
  expect(current.boxPackSize).toBe(10);
  expect(current.detail!.product.boxPackSize).toBe(10);
});

describe("inventory callable confirmation and privacy boundaries", () => {
  it.each([[false, false], [true, false], [false, true], [true, true]])(
    "filters both committed registration product snapshots for opted-in clients (summary=%s, manufacturer=%s)",
    async (includeSummary, includeManufacturerReference) => {
      const expanded = { ...product, manufacturerId: "manufacturer-one", lotSummary: summarizeInventoryLotGroups([]) };
      fixture.save.mockResolvedValueOnce({ ...expanded, detail: { product: expanded, lots: [] } });
      const result = await saveInventoryProduct.run(request({ ...input, includeDetail: true, includeSummary, includeManufacturerReference }).value);
      const expected = { ...product, ...(includeSummary ? { lotSummary: expanded.lotSummary } : {}),
        ...(includeManufacturerReference ? { manufacturerId: expanded.manufacturerId } : {}) };
      expect(result).toEqual({ ...expected, detail: { product: expected, lots: [] } });
      expect(fixture.save.mock.calls[0]![0]).toMatchObject({ includeDetail: true });
      expect(fixture.authorize.mock.calls.map((call) => call[1])).toEqual(["write", "write"]);
    });
  it.each([[false, false], [true, false], [false, true], [true, true]])(
    "adds product fields only for opted-in strict clients (summary=%s, manufacturer=%s)",
    async (includeSummary, includeManufacturerReference) => {
    const expanded = { ...product, manufacturerId: "manufacturer-one", lotSummary: summarizeInventoryLotGroups([]) };
    fixture.save.mockResolvedValueOnce(expanded);
    const result = await saveInventoryProduct.run(request({ ...input, ...(includeSummary ? { includeSummary } : {}),
      ...(includeManufacturerReference ? { includeManufacturerReference } : {}) }).value);
    expect(result).toEqual({ ...product, ...(includeSummary ? { lotSummary: expanded.lotSummary } : {}),
      ...(includeManufacturerReference ? { manufacturerId: expanded.manufacturerId } : {}) });
    if (!includeSummary && !includeManufacturerReference) expect(inventoryProductSchema.strict().parse(result)).toEqual(product);
    expect(fixture.authorize.mock.calls.map((call) => call[1])).toEqual(["write", "write"]);
  });

  it("passes explicit manufacturer clear intent without changing strict legacy responses", async () => {
    fixture.save.mockResolvedValueOnce(product);
    const result = await saveInventoryProduct.run(request({ ...input, clearManufacturerReference: true }).value);
    expect(fixture.save.mock.calls[0]![0]).toMatchObject({ clearManufacturerReference: true });
    expect(inventoryProductSchema.strict().parse(result)).toEqual(product);
  });

  it("keeps master identifiers intact and applies read/write/admin callable access", async () => {
    const manufacturer = { manufacturerId: "manufacturer-one", name: "온누리 식품", normalizedName: "온누리식품",
      active: true, revision: 1, createdAt: "2026-09-21T01:00:00.000Z", createdBy: actor.employeeId,
      updatedAt: "2026-09-21T01:00:00.000Z" };
    fixture.manufacturerList.mockResolvedValueOnce([manufacturer]);
    fixture.manufacturerCreate.mockResolvedValueOnce(manufacturer);
    fixture.manufacturerUpdate.mockResolvedValueOnce({ ...manufacturer, active: false, revision: 2 });
    expect(await listInventoryManufacturers.run(request({}).value)).toEqual([manufacturer]);
    expect(await createInventoryManufacturer.run(request({ requestId, name: manufacturer.name }).value)).toEqual(manufacturer);
    expect(await updateInventoryManufacturer.run(request({ requestId, manufacturerId: manufacturer.manufacturerId,
      expectedRevision: 1, active: false }).value)).toEqual({ ...manufacturer, active: false, revision: 2 });
    expect(fixture.authorize.mock.calls.map((call) => call[1])).toEqual(["read", "read", "write", "write", "admin", "admin"]);
  });
  it.each([false, true])("authorizes both lifecycle mutation boundaries as write, not admin (delete=%s)", async (deleted) => {
    const result = { ...product, status: deleted ? "deleted" : "inactive" };
    fixture.status.mockResolvedValueOnce(result);
    const input = { requestId, productId: product.productId, expectedRevision: product.revision, reason: "품목 정리",
      ...(deleted ? {} : { status: "inactive" }) };
    const { value, headers } = request(input);
    expect(await (deleted ? deleteInventoryProduct : setInventoryProductStatus).run(value)).toEqual(result);
    expect(fixture.authorize.mock.calls.map((call) => call[1])).toEqual(["write", "write"]);
    expect(fixture.status.mock.calls[0]![0]).toEqual(input);
    expect(fixture.status.mock.calls[0]![1]).toEqual(actor);
    expect(fixture.status.mock.calls[0]![2]).toBe(deleted ? true : undefined);
    expect(headers).toHaveBeenCalledWith("Cache-Control", "private, no-store, max-age=0");
  });
  it("retains administrator-only authority for inventory settings", async () => {
    const settings = defaultInventorySettings(); fixture.settings.mockResolvedValueOnce(settings);
    expect(await updateInventorySettings.run(request({ requestId, expectedRevision: 0, weekday: 5, urgentDays: 100 }).value)).toEqual(settings);
    expect(fixture.authorize.mock.calls.map((call) => call[1])).toEqual(["admin", "admin"]);
  });
  it("validates authority before and after a confirmed write without changing the legacy product result", async () => {
    const { value, headers } = request(input);
    expect(await saveInventoryProduct.run(value)).toEqual(product);
    expect(fixture.trace).toEqual(["authorize", "commit", "authorize"]);
    expect(fixture.authorize.mock.calls.map((call) => call[1])).toEqual(["write", "write"]);
    expect(headers).toHaveBeenCalledWith("Cache-Control", "private, no-store, max-age=0");
    expect(headers).toHaveBeenCalledWith("Pragma", "no-cache");
  });
  it("does not call the stock service after the preflight authorization is denied", async () => {
    const { HttpsError } = await import("firebase-functions/v2/https");
    fixture.authorize.mockRejectedValueOnce(new HttpsError("permission-denied", "권한 없음"));
    const { value, headers } = request(input);
    await expect(saveInventoryProduct.run(value)).rejects.toMatchObject({ code: "permission-denied" });
    expect(fixture.save).not.toHaveBeenCalled();
    expect(headers).toHaveBeenCalledWith("Cache-Control", "private, no-store, max-age=0");
    expect(headers).toHaveBeenCalledWith("Pragma", "no-cache");
  });
  it("does not release private data if authority is revoked while the write is in progress", async () => {
    const { HttpsError } = await import("firebase-functions/v2/https");
    fixture.authorize.mockResolvedValueOnce(actor).mockRejectedValueOnce(new HttpsError("permission-denied", "권한 만료"));
    await expect(saveInventoryProduct.run(request(input).value)).rejects.toMatchObject({ code: "permission-denied" });
    expect(fixture.save).toHaveBeenCalledOnce();
    expect(fixture.authorize).toHaveBeenCalledTimes(2);
  });
  it("waits for the write and final authorization before reporting success", async () => {
    let finishWrite!: (value: unknown) => void;
    let finishAuthorization!: (value: unknown) => void;
    fixture.save.mockImplementationOnce(() => new Promise((resolve) => { finishWrite = resolve; }));
    fixture.authorize.mockResolvedValueOnce(actor).mockImplementationOnce(() => new Promise((resolve) => { finishAuthorization = resolve; }));
    let completed = false;
    const pending = saveInventoryProduct.run(request(input).value).then((value) => { completed = true; return value; });
    await vi.waitFor(() => expect(fixture.save).toHaveBeenCalledOnce());
    expect(completed).toBe(false);
    finishWrite(product);
    await vi.waitFor(() => expect(fixture.authorize).toHaveBeenCalledTimes(2));
    expect(completed).toBe(false);
    finishAuthorization(actor);
    expect(await pending).toEqual(product);
  });
  it("validates the optional working set through the same private, post-authorization response boundary", async () => {
    const result = { product, replayed: false, detail: { product, lots: [] }, event: {
      eventId: requestId, productId: product.productId, kind: "count_match", locationId: "freezer1", lines: [],
      reason: "", actorEmployeeId: actor.employeeId, createdAt: "2026-09-11T01:00:00.000Z",
      cycleId: "week-2026-09-11", unitLabel: "봉", unitsPerBox: 8, stockRevision: 0,
    } };
    fixture.count.mockResolvedValueOnce(result);
    const { value, headers } = request(countInput);
    expect(await recordInventoryCount.run(value)).toEqual(result);
    expect(fixture.count).toHaveBeenCalledWith(countInput, actor);
    expect(fixture.authorize).toHaveBeenCalledTimes(2);
    expect(headers).toHaveBeenCalledWith("Cache-Control", "private, no-store, max-age=0");
  });
});
