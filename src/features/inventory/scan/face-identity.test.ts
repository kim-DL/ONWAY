import { expect, it } from "vitest";
import { comparePackageFace, type ReadFace } from "./face-identity";
import type { Suggestion } from "./review-model";

const printed = (value: string) => ({ value, quote: value });
function face(name?: string, visual?: string, net?: string): ReadFace {
  return { name: name ? printed(name) : null, netContent: net ? printed(net) : null,
    ...(visual ? { visual: { name: visual, clues: visual } } : {}) };
}
function compare(front: ReadFace, next: ReadFace, draft = front.name?.value ?? "", other: ReadFace[] = []) {
  const items: Suggestion[] = [];
  for (const [field, text] of [["name", next.name?.value], ["specification", next.netContent?.value]] as const) {
    if (text) items.push({ field, value: text, source: "사진 2", evidence: text, ...(field === "specification" && { net: text }) });
  }
  return comparePackageFace(draft, front.netContent?.value ?? "", items, next, [front, ...other]);
}

it("holds a different named product after an appearance-only photo, in either order", () => {
  const orange = face(undefined, "오렌지 주스 팩", "1 L");
  const apple = face("사과 주스", "사과 주스 팩", "1000 ml");
  expect(compare(orange, apple)).toEqual({ field: "appearance", before: "오렌지 주스 팩", after: "사과 주스 팩" });
  expect(compare(apple, orange)?.field).toBe("appearance");
  expect(compare(orange, face("오렌지 주스", "오렌지 주스 팩"))).toBeUndefined();
  expect(compare(orange, face())).toBeUndefined(); // A date-only face supplies no conflicting identity.
  expect(compare(orange, face("오렌지 주스", "오렌지 주스 팩", "500 ml"))?.field).toBe("specification");
});

it("recognizes equivalent Han and Hangul logos only with the complete name, visual reading and printed amount", () => {
  const logo = face("辛라면 컵", "농심 신라면 컵라면", "65 g");
  const hangul = face("신라면컵", undefined, "0.065 kg");
  expect(compare(logo, hangul)).toBeUndefined();
  expect(compare(hangul, logo)).toBeUndefined();
  for (const other of [face("신라면컵"), face("신라면컵", undefined, "114 g"), face("신라면컵 순한맛", undefined, "65 g"),
    face("新라면 컵", "농심 신라면 컵라면", "65 g"), face("진라면컵", undefined, "65 g")]) {
    expect(compare(logo, other)).toBeDefined();
  }
  expect(compare(face("辛라면컵", "빨간 컵라면", "65 g"), hangul)?.field).toBe("name");
  expect(compare(face("辛", "신", "65 g"), face("신", undefined, "65 g"))?.field).toBe("name");
  expect(compare(logo, hangul, "직원이 수정한 이름")?.field).toBe("name");
});

it("remembers a previously accepted printed spelling without bypassing a changed weight or staff name", () => {
  const front = face("곡물 GOLD", undefined, "600 g");
  const confirmed = face("곡물 골드", undefined, "600 g");
  expect(compare(front, confirmed)?.field).toBe("name");
  expect(compare(front, confirmed, "곡물 GOLD", [confirmed])).toBeUndefined();
  expect(compare(front, face("곡물 골드", undefined, "300 g"), "곡물 GOLD", [confirmed])?.field).toBe("specification");
  expect(compare(front, confirmed, "곡물 골드 라이트", [confirmed])?.field).toBe("name");
});

it("uses visual comparisons to catch variants behind the same printed name and preserves hard weight conflicts", () => {
  const first = face("크리미", "바닐라 요거트", "200 g");
  const second = face("크리미", "블루베리 요거트", "200 g");
  const proof = { first: "바닐라 꽃", second: "블루베리 그림" };
  const spec: Suggestion = { field: "specification", value: "300 g", net: "300 g", evidence: "300 g", source: "사진 2" };
  for (const verdict of ["different", "uncertain"] as const) {
    expect(comparePackageFace("크리미", "200 g", [], { ...second, faceComparison: { verdict, ...proof } }, [first]))
      .toEqual({ field: "appearance", before: proof.first, after: proof.second });
  }
  const same = { ...second, faceComparison: { verdict: "same" as const, ...proof } };
  expect(comparePackageFace("크리미", "200 g", [], same, [first])).toBeUndefined();
  expect(comparePackageFace("크리미", "200 g", [spec], same, [first])?.field).toBe("specification");
  const date: Suggestion = { field: "expiry", value: "2031-01-03", evidence: "EXP 2031.01.03", source: "사진 2" };
  const unclear = { faceComparison: { verdict: "uncertain" as const, ...proof } };
  expect(comparePackageFace("크리미", "", [date], unclear, [first])?.field).toBe("appearance");
  const sharedTitle = face("크리미", "크리미 요거트", "200 g");
  expect(comparePackageFace("크리미", "200 g", [date], { ...sharedTitle, ...unclear }, [sharedTitle]))
    .toEqual({ field: "appearance", before: proof.first, after: proof.second });
  expect(comparePackageFace("크리미", "", [], unclear, [first])).toBeUndefined();
  expect(comparePackageFace("크리미", "", [date], {}, [first])).toEqual({ field: "appearance", before: "크리미", after: date.evidence });
  expect(comparePackageFace("", "", [date], {}, [])).toBeUndefined();
});

it("keeps different printed identities separate when a draft was cleared even if the visual guesses agree", () => {
  expect(compare(face("흰우유", "우유"), face("커피우유", "우유"), "")?.field).toBe("name");
  expect(compare(face(), face("과자", "감자 과자"))).toBeUndefined();
});
