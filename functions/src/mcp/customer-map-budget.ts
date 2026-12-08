import { HttpsError } from "firebase-functions/v2/https";
import { FirestoreMcpStore, type McpStore } from "./store.js";

export const CUSTOMER_MAP_DAILY_LIMIT = { requests: 480, documents: 10_000 } as const;
type Allowance = keyof typeof CUSTOMER_MAP_DAILY_LIMIT;
const DAY_MS = 86_400_000;
const SEOUL_OFFSET_MS = 9 * 3_600_000;
let sharedBudget: CustomerMapBudget | undefined;

export function defaultCustomerMapBudget() {
  return sharedBudget ??= new CustomerMapBudget();
}

export class CustomerMapBudget {
  private remaining = new Map<Allowance, { day: number; units: number }>();

  constructor(private readonly store: McpStore = new FirestoreMcpStore(), private readonly now = Date.now) {}

  reserveRequest() {
    return this.reserve("requests", 1);
  }

  requestCooldownSeconds() {
    const now = this.now();
    const day = Math.floor((now + SEOUL_OFFSET_MS) / DAY_MS);
    const cached = this.remaining.get("requests");
    return cached?.day === day && cached.units === 0
      ? Math.max(1, Math.ceil(((day + 1) * DAY_MS - SEOUL_OFFSET_MS - now) / 1000)) : 0;
  }

  reserveDocuments(maximumRead: number) {
    if (!Number.isSafeInteger(maximumRead) || maximumRead < 1 || maximumRead > 101)
      throw new RangeError("Invalid customer map page reservation");
    return this.reserve("documents", maximumRead);
  }

  private async reserve(kind: Allowance, units: number) {
    const now = this.now();
    const day = Math.floor((now + SEOUL_OFFSET_MS) / DAY_MS);
    const resetsAt = (day + 1) * DAY_MS - SEOUL_OFFSET_MS;
    const limit = CUSTOMER_MAP_DAILY_LIMIT[kind];
    const cached = this.remaining.get(kind);
    const exhausted = () => new HttpsError("resource-exhausted", "Daily map allowance exhausted", {
      reason: "mcp-map-budget", retryAfterSeconds: Math.max(1, Math.ceil((resetsAt - this.now()) / 1000)),
    });
    if (cached?.day === day && cached.units < units) throw exhausted();
    const result = await this.store.transaction(async (tx) => {
      const key = `customer-map-budget-${day}-${kind}`;
      const previous = await tx.get(key);
      const used = previous === null ? 0 : previous.used;
      if (typeof used !== "number" || !Number.isSafeInteger(used) || used < 0 || used > limit)
        throw new HttpsError("failed-precondition", "Invalid map allowance");
      if (used + units > limit) return { allowed: false, remaining: limit - used };
      tx.set(key, { used: used + units, expiresAt: resetsAt + DAY_MS });
      return { allowed: true, remaining: limit - used - units };
    });
    // A warm instance can reject exhausted budgets. Only the shared transaction grants reads.
    const latest = this.remaining.get(kind);
    if (!latest || latest.day < day) this.remaining.set(kind, { day, units: result.remaining });
    else if (latest.day === day) latest.units = Math.min(latest.units, result.remaining);
    if (!result.allowed) throw exhausted();
  }
}
