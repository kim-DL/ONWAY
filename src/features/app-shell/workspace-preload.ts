import { DELIVERY_PHOTOS_ENABLED } from "@/features/delivery-photos/delivery-photo-feature";
import type { WorkMode } from "./shell-policy";

// Only cache component code. Session checks, data reads and subscriptions
// still belong to the mounted workspace after navigation is confirmed.
function workspaceCode<T>(importComponent: () => Promise<T>) {
  let component: T | undefined;
  let pending: Promise<T> | undefined;
  function load() {
    pending ??= importComponent().then((value) => {
      component = value;
      return value;
    }, (error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  }
  return {
    load,
    loaded: () => component,
    prepare() { void load().catch(() => {}); },
  };
}

export type WorkspaceCode<T> = ReturnType<typeof workspaceCode<T>>;

export const inventoryCode = workspaceCode(() => import("@/features/inventory/inventory-workspace").then(m => m.InventoryWorkspace));
export const photoCode = workspaceCode(() => import("@/features/delivery-photos/delivery-photo-workspace").then(m => m.DeliveryPhotoWorkspace));
export const customerCode = workspaceCode(() => import("@/features/customers/customer-workspace").then(m => m.CustomerWorkspace));

export function prepareWorkspace(mode: WorkMode) {
  if (mode === "inventory") inventoryCode.prepare();
  if (mode === "customer") (DELIVERY_PHOTOS_ENABLED ? photoCode : customerCode).prepare();
}
