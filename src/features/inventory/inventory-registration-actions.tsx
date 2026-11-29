"use client";

import { useEffect, useId, useRef, useState } from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { InventoryGlassLens } from "./inventory-glass-lens";
import styles from "./inventory.module.css";

export function InventoryRegistrationActions({ online, onChoose }: { online: boolean; onChoose: (mode: true | "scan") => void }) {
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !group.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [open]);

  function choose(mode: true | "scan") {
    // The sheet restores focus to its opener when the draft closes.
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
    onChoose(mode);
  }

  return <div ref={group} className={styles.stickyActions} role="group" aria-label="새 품목 등록 방식"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
    }}>
    <GlassButton ref={trigger} disabled={!online} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      {online && <InventoryGlassLens />}<Icon name="plus" size={17} />제품등록
    </GlassButton>
    <div id={id} className={styles.registerChoices} inert={!open} aria-hidden={!open}>
      <GlassButton onClick={() => choose(true)}><Icon name="plus" size={16} />직접 입력</GlassButton>
      <GlassButton onClick={() => choose("scan")}><Icon name="camera" size={17} />AI 스캔 등록</GlassButton>
    </div>
  </div>;
}
