import type { Customer } from "@/domain/customer";
import { RevalidationCoordinator, type RevalidationFreshness } from "@/lib/revalidation-coordinator";
import { clearCustomerDirectoryRegionCache } from "./customer-directory-region-cache";

export type CustomerWorkspaceSnapshot = {
  catalog: null | {
    customers: Customer[];
    freshness: RevalidationFreshness;
    version?: string;
  };
  ui: { query: string; searchOpen: boolean; scrollTop: number; limit: number };
};

type CustomerSessionEntry = {
  namespace: string;
  coordinator: RevalidationCoordinator;
  snapshot: CustomerWorkspaceSnapshot;
  writeGeneration: number;
};

let entry: CustomerSessionEntry | null = null;

function emptySnapshot(): CustomerWorkspaceSnapshot {
  return { catalog: null, ui: { query: "", searchOpen: false, scrollTop: 0, limit: 32 } };
}

export function getCustomerWorkspaceSession(namespace: string) {
  if (entry?.namespace !== namespace) {
    clearCustomerWorkspaceSnapshot();
    entry = {
      namespace,
      coordinator: new RevalidationCoordinator(namespace),
      snapshot: emptySnapshot(),
      writeGeneration: 0,
    };
  }
  return entry;
}

export function isCurrentCustomerWorkspaceSession(session: CustomerSessionEntry) {
  return entry === session;
}

export function readCustomerWorkspaceSnapshot(namespace: string) {
  return getCustomerWorkspaceSession(namespace).snapshot;
}

export function updateCustomerWorkspaceUi(namespace: string, ui: Partial<CustomerWorkspaceSnapshot["ui"]>) {
  const current = entry;
  if (!current || current.namespace !== namespace) return;
  current.snapshot = { ...current.snapshot, ui: { ...current.snapshot.ui, ...ui } };
}

export function beginCustomerCatalogRead(namespace: string) {
  return entry?.namespace === namespace ? entry.writeGeneration : null;
}

export function commitCustomerCatalogRead(namespace: string, customers: Customer[], expectedWriteGeneration: number | null, version?: string) {
  const current = entry;
  if (!current || current.namespace !== namespace || expectedWriteGeneration === null) return null;
  if (current.writeGeneration !== expectedWriteGeneration) return current.snapshot.catalog?.customers ?? null;
  current.snapshot = { ...current.snapshot, catalog: { customers, freshness: "fresh", ...(version && { version }) } };
  return customers;
}

export function updateCustomerCatalogFreshness(namespace: string, freshness: RevalidationFreshness) {
  const current = entry;
  if (!current || current.namespace !== namespace) return;
  if (!current.snapshot.catalog) return;
  current.snapshot = { ...current.snapshot, catalog: { ...current.snapshot.catalog, freshness } };
}

export function acceptCustomerWorkspaceWrite(namespace: string, customer: Customer) {
  const current = entry;
  if (!current || current.namespace !== namespace) return;
  current.writeGeneration += 1;
  if (!current.snapshot.catalog) return;
  const customers = [...current.snapshot.catalog.customers];
  const index = customers.findIndex((item) => item.customerId === customer.customerId);
  if (index < 0) customers.push(customer);
  else customers[index] = customer;
  current.snapshot = { ...current.snapshot, catalog: { ...current.snapshot.catalog, customers } };
}

export function clearCustomerWorkspaceSnapshot(namespace?: string) {
  clearCustomerDirectoryRegionCache(namespace);
  if (!entry || namespace && entry.namespace !== namespace) return;
  entry.coordinator.invalidate();
  entry.snapshot = emptySnapshot();
  entry = null;
}

export function discardCustomerWorkspaceCatalog(namespace: string) {
  clearCustomerDirectoryRegionCache(namespace);
  if (!entry || entry.namespace !== namespace) return;
  entry.coordinator.invalidate();
  entry.snapshot = emptySnapshot();
  entry.writeGeneration += 1;
}
