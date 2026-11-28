import type { LabelReading } from "@/domain/inventory-scan";
import type { Suggestion } from "./review-model";

type Photo = { ordinal: number; expiryMark?: LabelReading["expiryMark"] };

export function expiryEvidence(photos: Photo[]) {
  const marks = photos.flatMap(({ expiryMark, ordinal }) => expiryMark ? [{ ...expiryMark, ordinal }] : []);
  if (!marks.length) return;
  const guides = marks.filter(mark => mark.kind === "location");
  const stamps = marks.filter(mark => mark.kind === "stamp");
  const guide = guides[0], stamp = stamps[0];
  let hint: string;
  let suggestion: Suggestion | undefined;
  if (guides.some(item => item.place !== guide?.place) || stamps.some(item => item.value !== stamp?.value)) {
    hint = "표시 위치나 날짜가 서로 달라요. 같은 제품과 입고분인지 확인해 주세요.";
  } else if (guide && stamp) {
    hint = "두 면을 읽었어요. 등록 초안에서 " + guide.place + "에 찍힌 날짜를 확인해 주세요.";
    suggestion = { field: "expiry", value: stamp.value, evidence: guide.quote + " / " + stamp.quote,
      source: "사진 " + guide.ordinal + " + 사진 " + stamp.ordinal };
  } else if (guide) {
    hint = "같은 제품의 " + guide.place + "에 찍힌 날짜를 비춰 주세요.";
  } else {
    hint = "같은 제품에서 소비·유통기한을 어디에 표시하는지 적힌 면을 비춰 주세요.";
  }
  return { marks, hint, suggestion };
}
