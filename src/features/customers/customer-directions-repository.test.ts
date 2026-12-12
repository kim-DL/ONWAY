import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ services: vi.fn(), call: vi.fn() }));
vi.mock("client-only", () => ({}));
vi.mock("@/lib/firebase/client", () => ({ getFirebaseClientServices: f.services }));
vi.mock("firebase/functions", () => ({ httpsCallable: (_functions: unknown, name: string) => (input: unknown) => f.call(name, input) }));
import { resolveDirectionsPoint, watchDestination } from "./customer-directions-repository";
import { runRegisteredPrivateClientCleanups } from "@/features/auth/private-client-cleanup-registry";
const data = [{ id: "address", name: "예시 주소", address: "예시 주소", point: { latitude: 36.4, longitude: 127.5 } }];
const token = vi.fn();
let auth: { currentUser: { getIdTokenResult: typeof token } | null };
beforeEach(() => { vi.clearAllMocks(); token.mockResolvedValue({ claims: { sessionVersion: 1, permissionsVersion: 1 } }); auth = { currentUser: { getIdTokenResult: token } }; f.services.mockReturnValue({ auth, functions: {} }); f.call.mockResolvedValue({ data }); vi.stubGlobal("navigator", { onLine: true }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe("directions repository", () => {
  it("keeps a tapped address ready when the next visible customer is being prepared", async () => {
    const first = { customerId: "first", revision: 1 };
    const second = { customerId: "second", revision: 1 };
    const lookups = await Promise.all([
      resolveDirectionsPoint("첫 주소", first), resolveDirectionsPoint("다음 주소", second),
    ]);
    expect(lookups).toEqual([data[0]!.point, data[0]!.point]);
    await resolveDirectionsPoint("첫 주소", first);
    expect(f.call).toHaveBeenCalledTimes(2);
  });
  it("does not retain failed or ambiguous preparations", async () => {
    f.call.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({ data: [] });
    await expect(resolveDirectionsPoint("등록 주소")).rejects.toThrow("network");
    expect(await resolveDirectionsPoint("등록 주소")).toBeNull();
    expect(await resolveDirectionsPoint("등록 주소")).toEqual(data[0]!.point);
    expect(f.call).toHaveBeenCalledTimes(3);
  });
  it("rejects an in-flight lookup when private session data is cleared", async () => {
    f.call.mockImplementationOnce(async () => { await runRegisteredPrivateClientCleanups(); return { data }; });
    await expect(resolveDirectionsPoint("등록 주소")).rejects.toThrow("session changed");
  });
  it("skips scrolled-away links, limits background work and lets a tap bypass the queue", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { hidden: false });
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    const callbacks: ((entries: { intersectionRatio: number }[]) => void)[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: typeof callbacks[number]) { callbacks.push(callback); }
      observe() {}
      disconnect() {}
    });
    const done: (() => void)[] = [];
    f.call.mockImplementation(() => new Promise(resolve => done.push(() => resolve({ data }))));
    const selection = { customerId: "test", revision: 1 };
    const detached = vi.fn();
    const anchors = Array.from({ length: 6 }, () => ({ isConnected: true, ariaBusy: "true" }));
    const stop = anchors.map((anchor, i) => watchDestination(anchor as HTMLAnchorElement, String(i), selection, detached));
    for (const callback of callbacks) callback([{ intersectionRatio: 1 }]);
    callbacks[0]!([{ intersectionRatio: 1 }, { intersectionRatio: 0 }]);
    stop[1]!();
    anchors[1]!.isConnected = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(detached).toHaveBeenCalledOnce();
    expect(f.call.mock.calls.map(call => call[1].query)).toEqual(["2", "3"]);
    stop[4]!();
    const tap = resolveDirectionsPoint("5", selection);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.call.mock.calls.map(call => call[1].query)).toEqual(["2", "3", "5"]);
    done.forEach(finish => finish());
    await tap;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.call).toHaveBeenCalledTimes(3);
    for (const i of [0, 2, 3, 5]) stop[i]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(detached).toHaveBeenCalledOnce();
  });
  it("caps speculative requests without limiting explicit selections", async () => {
    await runRegisteredPrivateClientCleanups();
    vi.useFakeTimers();
    const selection = { customerId: "test", revision: 1 };
    for (let i = 0; i < 10; i++) await resolveDirectionsPoint(String(i), selection, true);
    expect(f.call).toHaveBeenCalledTimes(8);
    await resolveDirectionsPoint("9", selection);
    expect(f.call).toHaveBeenCalledTimes(9);
    vi.advanceTimersByTime(60_001);
    await resolveDirectionsPoint("8", selection, true);
    expect(f.call).toHaveBeenCalledTimes(10);
  });
  it("shares a pending and recently resolved address only for the same selection and session", async () => {
    vi.useFakeTimers();
    const selection = { customerId: "customer-a", revision: 1 };
    const resolve = () => resolveDirectionsPoint("등록 주소", selection);
    await Promise.all([resolve(), resolve()]);
    await resolve();
    expect(f.call).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_001); await resolve();
    selection.revision++; await resolve();
    await resolveDirectionsPoint("변경 주소", selection);
    selection.customerId = "customer-b"; await resolveDirectionsPoint("변경 주소", selection);
    token.mockResolvedValue({ claims: { sessionVersion: 1, permissionsVersion: 2 } });
    await resolveDirectionsPoint("변경 주소", selection);
    await runRegisteredPrivateClientCleanups(); await resolveDirectionsPoint("변경 주소", selection);
    expect(f.call).toHaveBeenCalledTimes(7);
  });
  it("requests exact address coordinates", async () => { expect(await resolveDirectionsPoint("예시 주소")).toEqual(data[0]!.point); expect(f.call).toHaveBeenCalledWith("searchCustomerLocations", { query: "예시 주소", addressOnly: true }); });
  it("rejects results after logout", async () => { f.call.mockImplementationOnce(async () => { auth.currentUser = null; return { data }; }); await expect(resolveDirectionsPoint("예시 주소")).rejects.toThrow("session changed"); });
  it("rejects a changed permission generation", async () => { token.mockResolvedValueOnce({ claims: { sessionVersion: 1, permissionsVersion: 1 } }).mockResolvedValueOnce({ claims: { sessionVersion: 1, permissionsVersion: 2 } }); await expect(resolveDirectionsPoint("예시 주소")).rejects.toThrow("session changed"); });
  it("refuses ambiguous results", async () => { f.call.mockResolvedValueOnce({ data: [data[0], data[0]] }); await expect(resolveDirectionsPoint("예시 주소")).rejects.toThrow(); });
});
