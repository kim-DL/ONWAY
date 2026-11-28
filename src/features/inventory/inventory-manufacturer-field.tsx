"use client";

import { lazy, Suspense, useEffect, useEffectEvent, useState } from "react";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { normalizeInventoryManufacturerName, type InventoryManufacturer } from "@/domain/inventory-manufacturer";
import type { InventoryProduct, SaveInventoryProductInput } from "@/domain/inventory";
import { useAuth } from "@/features/auth/auth-context";
import { inventoryManufacturerRepository } from "./inventory-manufacturer-repository";
import type { InventoryManufacturerCurrent } from "./inventory-manufacturer-picker";
import formStyles from "./inventory-form.module.css";

const loadInventoryManufacturerPicker = () => import("./inventory-manufacturer-picker")
  .then((module) => ({ default: module.InventoryManufacturerPicker }));
const InventoryManufacturerPicker = lazy(loadInventoryManufacturerPicker);

export function InventoryManufacturerField({ current, allowCreate, canAdmin = false, disabled, scanQuery, observedName, onScanDismiss, onSelect, onClear }: {
  current: InventoryManufacturerCurrent;
  allowCreate: boolean;
  canAdmin?: boolean;
  disabled: boolean;
  scanQuery?: string | null;
  observedName?: string;
  onScanDismiss?: () => void;
  onSelect: (manufacturer: { manufacturerId: string; name: string }, saveProduct: (input: SaveInventoryProductInput) => Promise<InventoryProduct>) => void;
  onClear: (saveProduct: (input: SaveInventoryProductInput) => Promise<InventoryProduct>) => void;
}) {
  const auth = useAuth();
  const sessionNamespace = auth.state.status === "authenticated"
    ? `${auth.state.session.uid}:${auth.state.session.claims.sessionVersion}:${auth.state.session.claims.permissionsVersion}` : "signed-out";
  const [opened, setOpened] = useState(false);
  const open = opened || !!scanQuery;
  const selectObserved = useEffectEvent((item: InventoryManufacturer) => {
    if (observedName && !disabled && !open && !current.name) onSelect(item, inventoryManufacturerRepository.saveProduct);
  });
  useEffect(() => {
    if (!observedName || current.name || open || disabled || sessionNamespace === "signed-out") return;
    let active = true;
    const key = normalizeInventoryManufacturerName(observedName);
    void inventoryManufacturerRepository.list(sessionNamespace).then(items => {
      const matches = items.filter(item => item.active && item.normalizedName === key);
      if (active && matches.length === 1) selectObserved(matches[0]!);
    }).catch(() => {});
    return () => { active = false; };
  }, [observedName, current.name, open, disabled, sessionNamespace]);
  function setOpen(value: boolean) { setOpened(value); if (!value) onScanDismiss?.(); }
  useEffect(() => {
    if (sessionNamespace === "signed-out" || !navigator.onLine) return;
    void loadInventoryManufacturerPicker().catch(() => undefined);
    void inventoryManufacturerRepository.list(sessionNamespace).catch(() => undefined);
  }, [sessionNamespace]);
  return <><GlassButton className={formStyles.select} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}><span>{current.name || "제조사 선택하기"}</span><Icon name="chevron-right" size={16} /></GlassButton>
    {open ? <Suspense fallback={<BottomSheet open title="제조사 선택" onClose={() => setOpen(false)}><p role="status">선택 목록 여는 중</p></BottomSheet>}><InventoryManufacturerPicker key={sessionNamespace} initialQuery={scanQuery ?? ""} current={current} sessionNamespace={sessionNamespace} allowCreate={allowCreate} canAdmin={canAdmin} onSelect={(manufacturer, saveProduct) => { onSelect(manufacturer, saveProduct); setOpen(false); }} onClear={(saveProduct) => { onClear(saveProduct); setOpen(false); }} onClose={() => setOpen(false)} /></Suspense> : null}
  </>;
}
