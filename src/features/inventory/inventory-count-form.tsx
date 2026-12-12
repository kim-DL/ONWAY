"use client";

import { useId, useState, type FormEvent } from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { INVENTORY_LOCATION_LABELS, INVENTORY_MAX_QUANTITY, type InventoryContext, type InventoryLocation, type InventoryProduct, type InventoryProductDetail } from "@/domain/inventory";
import { inventoryLotDateLabel, inventoryUnitDisplayLabel } from "./inventory-model";
import { inventoryRepository } from "./inventory-repository";
import { FormFooter, useInventoryAction } from "./inventory-forms";
import styles from "./inventory.module.css";
import formStyles from "./inventory-form.module.css";

export default function InventoryCountForm({ detail, location, context: initialContext, calendarReady = true, countMode = false, continueAfterSave = false, onClose, onSaved, onMovement }: { detail: InventoryProductDetail; location: InventoryLocation; context: InventoryContext; calendarReady?: boolean; countMode?: boolean; continueAfterSave?: boolean; onClose: () => void; onMovement?: (kind: "adjust", lotId: string) => void; onSaved: (product: InventoryProduct, detail?: InventoryProductDetail) => void }) {
  const id = useId(); const action = useInventoryAction();
  const [choosing, setChoosing] = useState(false);
  const [context] = useState(initialContext);
  const cycleChanged = context.cycle.cycleId !== initialContext.cycle.cycleId;
  const lots = detail.lots.filter((lot) => lot.locationId === location && lot.quantity > 0).sort((a, b) => (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999"));
  const counts = lots.map((lot) => ({ lotId: lot.lotId, quantity: lot.quantity }));
  const validCounts = counts.every((count) => Number.isSafeInteger(count.quantity) && count.quantity >= 0 && count.quantity <= INVENTORY_MAX_QUANTITY);
  const total = counts.reduce((sum, count) => sum + count.quantity, 0);
  const quantitiesReady = validCounts && total <= INVENTORY_MAX_QUANTITY && total === detail.product.quantityByLocation[location];
  const size = detail.product.boxPackSize;
  const unit = inventoryUnitDisplayLabel(detail.product.unitLabel);
  const equivalent = size && size > 1 && total >= size
    ? Math.floor(total / size).toLocaleString("ko-KR") + "박스" + (total % size ? " + 낱개 " + (total % size).toLocaleString("ko-KR") + (unit === "낱개" ? "개" : unit) : "")
    : "";
  const canSubmit = !action.busy && action.online && countMode && calendarReady && !cycleChanged && initialContext.canWrite && detail.product.status === "active" && quantitiesReady;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || choosing) return;
    const input = { productId: detail.product.productId, locationId: location, cycleId: context.cycle.cycleId, expectedStockRevision: detail.product.stockRevision, counts, reason: "", matchOnly: true, includeDetail: true };
    void action.run(input, (requestId) => inventoryRepository.count({ ...input, requestId }), (result) => onSaved(result.product, result.replayed ? undefined : result.detail));
  }
  return <BottomSheet open title="실물 수량 확인" description={`${detail.product.name} · ${INVENTORY_LOCATION_LABELS[location]} · ${context.cycle.startDate} 실사${continueAfterSave ? " · 저장 후 다음 미확인 재고로 이동" : ""}`} onClose={onClose} dismissible={!action.busy}><form id={id} onSubmit={submit} className={styles.sheet}>
    <p className={formStyles.confirmQuestion} style={{ wordBreak: "keep-all" }}>{choosing ? "수량을 조정할 유통기한을 선택해주세요." : lots.length > 1 ? "유통기한별 재고가 실제 수량과 일치하나요?" : "재고 수량과 실제 수량이 일치하나요?"}</p>
    {quantitiesReady && (lots.length > 1 || equivalent) && <div className={formStyles.confirmQuestion}>
      합계 {total.toLocaleString("ko-KR")}{unit}{equivalent && <div className={styles.muted}>박스 환산 {equivalent}</div>}
    </div>}
    {cycleChanged ? <p role="alert" className={styles.error}>새 실사 기간이 시작됐어요. 이 창을 닫고 실물 확인을 다시 열어주세요.</p> : !countMode ? <p role="alert" className={styles.error}>목록 옵션에서 재고조사를 켠 뒤 확인해주세요.</p> : !calendarReady ? <p role="alert" className={styles.error}>날짜 기준을 다시 확인하고 있어요. 확인이 끝나면 저장할 수 있어요.</p> : !quantitiesReady ? <p role="alert" className={styles.error}>최신 재고를 다시 불러온 뒤 확인해주세요.</p> : null}
    {choosing ? lots.map(lot => <GlassButton key={lot.lotId} disabled={!canSubmit}
      aria-label={`${inventoryLotDateLabel(lot)} ${lot.label} ${lot.quantity}${unit} 수량 조정`}
      style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}
      onClick={() => { if (canSubmit) onMovement?.("adjust", lot.lotId); }}>
      {inventoryLotDateLabel(lot)} {lot.label} · {lot.quantity.toLocaleString("ko-KR")}{unit} 조정
    </GlassButton>) : lots.length ? <ul className={formStyles.countList} aria-label="확인할 유통기한별 재고">{lots.map((lot) => <li key={lot.lotId}><span>{inventoryLotDateLabel(lot)}{lot.label ? <small>{lot.label}</small> : null}</span><strong>{lot.quantity.toLocaleString("ko-KR")} <small>{unit}</small></strong></li>)}</ul> : <div className={formStyles.zeroCount}><strong>0 <small>{unit}</small></strong><p>실제 재고도 없는지 확인해주세요.</p></div>}
    {onMovement && lots.length > 0 && !choosing && <GlassButton disabled={!canSubmit} onClick={() => {
      if (!canSubmit) return;
      if (lots.length === 1) onMovement("adjust", lots[0]!.lotId);
      else setChoosing(true);
    }}>수량이 달라요</GlassButton>}
    {action.error ? <p role="alert" className={styles.error}>{action.error}</p> : null}
  </form>{choosing ? <GlassButton onClick={() => setChoosing(false)}>수량 확인으로 돌아가기</GlassButton> : <FormFooter id={id} busy={action.busy} disabled={!canSubmit} onClose={onClose} label={lots.length > 1 ? "수량 일치 · 실사 완료" : "일치 확인"} />}</BottomSheet>;
}
