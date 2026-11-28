import { GlassButton } from "@/components/ui/glass-button";
import type { expiryEvidence } from "./expiry-evidence";
import type { Suggestion } from "./review-model";
import styles from "./review.module.css";

export function ExpiryCheck({ evidence, onConfirm }: {
  evidence: NonNullable<ReturnType<typeof expiryEvidence>>; onConfirm: (item: Suggestion) => void;
}) {
  const { marks, hint, suggestion } = evidence;
  const place = marks.find(mark => mark.kind === "location")?.place;
  return <div className={styles.group} role="group" aria-label="소비·유통기한 표시 확인">
    <strong>소비·유통기한 표시 확인</strong>
    {marks.map(mark => <span key={mark.ordinal}>사진 {mark.ordinal} · {mark.quote}</span>)}
    {suggestion ? <><small>같은 입고분의 {place}에 찍힌 날짜인지 확인해 주세요.</small>
      <GlassButton compact onClick={() => onConfirm(suggestion)}>이번 입고에 {suggestion.value} 사용</GlassButton></> : <small>{hint}</small>}
  </div>;
}
