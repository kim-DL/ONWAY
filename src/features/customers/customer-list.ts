import "client-only";
import { httpsCallable } from "firebase/functions";
import { customerListPageSchema, type Customer } from "@/domain/customer";
import { getFirebaseClientServices } from "@/lib/firebase/client";

export function customerFailure(code: "unauthenticated" | "unavailable" | "resource-exhausted") {
  return Object.assign(new Error(code), { code });
}

export function servicesForCustomer() {
  const services = getFirebaseClientServices();
  if (!services?.auth.currentUser) throw customerFailure("unauthenticated");
  if (navigator.onLine === false) throw customerFailure("unavailable");
  return services;
}

export async function listCustomerPages(
  assertCurrent?: () => void,
  protocol?: {
    input: { includeCatalogVersion: true };
    parse(data: unknown): ReturnType<typeof customerListPageSchema.parse>;
  },
): Promise<Customer[]> {
  const services = servicesForCustomer();
  const uid = services.auth.currentUser!.uid;
  const callable = httpsCallable<{ afterId: string | null; includeOverviewPhoto: true; includeCatalogVersion?: true }, unknown>(services.functions, "listCustomers");
  const customers: Customer[] = [];
  let afterId: string | null = null;
  const seen = new Set<string>();
  do {
    assertCurrent?.();
    const data: unknown = (await callable({
      afterId, includeOverviewPhoto: true, ...protocol?.input,
    })).data;
    if (services.auth.currentUser?.uid !== uid) throw customerFailure("unauthenticated");
    assertCurrent?.();
    const result = (protocol ?? customerListPageSchema).parse(data);
    for (const customer of result.customers) {
      if (!seen.has(customer.customerId)) {
        customers.push(customer);
        seen.add(customer.customerId);
      }
    }
    // The server orders by document ID and the contract only permits ASCII IDs.
    // Reject backwards and repeated cursors without retaining every previous page.
    if (afterId && result.nextCursor && result.nextCursor <= afterId) throw customerFailure("unavailable");
    afterId = result.nextCursor;
    // Internal company scale is hundreds. Reject rather than silently truncate
    // an unexpectedly unbounded response or retain megabytes of sensitive data.
    if (afterId && customers.length >= 5_000) throw customerFailure("resource-exhausted");
  } while (afterId);
  return customers;
}
