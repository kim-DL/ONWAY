import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ query: vi.fn(), get: vi.fn() }));
vi.mock("client-only", () => ({}));
vi.mock("@/lib/firebase/client", () => ({ getFirebaseClientServices: () => ({ firestore: {} }) }));
vi.mock("firebase/firestore", async importOriginal => ({
  ...await importOriginal<typeof import("firebase/firestore")>(),
  collection: () => ({ withConverter: () => ({}) }),
  where: (_field: unknown, operator: string, ids: string[]) => {
    expect(operator).toBe("in");
    expect(ids.length).toBeLessThanOrEqual(30);
    return ids;
  },
  query: (_reference: unknown, ids: string[]) => ids,
  doc: (_reference: unknown, id: string) => id,
  getDocs: api.query,
  getDoc: api.get,
}));
import { loadSalesWorkspaceSchools } from "./sales-workspace-repository";

const school = (id: string) => ({ id, data: () => ({ schoolId: id }), exists: () => true });
const result = (ids: string[], fromCache: boolean) => ({
  docs: ids.map(school), size: ids.length, metadata: { fromCache },
});
beforeEach(() => vi.resetAllMocks());

describe("sales workspace school reads", () => {
  it("groups 121 assignments in five queries and restores their order across missing records", async () => {
    const ids = Array.from({ length: 121 }, (_, index) => String(index));
    api.query.mockImplementation(async (batch: string[]) => result(batch.filter(id => id !== "17").reverse(), false));
    expect((await loadSalesWorkspaceSchools(ids)).map(item => item.schoolId)).toEqual(ids.filter(id => id !== "17"));
    expect(api.query).toHaveBeenCalledTimes(5);
    expect(api.get).not.toHaveBeenCalled();
    expect(await loadSalesWorkspaceSchools([])).toEqual([]);
    expect(api.query).toHaveBeenCalledTimes(5);
  });

  it("distinguishes deletion from an offline cache miss when a query returns only part of a group", async () => {
    api.query.mockResolvedValue(result(["cached"], true));
    api.get.mockImplementation(async (id: string) => id === "deleted" ? { exists: () => false } : school(id));
    expect((await loadSalesWorkspaceSchools(["known", "cached", "deleted"])).map(item => item.schoolId)).toEqual(["known", "cached"]);
    expect(api.get.mock.calls.map(([id]) => id)).toEqual(["known", "deleted"]);
    api.get.mockRejectedValue(new Error("unavailable"));
    await expect(loadSalesWorkspaceSchools(["cached", "unknown"])).rejects.toThrow("unavailable");
  });
});
