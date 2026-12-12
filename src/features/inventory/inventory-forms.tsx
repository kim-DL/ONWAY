"use client";
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BottomSheet, BottomSheetActions } from "@/components/ui/bottom-sheet";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { INVENTORY_LOCATIONS, INVENTORY_LOCATION_LABELS, INVENTORY_MAX_QUANTITY, inventoryLotDraftSchema, type InventoryContext, type InventoryLocation, type InventoryLot, type InventoryLotDraft, type InventoryProduct, type InventoryProductDetail, type InventoryMovementInput, type InventoryPackageQuantity } from "@/domain/inventory";
import { inventoryLotDateLabel, inventoryTransferPreview, inventoryUnitDisplayLabel } from "./inventory-model";
import { inventoryRepository, inventoryErrorMessage } from "./inventory-repository";
import { INVENTORY_OFFLINE_DRAFT_MESSAGE, useInventoryConnection } from "./use-inventory-connection";
import { receiptLocationHint } from "./scan/location-hint";
import { InventoryExpiryField } from "./inventory-expiry-field";
import { isInventoryInputDate } from "./inventory-date-field";
import styles from "./inventory.module.css";
import formStyles from "./inventory-form.module.css";
import { getLoadedInventoryProductEditor, loadInventoryProductEditor } from "./inventory-editor-loader";
import { getFirebaseClientServices } from "@/lib/firebase/client";
import { inventoryAccessGeneration, inventoryAuthenticationError } from "./inventory-access-boundary";

import { QuantityFields } from "./inventory-quantity-fields";
export { QuantityFields } from "./inventory-quantity-fields";

const SettingsForm = lazy(() => import("./inventory-settings-form"));
const InventoryProductEditorImpl = lazy(loadInventoryProductEditor);

export function useInventoryAction() {
  const online = useInventoryConnection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const alive = useRef(true);
  const lifecycle = useRef(0);
  const request = useRef({ signature: "", id: "" });
  useEffect(() => {
    alive.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!pending.current) return;
      event.preventDefault(); event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { alive.current = false; lifecycle.current += 1; window.removeEventListener("beforeunload", beforeUnload); };
  }, []);
  async function run<T>(payload: unknown, action: (requestId: string, assertCurrent: () => void) => Promise<T>, success: (result: T) => void) {
    if (pending.current || !alive.current) return;
    // Recheck at the action boundary as an offline event may precede React's render.
    if (typeof navigator !== "undefined" && !navigator.onLine) { setError(INVENTORY_OFFLINE_DRAFT_MESSAGE); return; }
    const signature = JSON.stringify(payload);
    if (request.current.signature !== signature || !request.current.id) request.current = { signature, id: crypto.randomUUID() };
    pending.current = true; setBusy(true); setError("");
    const generation = inventoryAccessGeneration();
    const mountedGeneration = lifecycle.current;
    const uid = getFirebaseClientServices()?.auth.currentUser?.uid;
    // Async preparation can finish after this form or its authenticated session
    // ends. Recheck before each subsequent network operation, not only onSaved.
    const assertCurrent = () => {
      if (!alive.current || lifecycle.current !== mountedGeneration || inventoryAccessGeneration() !== generation || getFirebaseClientServices()?.auth.currentUser?.uid !== uid) {
        throw inventoryAuthenticationError();
      }
    };
    try { const result = await action(request.current.id, assertCurrent); assertCurrent(); success(result); }
    catch (cause) { if (alive.current) setError(inventoryErrorMessage(cause)); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  return { busy, error, run, online };
}

export function FormFooter({ id, busy, disabled = false, label, onClose, children }: { id: string; busy: boolean; disabled?: boolean; label: string; onClose: () => void; children?: ReactNode }) {
  const online = useInventoryConnection();
  return <BottomSheetActions busy={busy} className={styles.formActions ?? ""}>{!online ? <p role="alert">{INVENTORY_OFFLINE_DRAFT_MESSAGE}</p> : null}{children}<GlassButton disabled={busy} onClick={onClose}>취소</GlassButton><GlassButton variant="primary" type="submit" form={id} disabled={busy || disabled || !online}>{busy ? "저장 중…" : label}</GlassButton></BottomSheetActions>;
}
export function validLotDraft(draft: InventoryLotDraft, allowLegacy = false) { return (allowLegacy || draft.expiryState !== "not_applicable") && inventoryLotDraftSchema.safeParse(draft).success && (draft.expiryState !== "dated" || isInventoryInputDate(draft.expiryDate ?? "")); }
export type InventoryProductEditorProps = { product: InventoryProduct | null; location: InventoryLocation; canCreateManufacturer?: boolean; canManageManufacturers?: boolean; scanPanel?: import("./scan/editor-types").ScanSlot; onClose: () => void; onSaved: (product: InventoryProduct, detail?: InventoryProductDetail) => void };
export function OpeningInventoryForm({ title, onClose }: { title: string; onClose: () => void }) {
  return <BottomSheet open title={title} onClose={onClose}><p role="status" className={styles.muted}>화면 여는 중</p></BottomSheet>;
}
export function InventoryProductEditor(props: InventoryProductEditorProps) {
  // Latch the component type for this form's lifetime. Switching a mounted lazy
  // editor to its resolved component would discard the employee's draft.
  const [Editor] = useState(() => getLoadedInventoryProductEditor() ?? InventoryProductEditorImpl);
  return <Suspense fallback={<OpeningInventoryForm title={props.scanPanel ? "AI 스캔 등록" : props.product ? "품목 정보 수정" : "새 품목 등록"} onClose={props.onClose} />}><Editor {...props} /></Suspense>;
}

export function LotFields({ draft, onChange, onReadingChange, disabled, dateLabel = "유통기한 날짜", compact = false }: { draft: InventoryLotDraft; onChange: (draft: InventoryLotDraft) => void; onReadingChange: (busy: boolean) => void; disabled: boolean; dateLabel?: string; compact?: boolean }) {
  const id = useId();
  return <><div className={formStyles.expiryFields}><fieldset className={formStyles.expiryStatus} disabled={disabled}><legend>유통기한 상태</legend><div>{(["dated", "unknown"] as const).map((state) => <label key={state}><input type="radio" name={`${id}-expiry-state`} value={state} checked={draft.expiryState === state} onChange={() => onChange({ ...draft, expiryState: state, expiryDate: state === "dated" ? draft.expiryDate ?? "" : null })} /><span>{state === "dated" ? "날짜 입력" : "미확인"}</span></label>)}</div></fieldset>{draft.expiryState === "not_applicable" ? <p className={styles.muted}>기존 ‘해당 없음’ 기록을 유지하고 있어요. 바꾸려면 위에서 상태를 선택해주세요.</p> : null}{draft.expiryState === "dated" ? <InventoryExpiryField onReadingChange={onReadingChange} label={dateLabel} value={draft.expiryDate ?? ""} onChange={(value) => onChange({ ...draft, expiryDate: value })} disabled={disabled} /> : null}</div>{!compact ? <details><summary className={styles.label}>추가 구분명 (선택)</summary><label className={styles.field}>재고 구분명<input maxLength={200} placeholder="예: 9월 첫 입고" value={draft.label} onChange={(event) => onChange({ ...draft, label: event.target.value })} disabled={disabled} /></label></details> : null}</>;
}
export const blankLot: InventoryLotDraft = { label: "", expiryState: "dated", expiryDate: "" };
const lotOption = (lot: InventoryLot, product: InventoryProduct) => `${inventoryLotDateLabel(lot)} · ${lot.quantity.toLocaleString("ko-KR")} ${inventoryUnitDisplayLabel(product.unitLabel)}${lot.label ? ` · ${lot.label}` : ""}`;

export function InventoryMovementForm({ detail, location, kind, initialLotId, inspectionCycleId, initialLotDraft, onLocationChange, onClose, onSaved }: { detail: InventoryProductDetail; location: InventoryLocation; kind: InventoryMovementInput["kind"]; initialLotId?: string; inspectionCycleId?: string; initialLotDraft?: InventoryLotDraft; onLocationChange?: (location: InventoryLocation) => void; onClose: () => void; onSaved: (product: InventoryProduct, detail?: InventoryProductDetail) => void }) {
  const id = useId(); const action = useInventoryAction();
  const lots = detail.lots.filter((lot) => lot.locationId === location).sort((a, b) => (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999"));
  const [lotId, setLotId] = useState(initialLotId ?? (kind === "receive" ? "" : lots[0]?.lotId ?? ""));
  const [quantity, setQuantity] = useState(kind === "adjust" ? lots.find((lot) => lot.lotId === (initialLotId ?? lots[0]?.lotId))?.quantity ?? Number.NaN : Number.NaN);
  const [draft, setDraft] = useState<InventoryLotDraft>(initialLotDraft ?? blankLot);
  const [readingExpiry, setReadingExpiry] = useState(false);
  const [packageQuantity, setPackageQuantity] = useState<InventoryPackageQuantity | undefined>();
  const [toLocation, setToLocation] = useState<InventoryLocation | "">("");
  const title = kind === "receive" ? "입고 기록" : kind === "issue" ? "출고 기록" : kind === "transfer" ? "보관 장소 이동" : "수량 조정";
  const selectedLot = lots.find((lot) => lot.lotId === lotId);
  const locationHint = onLocationChange && kind === "receive" && receiptLocationHint(detail.product, location);
  const transferPreview = inventoryTransferPreview(detail.product, selectedLot, location, toLocation, quantity);
  const validQuantity = Number.isSafeInteger(quantity) && quantity >= (kind === "adjust" ? 0 : 1) && quantity <= INVENTORY_MAX_QUANTITY;
  const canSubmit = !readingExpiry && validQuantity && (initialLotId === undefined || initialLotId === lotId) && (kind === "receive" && !lotId && initialLotId === undefined ? validLotDraft(draft) : !!selectedLot) && (kind !== "issue" || quantity <= (selectedLot?.quantity ?? 0)) && (kind !== "transfer" || !!transferPreview);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    const input: Omit<InventoryMovementInput, "requestId"> = { productId: detail.product.productId, expectedStockRevision: detail.product.stockRevision, kind, locationId: location, lotId: lotId || null, quantity, ...(packageQuantity ? { packageQuantity } : {}), reason: "", includeDetail: true, ...(inspectionCycleId ? { inspectionCycleId } : {}), ...(kind === "receive" && !lotId ? { newLot: draft } : {}), ...(kind === "transfer" && toLocation ? { toLocationId: toLocation } : {}) };
    void action.run(input, (requestId) => inventoryRepository.movement({ ...input, requestId }), (result) => onSaved(result.product, result.replayed ? undefined : result.detail));
  }
  return <BottomSheet open title={title} description={`${detail.product.name} · ${INVENTORY_LOCATION_LABELS[location]}`} onClose={onClose} dismissible={!action.busy}><form id={id} className={styles.sheet} onSubmit={submit}>
    {onLocationChange && kind === "receive" && <label className={styles.field}>이번 입고 보관 장소<select value={location} disabled={action.busy} onChange={event => { setLotId(""); onLocationChange(event.target.value as InventoryLocation); }}>{INVENTORY_LOCATIONS.map(item => <option key={item} value={item}>{INVENTORY_LOCATION_LABELS[item]}</option>)}</select></label>}
    {locationHint && <p className={styles.notice} role="status">{locationHint}</p>}
    {initialLotId === undefined && (kind === "receive" || lots.length > 1) ? <label className={styles.field}>유통기한 선택<select value={lotId} required={kind !== "receive"} onChange={(event) => { const nextId = event.target.value; setLotId(nextId); setPackageQuantity(undefined); setQuantity(kind === "adjust" ? lots.find((lot) => lot.lotId === nextId)?.quantity ?? Number.NaN : Number.NaN); }} disabled={action.busy}>{kind === "receive" ? <option value="">새 유통기한으로 추가</option> : null}{lots.map((lot) => <option key={lot.lotId} value={lot.lotId}>{lotOption(lot, detail.product)}</option>)}</select></label> : selectedLot ? <div className={styles.notice}><strong>{inventoryLotDateLabel(selectedLot)}</strong><p className={styles.muted}>현재 {selectedLot.quantity.toLocaleString("ko-KR")} {inventoryUnitDisplayLabel(detail.product.unitLabel)}</p>{selectedLot.label ? <details><summary>추가 구분명</summary><p className={styles.muted}>{selectedLot.label}</p></details> : null}</div> : <p role="status" className={styles.notice}>{initialLotId === undefined ? "이 장소에는 처리할 재고가 없어요." : "선택한 재고를 다시 확인해주세요. 창을 닫고 다시 열어주세요."}</p>}
    {kind === "receive" && !lotId && initialLotId === undefined ? <LotFields key={location} onReadingChange={setReadingExpiry} draft={draft} onChange={setDraft} disabled={action.busy} /> : null}
    {kind === "transfer" ? <label className={styles.field}>도착 보관 장소<select required value={toLocation} disabled={action.busy} onChange={(event) => setToLocation(event.target.value as InventoryLocation | "")}><option value="">이동할 장소 선택</option>{INVENTORY_LOCATIONS.filter((item) => item !== location).map((item) => <option key={item} value={item}>{INVENTORY_LOCATION_LABELS[item]}</option>)}</select></label> : null}
    {kind === "transfer" ? <p className={styles.muted}>유통기한을 유지하며, 전체 재고 수량은 바뀌지 않아요.</p> : null}
    <QuantityFields key={`${kind}:${lotId}`} product={detail.product} value={quantity} onChange={(total, packages) => { setQuantity(total); setPackageQuantity(packages); }} disabled={action.busy} minimum={kind === "adjust" ? 0 : 1} label={kind === "adjust" ? "조정 후 최종 수량" : kind === "issue" ? "출고 수량" : kind === "transfer" ? "이동 수량" : "입고 수량"} />
    {kind === "transfer" ? <div aria-live="polite" className={styles.notice}>{transferPreview && toLocation ? <><strong>이동 후 장소별 수량</strong><p className={styles.muted}>{INVENTORY_LOCATION_LABELS[location]}: {detail.product.quantityByLocation[location]} → {transferPreview.sourceAfter} {inventoryUnitDisplayLabel(detail.product.unitLabel)}</p><p className={styles.muted}>{INVENTORY_LOCATION_LABELS[toLocation]}: {detail.product.quantityByLocation[toLocation]} → {transferPreview.destinationAfter} {inventoryUnitDisplayLabel(detail.product.unitLabel)}</p></> : <span>도착 장소와 이동 수량을 입력해주세요.</span>}</div> : null}
    {kind === "issue" && quantity > (selectedLot?.quantity ?? 0) ? <p role="alert" className={styles.error}>현재 재고보다 많이 출고할 수 없어요.</p> : null}
    {action.error ? <p role="alert" className={styles.error}>{action.error}</p> : null}
  </form><FormFooter id={id} busy={action.busy} disabled={!canSubmit} onClose={onClose} label={title} /></BottomSheet>;
}

export const loadCountForm = () => import("./inventory-count-form");
const CountForm = lazy(loadCountForm);
export function InventoryCountForm(props: React.ComponentProps<typeof CountForm>) {
  return <Suspense fallback={<OpeningInventoryForm title="실물 수량 확인" onClose={props.onClose} />}><CountForm {...props} /></Suspense>;
}

export function InventoryLotEditor({ detail, lot, onClose, onSaved, onMovement }: { detail: InventoryProductDetail; lot: InventoryLot; onClose: () => void; onSaved: (product: InventoryProduct, detail?: InventoryProductDetail) => void; onMovement?: (kind: "receive" | "issue" | "adjust", lotId: string) => void }) {
  const id = useId(); const action = useInventoryAction();
  const [draft, setDraft] = useState<InventoryLotDraft>({ label: lot.label, expiryDate: lot.expiryDate, expiryState: lot.expiryState });
  const dirty = draft.label !== lot.label || draft.expiryState !== lot.expiryState || draft.expiryDate !== lot.expiryDate;
  const [readingExpiry, setReadingExpiry] = useState(false);
  const valid = !readingExpiry && validLotDraft(draft, lot.expiryState === "not_applicable" && draft.expiryState === "not_applicable");
  const moveDisabled = action.busy || !action.online || dirty || detail.product.status !== "active";
  return <BottomSheet open title="유통기한 수정" onClose={onClose} dismissible={!action.busy}><form id={id} className={styles.sheet} onSubmit={(event) => { event.preventDefault(); if (!valid || !dirty) return; const input = { productId: detail.product.productId, lotId: lot.lotId, expectedStockRevision: detail.product.stockRevision, draft, reason: "", includeDetail: true }; void action.run(input, (requestId) => inventoryRepository.updateLot({ ...input, requestId }), (result) => onSaved(result.product, result.replayed ? undefined : result.detail)); }}><LotFields key={lot.lotId} onReadingChange={setReadingExpiry} draft={draft} onChange={setDraft} disabled={action.busy} />{action.error ? <p className={styles.error} role="alert">{action.error}</p> : null}</form><FormFooter id={id} busy={action.busy} disabled={!valid || !dirty} onClose={onClose} label="변경 저장">{onMovement ? <div className={formStyles.lotActions}>{dirty ? <p role="status">날짜 변경을 먼저 저장해주세요.</p> : null}<div role="group" aria-label="이 유통기한 재고 관리">{([{ kind: "issue", label: "출고", icon: "arrow-up" }, { kind: "receive", label: "입고", icon: "arrow-down" }, { kind: "adjust", label: "조정", icon: "settings" }] as const).map(({ kind, label, icon }) => <GlassButton key={kind} className={formStyles[kind]} disabled={moveDisabled || (kind === "issue" && lot.quantity <= 0)} onClick={() => { if (!moveDisabled && !(kind === "issue" && lot.quantity <= 0)) onMovement(kind, lot.lotId); }}><Icon name={icon} size={17} />{label}</GlassButton>)}</div></div> : null}</FormFooter></BottomSheet>;
}

const StatusForm = lazy(() => import("./inventory-status-form"));
export function InventoryStatusForm(props: React.ComponentProps<typeof StatusForm>) {
  return <Suspense fallback={<OpeningInventoryForm title="품목 상태 변경" onClose={props.onClose} />}><StatusForm {...props} /></Suspense>;
}

export function InventorySettingsForm(props: { context: InventoryContext; onClose: () => void; onSaved: () => void; onAssignmentsSaved?: () => void }) {
  return <Suspense fallback={<OpeningInventoryForm title="재고 관리 설정" onClose={props.onClose} />}><SettingsForm {...props} /></Suspense>;
}
