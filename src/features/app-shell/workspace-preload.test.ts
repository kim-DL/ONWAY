import { beforeEach, describe, expect, it, vi } from "vitest";

const workspaces = vi.hoisted(() => ({ inventory: vi.fn(), photos: vi.fn(), directory: vi.fn(), photosEnabled: true }));
vi.mock("@/features/delivery-photos/delivery-photo-feature", () => ({
  get DELIVERY_PHOTOS_ENABLED() { return workspaces.photosEnabled; },
}));
vi.mock("@/features/inventory/inventory-workspace", () => ({ InventoryWorkspace: workspaces.inventory }));
vi.mock("@/features/delivery-photos/delivery-photo-workspace", () => ({ DeliveryPhotoWorkspace: workspaces.photos }));
vi.mock("@/features/customers/customer-workspace", () => ({ CustomerWorkspace: workspaces.directory }));

beforeEach(() => {
  vi.resetModules();
  workspaces.photosEnabled = true;
});

describe("workspace preparation during mode feedback", () => {
  it("loads only the requested workspace code and never mounts a screen", async () => {
    const { prepareWorkspace, inventoryCode, photoCode, customerCode } = await import("./workspace-preload");
    prepareWorkspace("delivery");
    prepareWorkspace("sales");
    await vi.dynamicImportSettled();
    expect(inventoryCode.loaded()).toBeUndefined();
    prepareWorkspace("inventory");
    prepareWorkspace("inventory");
    expect(inventoryCode.load()).toBe(inventoryCode.load());
    await vi.dynamicImportSettled();
    expect(inventoryCode.loaded()).toBe(workspaces.inventory);
    expect(photoCode.loaded()).toBeUndefined();
    expect(customerCode.loaded()).toBeUndefined();
    expect(workspaces.inventory).not.toHaveBeenCalled();
  });

  it.each([true, false])("prepares the correct customer home when delivery photos are enabled=%s", async enabled => {
    workspaces.photosEnabled = enabled;
    const { prepareWorkspace, inventoryCode, photoCode, customerCode } = await import("./workspace-preload");
    prepareWorkspace("customer");
    await vi.dynamicImportSettled();
    expect(photoCode.loaded()).toBe(enabled ? workspaces.photos : undefined);
    expect(customerCode.loaded()).toBe(enabled ? undefined : workspaces.directory);
    expect(inventoryCode.loaded()).toBeUndefined();
    expect(workspaces.photos).not.toHaveBeenCalled();
    expect(workspaces.directory).not.toHaveBeenCalled();
  });
});
