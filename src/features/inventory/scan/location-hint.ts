import { INVENTORY_LOCATIONS, INVENTORY_LOCATION_LABELS, type InventoryLocation, type InventoryProduct } from "@/domain/inventory";

export function receiptLocationHint({ quantityByLocation }: Pick<InventoryProduct, "quantityByLocation">, location: InventoryLocation) {
  if (quantityByLocation[location] > 0) return;
  const stocked = INVENTORY_LOCATIONS.filter(place => quantityByLocation[place] > 0);
  if (stocked.length) return `기존 재고 ${stocked.map(place => INVENTORY_LOCATION_LABELS[place]).join("·")} · 이번 입고 ${INVENTORY_LOCATION_LABELS[location]}`;
}
