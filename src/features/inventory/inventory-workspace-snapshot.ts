import type { InventoryContext, InventoryProduct } from "@/domain/inventory";
import { RevalidationCoordinator, type RevalidationFreshness } from "@/lib/revalidation-coordinator";

import { InventoryListReconciler } from "./inventory-list-reconciler";
import type { InventoryLocationFilter } from "./inventory-model";

export type InventoryWorkspaceSnapshot = {
  catalog: null | {
    context: InventoryContext | null;
    products: InventoryProduct[];
    observedDate: string;
    freshness: RevalidationFreshness;
    complete: boolean;
  };
  ui: { location: InventoryLocationFilter; query: string; urgentOnly: boolean; showInactive: boolean; limit: number; scrollTop: number };
};

type InventorySessionEntry = {
  namespace: string;
  coordinator: RevalidationCoordinator;
  reconciler: InventoryListReconciler;
  snapshot: InventoryWorkspaceSnapshot;
  listeners: Set<(catalog: NonNullable<InventoryWorkspaceSnapshot["catalog"]>) => void>;
};

let entry: InventorySessionEntry | null = null;
let clearInventorySessionMemory: (() => void) | null = null;

export function registerInventorySessionMemoryClear(clear: () => void) { clearInventorySessionMemory = clear; }

export function getInventoryWorkspaceSession(namespace: string) {
  if (entry?.namespace !== namespace) {
    clearInventorySessionMemory?.();
    entry?.coordinator.invalidate();
    entry?.reconciler.dispose();
    entry = {
      namespace,
      coordinator: new RevalidationCoordinator(namespace),
      reconciler: new InventoryListReconciler(namespace),
      snapshot: { catalog: null, ui: { location: "all", query: "", urgentOnly: false, showInactive: false, limit: 60, scrollTop: 0 } },
      listeners: new Set(),
    };
  }
  return entry;
}

export function updateInventoryWorkspaceUi(namespace: string, ui: Partial<InventoryWorkspaceSnapshot["ui"]>) {
  const current = entry;
  if (!current || current.namespace !== namespace) return;
  current.snapshot = { ...current.snapshot, ui: { ...current.snapshot.ui, ...ui } };
}

export function commitInventoryCatalog(namespace: string, catalog: NonNullable<InventoryWorkspaceSnapshot["catalog"]>, expectedReconciler?: InventoryListReconciler) {
  const current = entry;
  if (!current || current.namespace !== namespace || expectedReconciler && current.reconciler !== expectedReconciler) return false;
  current.snapshot = { ...current.snapshot, catalog };
  for (const listener of current.listeners) listener(catalog);
  return true;
}

export function subscribeInventoryCatalog(namespace: string, listener: (catalog: NonNullable<InventoryWorkspaceSnapshot["catalog"]>) => void) {
  const current = entry;
  if (!current || current.namespace !== namespace) return () => undefined;
  current.listeners.add(listener);
  return () => current.listeners.delete(listener);
}

export function updateInventoryCatalogFreshness(namespace: string, freshness: RevalidationFreshness) {
  const current = entry;
  if (!current || current.namespace !== namespace) return;
  if (!current.snapshot.catalog) return;
  current.snapshot = { ...current.snapshot, catalog: { ...current.snapshot.catalog, freshness } };
}

export function updateInventorySnapshotProduct(namespace: string, product: InventoryProduct, reconciler = entry?.reconciler, wasListed = false) {
  const current = entry;
  if (!current?.snapshot.catalog || current.namespace !== namespace || current.reconciler !== reconciler) return;
  const old = current.snapshot.catalog.products;
  const index = old.findIndex(item => item.productId === product.productId);
  const listed = old[index];
  if (wasListed && !listed) return;
  if (listed && (listed.stockRevision > product.stockRevision || listed.revision > product.revision)) return;
  if (!current.reconciler.record(namespace, product)) return;
  const products = old.slice();
  if (product.status === "deleted") {
    if (index < 0) return;
    products.splice(index, 1);
  } else products[index < 0 ? old.length : index] = product;
  current.snapshot = { ...current.snapshot, catalog: { ...current.snapshot.catalog, products } };
  return products;
}

export function updateInventorySnapshotContext(namespace: string, context: InventoryContext, observedDate: string) {
  const current = entry;
  if (!current || current.namespace !== namespace) return;
  if (!current.snapshot.catalog) return;
  current.snapshot = { ...current.snapshot, catalog: { ...current.snapshot.catalog, context, observedDate } };
}

export function clearInventoryWorkspaceSnapshot(namespace?: string) {
  if (!entry || namespace && entry.namespace !== namespace) return;
  clearInventorySessionMemory?.();
  entry.coordinator.invalidate();
  entry.reconciler.dispose();
  entry = null;
}

export function discardInventoryWorkspaceCatalog(namespace: string) {
  if (!entry || entry.namespace !== namespace) return;
  clearInventorySessionMemory?.();
  entry.coordinator.invalidate();
  entry.reconciler.dispose();
  entry.reconciler = new InventoryListReconciler(namespace);
  entry.snapshot = { catalog: null, ui: { location: "all", query: "", urgentOnly: false, showInactive: false, limit: 60, scrollTop: 0 } };
}
