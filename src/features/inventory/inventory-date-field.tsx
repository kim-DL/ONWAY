"use client";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { inventoryKoreaDate } from "./inventory-calendar";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { Icon } from "@/components/ui/icon";
import styles from "./inventory-form.module.css";

const DateCalendar = lazy(() => import("./inventory-date-calendar"));
const MIN_DATE = "0001-01-01";
export function formatInventoryDateInput(value: string): string {
  return value.replace(/\D/g, "").slice(0, 8).replace(/^(\d{4})(\d)/, "$1-$2").replace(/^(\d{4}-\d{2})(\d)/, "$1-$2");
}
export function isInventoryInputDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < MIN_DATE) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
/** Direct ISO-date typing plus a real, keyboard-accessible calendar on every browser. */
export function InventoryDateField({ label, value, onChange, disabled = false, action }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean; action?: ReactNode }) {
  const id = useId(); const input = useRef<HTMLInputElement>(null);
  const [calendarDate, setCalendarDate] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const invalid = !!value && !isInventoryInputDate(value);
  useEffect(() => { input.current?.setCustomValidity(invalid ? "YYYY-MM-DD 형식의 실제 날짜를 입력해주세요." : ""); }, [invalid]);
  return <div className={styles.dateField}>
    <label htmlFor={id}>{label}</label>
    <div className={styles.dateInputRow}>
      <input ref={input} id={id} type="text" inputMode="numeric" autoComplete="off" required maxLength={10} pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" placeholder="YYYY-MM-DD" value={value} disabled={disabled} aria-invalid={touched && invalid} aria-describedby={`${id}-format${touched && invalid ? ` ${id}-error` : ""}`} onBlur={() => setTouched(true)} onChange={(event) => onChange(formatInventoryDateInput(event.target.value))} />
      <button type="button" className={styles.calendarTrigger} aria-label={`${label} 달력 열기${isInventoryInputDate(value) ? `, ${value}` : ""}`} aria-haspopup="dialog" aria-expanded={calendarDate !== null} disabled={disabled} onClick={() => setCalendarDate(isInventoryInputDate(value) ? value : inventoryKoreaDate())}><Icon name="calendar" size={21} /></button>
      {action}
    </div>
    <span className={styles.srOnly} id={`${id}-format`}>날짜 형식: YYYY-MM-DD</span>
    {touched && invalid ? <span className={styles.dateError} id={`${id}-error`}>실제 날짜를 YYYY-MM-DD로 입력해주세요.</span> : null}
    {calendarDate !== null ? <BottomSheet open title={`${label} 선택`} onClose={() => setCalendarDate(null)}><Suspense fallback={<p role="status">달력 여는 중…</p>}><DateCalendar initial={calendarDate} selected={value} onSelect={(date) => { onChange(date); setTouched(false); }} /></Suspense></BottomSheet> : null}
  </div>;
}
