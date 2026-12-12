import { describe, expect, it, vi } from "vitest";
import { CustomerMapBudget, CUSTOMER_MAP_DAILY_LIMIT } from "../../src/mcp/customer-map-budget.js";
import { mcpError } from "../../src/mcp/errors.js";
import { MemoryStore } from "./fixture.js";

const beforeMidnight = Date.parse("2026-11-22T23:59:30+09:00");

describe("shared customer map allowances", () => {
  it("caps page reads across workers and restarts, including the lookahead document", async () => {
    const store = new MemoryStore();
    const workers = Array.from({ length: 3 }, () => new CustomerMapBudget(store, () => beforeMidnight));
    const reservations = await Promise.allSettled(Array.from({ length: 102 }, (_, index) =>
      workers[index % workers.length]!.reserveDocuments(101)));
    expect(reservations.filter((result) => result.status === "fulfilled")).toHaveLength(99);
    const restarted = new CustomerMapBudget(store, () => beforeMidnight);
    await restarted.reserveDocuments(1);
    await expect(restarted.reserveDocuments(1)).rejects.toMatchObject({ code: "resource-exhausted" });
    expect([...store.values.values()].map((v) => v.used)).toEqual([CUSTOMER_MAP_DAILY_LIMIT.documents]);
    expect(() => restarted.reserveDocuments(0)).toThrow(RangeError);
  });

  it("counts unchanged checks, rejects further requests locally, and resumes at Seoul midnight", async () => {
    const store = new MemoryStore();
    let now = beforeMidnight;
    const budget = new CustomerMapBudget(store, () => now);
    for (let i = 0; i < CUSTOMER_MAP_DAILY_LIMIT.requests; ++i) await budget.reserveRequest();
    const transaction = vi.spyOn(store, "transaction");
    expect(budget.requestCooldownSeconds()).toBe(30);
    const rejected = await budget.reserveRequest().catch(mcpError);
    expect(rejected).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 30 });
    expect(transaction).not.toHaveBeenCalled();
    now += 30_000;
    await budget.reserveRequest();
    expect(budget.requestCooldownSeconds()).toBe(0);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it("withholds the query when the allowance store fails or has invalid usage", async () => {
    const store = new MemoryStore();
    const budget = new CustomerMapBudget(store, () => beforeMidnight);
    vi.spyOn(store, "transaction").mockRejectedValueOnce(new Error("store unavailable"));
    await expect(budget.reserveDocuments(101)).rejects.toThrow("store unavailable");
    await budget.reserveDocuments(101);
    const key = [...store.values.keys()][0]!;
    store.values.set(key, { used: -1, expiresAt: beforeMidnight + 60_000 });
    await expect(budget.reserveDocuments(101)).rejects.toMatchObject({ code: "failed-precondition" });
  });
});
