import { normalizeCustomerName, type Customer } from "@/domain/customer";

const names = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });

export function compareCustomers(a: Customer, b: Customer, collator = names): number {
  return Number(a.status === "closed") - Number(b.status === "closed")
    || collator.compare(a.name, b.name) || a.customerId.localeCompare(b.customerId);
}

export function searchCustomers(customers: readonly Customer[], query: string): Customer[] {
  const needle = normalizeCustomerName(query);
  if (!needle) return [];
  const matches: Customer[][] = [[], [], [], [], []];
  for (const customer of customers) {
    const name = customer.normalizedName;
    const rank = name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2
      : customer.choseongName.startsWith(needle) ? 3 : customer.choseongName.includes(needle) ? 4 : -1;
    if (rank >= 0) matches[rank]!.push(customer);
  }
  return matches.flatMap((group) => group.sort(compareCustomers));
}

export function getPrimaryCustomerContact(customer: Pick<Customer, "contacts">) {
  return customer.contacts.find((contact) => contact.isPrimary) ?? customer.contacts[0] ?? null;
}

export function sanitizeCustomerPhone(value: string): string {
  const sanitized = value.trim().replace(/[() .-]/g, "");
  return /^\+?\d{3,20}$/.test(sanitized) ? sanitized : "";
}
