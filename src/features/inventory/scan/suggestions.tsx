import { GlassButton } from "@/components/ui/glass-button";
import type { ScanEditor } from "./editor-types";
import { editorValue, innerSalesUnit, sameText, scanFieldLabels, type Suggestion } from "./review-model";
import styles from "./review.module.css";

export function SuggestedFields({ suggestions, editor }: { suggestions: Suggestion[]; editor: ScanEditor }) {
  if (!suggestions.length) return null;
  const grouped = new Map<string, Suggestion>();
  for (const item of suggestions) {
    const key = [item.field, item.value, item.unit].join("|");
    const earlier = grouped.get(key);
    grouped.set(key, earlier ? { ...item, source: [...new Set([...earlier.source.split(" + "), item.source])].join(" + ") } : item);
  }
  const conflicts = (["expiry", "origin"] as const).filter(field =>
    new Set(suggestions.filter(item => item.field === field).map(item => item.value)).size > 1);
  return <div className={styles.fields}>{conflicts.length > 0 && <small role="status">{conflicts.map(field => scanFieldLabels[field]).join(" · ")} 표시가 사진마다 달라요. 이번 제품의 값을 확인해 주세요.</small>}{[...grouped.values()].map(item => {
    const current = editorValue(item.field, editor.draft, editor.lot);
    const wrongUnit = item.field === "boxPackSize" && !sameText(item.unit ?? "", editor.draft.unitLabel);
    const applied = !wrongUnit && sameText(current, item.value);
    const inner = innerSalesUnit(item);
    if (inner) return <div className={styles.field} key={item.field + "|" + item.value}>
      <div><small>입고할 포장의 규격 · {item.source}</small><span>{item.evidence}</span>
        <div className={styles.row} role="group" aria-label="규격에 적용할 포장">
          <GlassButton compact aria-pressed={sameText(current, inner.amount)} disabled={editor.busy}
            onClick={() => editor.apply({ field: "specification", value: inner.amount, net: inner.amount,
              source: item.source, evidence: item.evidence }, true)}>한 {inner.unit} {inner.amount}</GlassButton>
          <GlassButton compact aria-pressed={applied} disabled={editor.busy}
            onClick={() => editor.apply(item, true)}>{inner.count}{inner.unit} 묶음 {item.net}</GlassButton>
        </div></div></div>;
    return <div className={styles.field} key={[item.field, item.value, item.unit].join("|")}>
      <div><small>{scanFieldLabels[item.field]} · {item.source.replaceAll("사진 ", "사진\u00a0")}</small><strong>{item.value}{item.unit}</strong>
        {item.evidence !== item.value && <span>{item.evidence}</span>}
        {item.field === "expiry" && !applied && current && <span>현재 입력값 {current}</span>}
        {wrongUnit && <span>아래 기준 단위를 ‘{item.unit}’로 선택하면 적용할 수 있어요.</span>}</div>
      {applied ? <span className={styles.applied}>반영됨</span> : <GlassButton compact disabled={wrongUnit || editor.busy}
        aria-label={scanFieldLabels[item.field] + " " + item.value + " 확인"} onClick={() => editor.apply(item, true)}>
        {item.field === "manufacturer" ? "목록 확인" : "적용"}</GlassButton>}
    </div>;
  })}</div>;
}
