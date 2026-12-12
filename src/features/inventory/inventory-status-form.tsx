"use client";
import { useId, useState } from "react";
import { BottomSheet, BottomSheetActions } from "@/components/ui/bottom-sheet";
import { GlassButton } from "@/components/ui/glass-button";
import type { InventoryProduct } from "@/domain/inventory";
import { useInventoryAction } from "./inventory-forms";
import { inventoryRepository } from "./inventory-repository";
import { INVENTORY_OFFLINE_DRAFT_MESSAGE } from "./use-inventory-connection";
import styles from "./inventory.module.css";

export default function InventoryStatusForm({ product, remove, onClose, onSaved }: { product: InventoryProduct; remove: boolean; onClose: () => void; onSaved: (product: InventoryProduct) => void }) {
  const id = useId(); const action = useInventoryAction(); const [reason, setReason] = useState("");
  const title = remove ? "품목 삭제" : product.status === "active" ? "품목 비활성화" : "품목 다시 활성화";
  return <BottomSheet open title={title} description={product.name} onClose={onClose} dismissible={!action.busy}><form id={id} onSubmit={(event) => { event.preventDefault(); const input = { productId: product.productId, expectedRevision: product.revision, refreshOnReplay: true, reason }; void action.run({ ...input, remove, status: product.status }, (requestId) => remove ? inventoryRepository.remove({ ...input, requestId }) : inventoryRepository.status({ ...input, requestId, status: product.status === "active" ? "inactive" : "active" }), onSaved); }} className={styles.sheet}><p className={styles.notice}>{remove ? "품목을 목록에서 제외해요. 재고 수량과 입출고·실사 기록은 보관되고, 처리한 직원이 이력에 남아요." : product.status === "active" ? "품목을 일반 목록에서 잠시 숨겨요. 재고와 기록은 그대로 보관되며, 필요할 때 다시 활성화할 수 있어요." : "보관된 재고와 기록을 유지하며 일반 목록에 다시 표시해요."}</p><label className={styles.field}>처리 사유{remove ? " (필수)" : ""}<textarea required={remove} rows={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} disabled={action.busy} /></label>{action.error ? <p className={styles.error} role="alert">{action.error}</p> : null}</form><BottomSheetActions busy={action.busy} className={styles.formActions ?? ""}>{!action.online ? <p role="alert">{INVENTORY_OFFLINE_DRAFT_MESSAGE}</p> : null}<GlassButton onClick={onClose} disabled={action.busy}>취소</GlassButton><GlassButton variant={remove ? "danger" : "primary"} form={id} type="submit" disabled={action.busy || !action.online}>{action.busy ? "처리 중…" : title}</GlassButton></BottomSheetActions></BottomSheet>;
}
