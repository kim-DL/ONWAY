"use client";

import { useContext, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { InventoryDateField } from "./inventory-date-field";
import { useInventoryConnection } from "./use-inventory-connection";
import { ScanRegistrationMetrics } from "./scan/registration-metrics-context";
import styles from "./inventory-form.module.css";

export function InventoryExpiryField({ label, value, onChange, disabled, onReadingChange }: {
  label: string; value: string; onChange: (value: string) => void; disabled: boolean; onReadingChange: (busy: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const latest = useRef(onChange);
  const [feedback, setFeedback] = useState<{ date: string; message: string; candidate?: string }>();
  const { message, candidate } = feedback?.date === value ? feedback : { message: "", candidate: undefined };
  const [reading, setReading] = useState(false);
  const online = useInventoryConnection();
  const metrics = useContext(ScanRegistrationMetrics);
  useLayoutEffect(() => { latest.current = onChange; }, [onChange]);
  useLayoutEffect(() => () => { pending.current?.abort(); onReadingChange(false); }, [onReadingChange]);

  function edit(next: string) {
    pending.current?.abort();
    pending.current = null;
    setReading(false); onReadingChange(false); setFeedback(undefined);
    latest.current(next);
  }
  async function select(event: ChangeEvent<HTMLInputElement>) {
    const picker = event.currentTarget;
    const source = picker.files?.[0];
    if (!source || pending.current || disabled || !online) return;
    const task = new AbortController();
    pending.current = task;
    setReading(true); onReadingChange(true); setFeedback({ date: value, message: "사진에서 유통기한을 읽고 있어요…" });
    try {
      const { readExpiryPhoto } = await import("./scan/read-expiry-photo");
      const result = await readExpiryPhoto(source, value, task.signal, metrics);
      if (task.signal.aborted) return;
      if (result.apply) latest.current(result.apply);
      setFeedback({ date: result.apply ?? value, ...result });
    } catch {
      if (!task.signal.aborted) setFeedback({ date: value, message: "사진을 열지 못했어요. 다시 촬영하거나 날짜를 직접 입력해주세요." });
    } finally {
      if (picker.files?.[0] === source) picker.value = "";
      if (!task.signal.aborted) { pending.current = null; setReading(false); onReadingChange(false); }
    }
  }
  return <div className={styles.dateField}>
    <InventoryDateField label={label} value={value} onChange={edit} disabled={disabled} action={
      <button name="expiryCamera" type="button" className={styles.calendarTrigger} aria-label="유통기한 사진 촬영" title="유통기한 사진 촬영" disabled={disabled || reading || !online} onClick={() => input.current?.click()}><Icon name="camera" size={21} /></button>
    } />
    <input ref={input} hidden type="file" aria-label="유통기한 촬영 파일" accept="image/*" capture="environment" onChange={select} />
    <span role="status" className={message ? styles.packageHelp : styles.srOnly} style={{ wordBreak: "keep-all", overflowWrap: "anywhere" }}>{message}</span>
    {candidate && <GlassButton compact disabled={disabled} onClick={() => { edit(candidate); setFeedback({ date: candidate, message: "확인한 유통기한을 입력했어요." }); }}>{candidate} 적용</GlassButton>}
  </div>;
}
