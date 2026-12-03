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

export async function listCustomerPages(assertCurrent?: () => void): Promise<Customer[]> {
  const services = servicesForCustomer();
  const uid = services.auth.currentUser!.uid;
  const callable = httpsCallable<{ afterId: string | null; includeOverviewPhoto: boolean }, unknown>(services.functions, "listCustomers");
  const customers: Customer[] = [];
  let afterId: string | null = null;
  const seen = new Set<string>();
  do {
    assertCurrent?.();
    const result = customerListPageSchema.parse((await callable({ afterId, includeOverviewPhoto: true })).data);
    if (services.auth.currentUser?.uid !== uid) throw customerFailure("unauthenticated");
    assertCurrent?.();
    for (const customer of result.customers) {
      if (!seen.has(customer.customerId)) {
        customers.push(customer);
        seen.add(customer.customerId);
      }
    }
    if (result.nextCursor === afterId && afterId !== null) throw new Error("Invalid cursor");
    afterId = result.nextCursor;
    // Internal company scale is hundreds. Reject rather than silently truncate
    // an unexpectedly unbounded response or retain megabytes of sensitive data.
    if (afterId && customers.length >= 5_000) throw customerFailure("resource-exhausted");
  } while (afterId);
  return customers;
}
