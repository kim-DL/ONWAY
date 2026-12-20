import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  services: vi.fn(), call: vi.fn(), authListener: undefined as undefined | ((user: { uid: string } | null) => void),
}));
vi.mock("client-only", () => ({}));
vi.mock("@/lib/firebase/client", () => ({ getFirebaseClientServices: sdk.services }));
vi.mock("firebase/functions", () => ({ httpsCallable: (_functions: unknown, name: string) => (input: unknown) => sdk.call(name, input) }));
vi.mock("firebase/auth", () => ({ onAuthStateChanged: (_auth: unknown, callback: (user: { uid: string } | null) => void) => {
  sdk.authListener = callback; return () => { sdk.authListener = undefined; };
} }));

import { customerDraftSchema, customerSchema, getCustomerChoseong, normalizeCustomerName, type SaveCustomerInput } from "@/domain/customer";
import { subscribe as subscribeCatalog } from "./customer-catalog-watcher";
import { customerErrorMessage, customerRepository } from "./customer-repository";
import { acceptCustomerWorkspaceWrite, clearCustomerWorkspaceSnapshot, readCustomerWorkspaceSnapshot } from "./customer-workspace-snapshot";

const customer = customerSchema.parse({
  customerId: "one", companyId: "onnuri", name: "강은유통", normalizedName: normalizeCustomerName("강은유통"), choseongName: getCustomerChoseong("강은유통"),
  district: "서구", administrativeDong: "탄방동", officialAddress: "", deliveryAddress: "", accessPassword: "00123*", accessPasswordState: "registered",
  deliveryLocationDescription: "후문", deliveryPoint: null, contacts: [], status: "active", noticeType: "new", changeNote: "", revision: 1,
  createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z", createdBy: "ADMIN", updatedBy: "ADMIN",
});
let auth: { currentUser: { uid: string } | null };
let page: EventTarget & { visibilityState: string };
let viewport: EventTarget;
let connection: { onLine: boolean };
function reads() {
  const calls = sdk.call.mock.calls.map(([name]) => name);
  return { pages: calls.filter(name => name === "listCustomers").length,
    checks: calls.filter(name => name === "getCustomerCatalogVersion").length };
}
const cleanups: Array<() => void> = [];
beforeEach(() => {
  clearCustomerWorkspaceSnapshot();
  vi.useFakeTimers(); sdk.call.mockReset();
  auth = { currentUser: { uid: "one" } };
  sdk.services.mockReturnValue({ auth, functions: {} });
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  viewport = new EventTarget(); connection = { onLine: true };
  vi.stubGlobal("document", page); vi.stubGlobal("window", viewport); vi.stubGlobal("navigator", connection);
  sdk.call.mockImplementation(async (name, input) => name === "getCustomerCatalogVersion"
    ? { data: "initial" } : { data: { customers: [customer], nextCursor: null, ...(input.includeCatalogVersion && { catalogVersion: "initial" }) } });
});
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); clearCustomerWorkspaceSnapshot(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("sensitive customer repository lifecycle", () => {
  it("publishes a cold catalog and its version from one opt-in request", async () => {
    const receive = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, vi.fn()));
    await vi.advanceTimersByTimeAsync(0);
    expect(sdk.call.mock.calls).toEqual([["listCustomers", { afterId: null, includeOverviewPhoto: true, includeCatalogVersion: true }]]);
    expect(receive).toHaveBeenCalledWith([customer]);
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog?.version).toBe("initial");
  });
  it("falls back to both version checks only for an old server rejecting the opt-in field", async () => {
    sdk.call.mockRejectedValueOnce({ code: "functions/invalid-argument" });
    const receive = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, vi.fn()));
    await vi.advanceTimersByTimeAsync(0);
    expect(sdk.call.mock.calls.map(([name]) => name)).toEqual([
      "listCustomers", "getCustomerCatalogVersion", "listCustomers", "getCustomerCatalogVersion",
    ]);
    expect(sdk.call.mock.calls[2]?.[1]).toEqual({ afterId: null, includeOverviewPhoto: true });
    expect(receive).toHaveBeenCalledWith([customer]);
  });
  it.each(["permission-denied", "unauthenticated", "unavailable", "failed-precondition"])("never downgrades on %s", async code => {
    sdk.call.mockRejectedValueOnce({ code: `functions/${code}` });
    const receive = vi.fn(), error = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 0 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(receive).not.toHaveBeenCalledWith([customer]);
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog).toBeNull();
  });
  it("rejects a missing version instead of publishing an unfenced snapshot", async () => {
    sdk.call.mockResolvedValueOnce({ data: { customers: [customer], nextCursor: null } });
    const receive = vi.fn(), error = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toHaveBeenCalledTimes(1);
    expect(receive).not.toHaveBeenCalled();
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog).toBeNull();
  });
  it("never switches protocols after accepting a versioned page", async () => {
    sdk.call.mockResolvedValueOnce({ data: { customers: [customer], nextCursor: "one", catalogVersion: "initial" } })
      .mockRejectedValueOnce({ code: "functions/invalid-argument" });
    const receive = vi.fn(), error = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 2, checks: 0 });
    expect(receive).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledOnce();
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog).toBeNull();
  });
  it.each([
    { cursors: ["one", "two", "one"] },
    { cursors: ["two", "one"] },
    { cursors: ["one", "one"] },
  ])("stops a non-advancing cursor without publishing partial results ($cursors)", async ({ cursors }) => {
    for (const nextCursor of cursors) {
      sdk.call.mockResolvedValueOnce({ data: { customers: [customer], nextCursor, catalogVersion: "initial" } });
    }
    const receive = vi.fn(), error = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: cursors.length, checks: 0 });
    expect(receive).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledOnce();
  });
  it("loads paginated results without storing them or accepting company input", async () => {
    sdk.call.mockResolvedValueOnce({ data: { customers: [customer], nextCursor: "one" } })
      .mockResolvedValueOnce({ data: { customers: [{ ...customer, customerId: "two" }], nextCursor: null } });
    expect(await customerRepository.list()).toHaveLength(2);
    expect(sdk.call.mock.calls).toEqual([["listCustomers", { afterId: null, includeOverviewPhoto: true }], ["listCustomers", { afterId: "one", includeOverviewPhoto: true }]]);
  });
  it("discards responses after a logout or user switch", async () => {
    let resolve!: (value: unknown) => void;
    sdk.call.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const request = customerRepository.list();
    auth.currentUser = null;
    resolve({ data: { customers: [customer], nextCursor: null } });
    await expect(request).rejects.toMatchObject({ code: "unauthenticated" });
  });
  it("requests optional photo metadata and preserves a photo replacement in saves", async () => {
    const draft = customerDraftSchema.parse(Object.fromEntries(
      Object.keys(customerDraftSchema.shape).map((key) => [key, customer[key as keyof typeof customer]]),
    ));
    const input: SaveCustomerInput = { requestId: "fed0b3f0-5b10-41d1-9bc3-e67d304fd283", customerId: null, expectedRevision: null,
      draft, clearNotice: false, photoChange: { action: "replace", uploadId: "2c585413-7cdb-4cde-a6e7-0c2cfc34fd2f" } };
    const saved = { ...customer, overviewPhoto: { photoId: input.photoChange!.action === "replace" ? input.photoChange!.uploadId : "", width: 640, height: 480 } };
    sdk.call.mockResolvedValueOnce({ data: saved });
    expect(await customerRepository.save(input)).toEqual(saved);
    expect(sdk.call).toHaveBeenCalledWith("saveCustomer", { ...input, includeOverviewPhoto: true });

    let resolve!: (value: unknown) => void;
    sdk.call.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const pending = customerRepository.save(input);
    auth.currentUser = { uid: "different-employee" };
    resolve({ data: saved });
    await expect(pending).rejects.toMatchObject({ code: "unauthenticated" });
  });
  it("does not start a deferred subscription under a different signed-in employee", async () => {
    vi.resetModules();
    const { customerRepository: coldRepository } = await import("./customer-repository");
    const receive = vi.fn(), error = vi.fn();
    cleanups.push(coldRepository.subscribe("one:1:1", receive, error));
    auth.currentUser = { uid: "someone-else" };
    await vi.dynamicImportSettled();
    expect(receive).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: "unauthenticated" }), false);
    expect(reads()).toEqual({ pages: 0, checks: 0 });
  });
  it("does not deliver a late response after unsubscribe", async () => {
    let resolve!: (value: unknown) => void;
    sdk.call.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const receive = vi.fn(); const error = vi.fn();
    const stop = customerRepository.subscribe("one:1:1", receive, error); stop();
    await vi.dynamicImportSettled();
    resolve({ data: { customers: [customer], nextCursor: null, catalogVersion: "initial" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(receive).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it("retains the authenticated list offline, refreshes on recovery, and clears it on sign-out", async () => {
    const receive = vi.fn(); const error = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(receive).toHaveBeenLastCalledWith([customer]);
    connection.onLine = false; viewport.dispatchEvent(new Event("offline"));
    expect(receive).toHaveBeenLastCalledWith([customer]);
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog?.customers).toEqual([customer]);
    expect(error).toHaveBeenLastCalledWith(expect.objectContaining({ code: "unavailable" }), true);
    connection.onLine = true; viewport.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 1 });
    auth.currentUser = null; sdk.authListener?.(null);
    expect(receive).toHaveBeenLastCalledWith([]);
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog).toBeNull();
  });
  it("does not send offline writes from a retained editor", async () => {
    connection.onLine = false;
    expect(customerErrorMessage(null)).toContain("입력한 내용은 유지");
    await expect(customerRepository.save({} as SaveCustomerInput)).rejects.toMatchObject({ code: "unavailable" });
    expect(sdk.call).not.toHaveBeenCalled();
  });
  it("revalidates on focus while avoiding overlapping and hidden-page polling", async () => {
    cleanups.push(subscribeCatalog("one:1:1", vi.fn(), vi.fn()));
    await vi.advanceTimersByTimeAsync(0);
    page.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toEqual({ pages: 1, checks: 0 });
    page.visibilityState = "visible"; page.dispatchEvent(new Event("visibilitychange")); viewport.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 1 });
  });
  it("coalesces focus, visibility, and online bursts inside the last-success TTL", async () => {
    const freshness = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", vi.fn(), vi.fn(), freshness));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 0 });

    page.dispatchEvent(new Event("visibilitychange"));
    viewport.dispatchEvent(new Event("focus"));
    viewport.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 0 });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toEqual({ pages: 1, checks: 1 });
    expect(freshness).toHaveBeenLastCalledWith("fresh");
  });
  it("keeps the successful list visible when a background refresh fails", async () => {
    const receive = vi.fn(); const error = vi.fn(); const freshness = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error, freshness));
    await vi.advanceTimersByTimeAsync(0);
    sdk.call.mockRejectedValueOnce({ code: "functions/unavailable" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenLastCalledWith([customer]);
    expect(error).toHaveBeenLastCalledWith({ code: "functions/unavailable" }, true);
    expect(freshness).toHaveBeenLastCalledWith("stale-error");
  });
  it("deduplicates an in-flight refresh across lifecycle events", async () => {
    let resolve!: (value: unknown) => void;
    sdk.call.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    cleanups.push(subscribeCatalog("one:1:1", vi.fn(), vi.fn()));
    page.dispatchEvent(new Event("visibilitychange")); viewport.dispatchEvent(new Event("focus")); viewport.dispatchEvent(new Event("online"));
    expect(reads()).toEqual({ pages: 1, checks: 0 });
    resolve({ data: { customers: [customer], nextCursor: null, catalogVersion: "initial" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 0 });
  });
  it("reuses a warm snapshot inside TTL and revalidates it after TTL", async () => {
    const first = subscribeCatalog("one:1:1", vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    first();

    const warmReceive = vi.fn();
    const warm = subscribeCatalog("one:1:1", warmReceive, vi.fn(), vi.fn(), { hasData: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 0 });
    expect(warmReceive).not.toHaveBeenCalled();
    warm();

    await vi.advanceTimersByTimeAsync(60_001);
    const staleReceive = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", staleReceive, vi.fn(), vi.fn(), { hasData: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 1 });
    expect(staleReceive).toHaveBeenCalledWith([customer]);
  });
  it("keeps the 228-row catalog across five minutes, switching screens and reconnecting", async () => {
    const rows = Array.from({ length: 228 }, (_, id) => ({ ...customer, customerId: `c-${id}` }));
    let version = "initial";
    sdk.call.mockImplementation(async (name, input) => ({ data: name === "getCustomerCatalogVersion"
      ? version : { customers: rows, nextCursor: null, ...(input.includeCatalogVersion && { catalogVersion: version }) } }));
    const directory = vi.fn(), photos = vi.fn();
    const open = (receive: typeof directory) => subscribeCatalog("one:1:1", receive, vi.fn(), vi.fn(), {
      hasData: readCustomerWorkspaceSnapshot("one:1:1").catalog !== null,
    });
    const stop = open(directory);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(reads()).toEqual({ pages: 1, checks: 3 });
    stop();
    cleanups.push(open(photos));
    page.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(60_000);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange")); viewport.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(60_000);
    connection.onLine = false; viewport.dispatchEvent(new Event("offline"));
    connection.onLine = true; viewport.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 1, checks: 6 });

    // A second mounted consumer sees the same external employee edit.
    cleanups.push(open(directory));
    rows[0] = { ...rows[0]!, revision: 2, deliveryLocationDescription: "second entrance" };
    version = "9572cffe-cccc-4ede-8f89-ea6628d36940";
    await vi.advanceTimersByTimeAsync(60_000);
    for (const receive of [directory, photos]) expect(receive.mock.lastCall?.[0][0]).toEqual(rows[0]);
    expect(reads()).toEqual({ pages: 2, checks: 8 });
  });
  it("discards a mixed multi-page walk and publishes only the stable retry", async () => {
    let version = "initial";
    const changed = "9572cffe-cccc-4ede-8f89-ea6628d36940";
    const firstPage = Array.from({ length: 250 }, (_, i) => ({ ...customer, customerId: `c-${i.toString().padStart(3, "0")}` }));
    sdk.call.mockImplementation(async (name, input) => {
      if (name === "getCustomerCatalogVersion") return { data: version };
      if (!input.afterId) {
        const customers = firstPage.map((row, i) => i === 0 && version === changed ? { ...row, revision: 2 } : row);
        return { data: { customers, nextCursor: "c-249", catalogVersion: version } };
      }
      version = changed; // the writer edited a row already returned on page one
      return { data: { customers: [{ ...customer, customerId: "c-250" }], nextCursor: null, catalogVersion: version } };
    });
    const receive = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, vi.fn()));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 4, checks: 0 });
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive.mock.lastCall?.[0]).toHaveLength(251);
    expect(receive.mock.lastCall?.[0][0].revision).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toEqual({ pages: 4, checks: 1 });
  });
  it("stops after three changing page walks without publishing mixed or partial rows", async () => {
    const receive = vi.fn(), error = vi.fn();
    sdk.call.mockImplementation(async (_, input) => ({ data: { customers: [customer], nextCursor: input.afterId ? null : "one",
      catalogVersion: input.afterId ? "9572cffe-cccc-4ede-8f89-ea6628d36940" : "initial" } }));
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 6, checks: 0 });
    expect(receive).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: "unavailable" }), false);
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog).toBeNull();
  });
  it("immediately obtains the first snapshot if a local save superseded the cold read", async () => {
    const saved = { ...customer, revision: 2 };
    sdk.call.mockImplementationOnce(async () => {
      acceptCustomerWorkspaceWrite("one:1:1", saved);
      return { data: { customers: [customer], nextCursor: null, catalogVersion: "initial" } };
    }).mockResolvedValueOnce({ data: { customers: [saved], nextCursor: null, catalogVersion: "9572cffe-cccc-4ede-8f89-ea6628d36940" } });
    const receive = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, vi.fn()));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 2, checks: 0 });
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenCalledWith([saved]);
  });
  it("clears both screens and session memory when a version check loses permission", async () => {
    const a = vi.fn(), b = vi.fn(), denied = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", a, denied), subscribeCatalog("one:1:1", b, denied));
    await vi.advanceTimersByTimeAsync(0);
    sdk.call.mockRejectedValueOnce({ code: "functions/permission-denied" });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(reads()).toEqual({ pages: 1, checks: 1 });
    expect(a).toHaveBeenLastCalledWith([]); expect(b).toHaveBeenLastCalledWith([]);
    expect(denied).toHaveBeenCalledTimes(2);
    expect(readCustomerWorkspaceSnapshot("one:1:1").catalog).toBeNull();
  });
  it("renders safe localized errors and never returns backend input strings", () => {
    expect(customerErrorMessage({ code: "functions/aborted", message: "00123*" })).toContain("다른 직원이");
    expect(customerErrorMessage({ message: "00123* 01012345678" })).not.toContain("00123");
    expect(customerErrorMessage({ message: "00123* 01012345678" })).not.toContain("0101234");
  });
  it("reports an initial offline connection rather than leaving the UI loading", async () => {
    connection.onLine = false;
    const receive = vi.fn(); const error = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, error));
    await vi.advanceTimersByTimeAsync(0);
    expect(receive).toHaveBeenCalledWith([]); expect(error).toHaveBeenCalledTimes(1); expect(sdk.call).not.toHaveBeenCalled();
  });
  it("immediately revalidates a reconnect that occurred while the old request was pending", async () => {
    let resolve!: (value: unknown) => void;
    sdk.call.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const receive = vi.fn();
    cleanups.push(subscribeCatalog("one:1:1", receive, vi.fn()));
    connection.onLine = false; viewport.dispatchEvent(new Event("offline"));
    connection.onLine = true; viewport.dispatchEvent(new Event("online"));
    resolve({ data: { customers: [customer], nextCursor: null, catalogVersion: "initial" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual({ pages: 2, checks: 0 });
    expect(receive).toHaveBeenLastCalledWith([customer]);
  });
});
