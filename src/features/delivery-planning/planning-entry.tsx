"use client";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import type { CustomerPanel } from "../customers/customer-workspace";
import type { Tool } from "./planning-actions";
import type { Customer } from "@/domain/customer";
import type { DeliveryPhotoSnapshot } from "@/features/delivery-photos/delivery-photo-memory";

const Sheet = dynamic(() => import("./delivery-planning-sheet"), { ssr: false });

const PlanningActions = dynamic(() => import("./planning-actions"), { ssr: false });

export default function PlanningEntry({ customers, snapshot, accept, refresh, onEdit, onQueue, onPanel, onClear, catalogReady }: {
  customers: readonly Customer[]; snapshot: DeliveryPhotoSnapshot | null;
  onQueue: () => void; onPanel: (panel: CustomerPanel) => void; onClear: () => void; catalogReady: boolean;
  accept: (update: (current: DeliveryPhotoSnapshot) => DeliveryPhotoSnapshot) => void; refresh: () => void;
  onEdit: (edit: { mode: "day" | "route"; onDone?: () => void }) => void;
}) {
  const [open, setOpen] = useState<"manage" | "invoice" | "route" | null>(null);
  const selection = useRef<Tool | null>(null);
  const closeManagement = () => {
    const selected = selection.current;
    selection.current = null;
    if (selected === "invoice" || selected === "route") setOpen(selected);
    else {
      setOpen(null);
      if (selected === "queue") onQueue();
      else if (selected === "directory" || selected === "register") onPanel({ kind: selected });
      else if (selected === "clear") {
        if (window.confirm("최근 거래처 기록을 지울까요? 거래처 정보와 납품사진은 유지됩니다.")) onClear();
      } else if (selected) onEdit({ mode: selected === "day" ? "day" : "route" });
    }
  };
  return <>
    <button type="button" aria-label="납품처 관리" aria-haspopup="dialog" aria-expanded={open === "manage"}
      onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setOpen("manage"); }}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="23" height="23" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
    </button>
    {open === "manage" && <BottomSheet open title="납품처 관리" onClose={closeManagement}>
      <PlanningActions ready={!!snapshot && catalogReady} catalogReady={catalogReady} onChoose={(tool) => { selection.current = tool; }} />
    </BottomSheet>}
    {snapshot && catalogReady && (open === "invoice" || open === "route") && <Sheet mode={open} customers={customers} day={snapshot.day} onClose={() => setOpen(null)} onRefresh={refresh}
    onEditToday={() => { setOpen(null); onEdit({ mode: "day", onDone: () => setOpen("route") }); }}
    onLists={(lists) => accept((current) => ({ ...current,
      route: lists.route.revision >= (current.route?.revision ?? 0) ? lists.route : current.route,
      day: lists.day.deliveryDateKey === current.day.deliveryDateKey && (lists.day.revision ?? 0) >= (current.day.revision ?? 0) ? lists.day : current.day,
      refreshedAt: Date.now() }))}
    onDay={(day) => accept((current) => ({ ...current, day: day.deliveryDateKey === current.day.deliveryDateKey && (day.revision ?? 0) >= (current.day.revision ?? 0) ? day : current.day, refreshedAt: Date.now() }))} />}</>;
}
