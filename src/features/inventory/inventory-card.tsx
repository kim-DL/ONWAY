import { memo, useId } from "react";
import { StatusBadge } from "@/components/ui/status-badge";
import { INVENTORY_LOCATION_LABELS, type InventoryContext, type InventoryProduct } from "@/domain/inventory";
import { INVENTORY_COUNT_LABELS, inventoryCountBadgeState, inventoryExpiryGroupCount, inventoryExpiryLabel, inventoryLastCount, inventoryScopeIsUrgent, inventoryScope, inventoryUnitDisplayLabel, type InventoryLocationFilter } from "./inventory-model";
import styles from "./inventory.module.css";
import { inventoryProductFocusId } from "./inventory-focus";
import { InventoryIcon } from "./inventory-icon";

export const InventoryCard = memo(function InventoryCard({ product, location, context, countMode = false, onOpen }: { product: InventoryProduct; location: InventoryLocationFilter; context: InventoryContext | null; countMode?: boolean; onOpen: (product: InventoryProduct) => void }) {
  const statusId = useId();
  const countState = inventoryCountBadgeState(product, location, context, countMode);
  const { quantity, expiryDate, locations } = inventoryScope(product, location);
  const lastCount = inventoryLastCount(product, locations, context?.today);
  const urgent = !!context && inventoryScopeIsUrgent(product, location, context.today, context.settings.urgentDays);
  const expiryGroups = inventoryExpiryGroupCount(product, location);
  const unitLabel = inventoryUnitDisplayLabel(product.unitLabel);
  const metadata = [locations.map((item) => INVENTORY_LOCATION_LABELS[item]).join("/"), product.manufacturer].filter(Boolean).join(" · ");
  const showIndicator = !!context && (countMode || context.today === context.cycle.startDate);
  return <article data-count-state={countState ?? undefined} data-count-indicator={showIndicator && countState ? countState : undefined}>
    <button id={inventoryProductFocusId(product.productId)} type="button" className={styles.productButton} onClick={() => onOpen(product)} aria-label={`${product.name}, ${quantity} ${unitLabel}, 상세 보기`} aria-describedby={context || lastCount || product.status !== "active" ? statusId : undefined}>
      {showIndicator ? <span className={styles.countIndicator} data-state={countState ?? "none"} aria-hidden="true">{countState ? <InventoryIcon name={countState === "done" ? "confirmed" : countState} /> : null}</span> : null}
      <span className={styles.productBody} id={statusId}>
        <span className={styles.cardTitle}>{product.name}</span>
        <span className={styles.cardMeta}>{metadata}</span>
        <span className={styles.cardDetails}>
          {quantity === 0
            ? <StatusBadge tone="attention">재고 없음</StatusBadge>
            : <span>{expiryDate ? `유통기한 ${expiryDate.replaceAll("-", ".")}` : "유통기한 미등록"}</span>}
          {expiryGroups !== null && expiryGroups > 1 ? <span>유통기한별 수량 {expiryGroups}</span> : null}
          {urgent && context ? <span className={styles.rowUrgent}>{inventoryExpiryLabel(expiryDate, context.today)}</span> : null}
          {countState === "done"
            ? <StatusBadge tone="success" data-state="done">{lastCount ? lastCount.date + " 확인" : "확인"}</StatusBadge>
            : countState && <span className={styles.rowStatus} data-state={countState}>{INVENTORY_COUNT_LABELS[countState]}</span>}
          {countState !== "done" && lastCount && <span>{lastCount.label}</span>}
          {product.status !== "active" && <span>비활성 품목</span>}
        </span>
      </span>
      <span className={styles.cardStock}><strong>{quantity.toLocaleString("ko-KR")}</strong><span>{unitLabel}</span></span>
    </button>
  </article>;
});
