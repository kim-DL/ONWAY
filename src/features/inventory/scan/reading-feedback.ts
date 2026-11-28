import type { LabelReading } from "@/domain/inventory-scan";
import type { ScanEditor } from "./editor-types";
import { comparePackageFace, type ReadFace } from "./face-identity";
import { editorValue, identityDifference, labelSuggestions, sameText, scanFieldLabels, type RegionFields } from "./review-model";

export function describeReading(reading: LabelReading, ordinal: number, region: RegionFields | undefined, editor: ScanEditor, earlier: ReadFace[]) {
  const source = "사진 " + ordinal + (region ? " · 선택 영역" : "");
  const items = labelSuggestions(reading, source, region);
  const additions = items.filter(item => !sameText(editorValue(item.field, editor.draft, editor.lot), item.value));
  const mark = region ? undefined : reading.expiryMark;
  const message = reading.kind === "multiple" ? (region ? "여러 제품이 보여요. 한 제품의 표시만 들어오게 범위를 바꿔 주세요." : "서로 다른 제품이 보여요. 한 품목만 비춰주세요.")
    : region ? (items.length ? "선택한 영역에서 읽은 값과 표시 원문을 확인해 주세요." : "표시와 값을 함께 읽지 못했어요. 범위를 바꾸거나 아래에서 입력해 주세요.")
    : mark?.kind === "location" ? "소비·유통기한 표시 위치 · " + mark.place
    : mark?.kind === "stamp" ? "포장에 찍힌 날짜 · " + mark.value
    : !items.length && reading.visual ? "AI가 사진에서 찾은 제품 후보를 확인해주세요."
    : items.length ? "초안이 준비됐어요. 읽은 값과 이번 입고를 확인해주세요."
    : "읽을 수 있는 항목이 없어요. 제품명이나 라벨이 보이는 면을 촬영해주세요.";
  const product = reading.name?.value ?? (reading.visual ? "AI 후보 " + reading.visual.name : "");
  const summary = ordinal > 1 && additions.length ? additions.map(item =>
    scanFieldLabels[item.field] + " " + item.value + (item.unit ?? "")).join(" · ") : [product, reading.netContent?.value].filter(Boolean).join(" · ");
  const { name, specification } = editor.draft;
  const difference = region ? identityDifference(name, specification, items)
    : reading.kind === "single" ? comparePackageFace(name, specification, items, reading, earlier) : undefined;
  return { items, message, summary: summary || message, difference };
}
