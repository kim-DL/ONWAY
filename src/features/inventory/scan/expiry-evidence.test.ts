import { describe, expect, it } from "vitest";
import { expiryEvidence } from "./expiry-evidence";

const guide = { ordinal: 1, expiryMark: { kind: "location" as const, place: "밑면", quote: "소비기한 밑면 표기일까지" } };
const stamp = { ordinal: 2, expiryMark: { kind: "stamp" as const, value: "2028-02-16", quote: "2028.02.16까지" } };
describe("receipt expiry across package faces", () => {
  it("requires both indications and accepts either capture order", () => {
    expect(expiryEvidence([])).toBeUndefined();
    expect(expiryEvidence([guide])?.suggestion).toBeUndefined();
    expect(expiryEvidence([stamp])?.suggestion).toBeUndefined();
    const pair = expiryEvidence([stamp, guide])?.suggestion;
    expect(pair).toEqual(expiryEvidence([guide, stamp])?.suggestion);
    expect(pair).toEqual({ field: "expiry", value: "2028-02-16", source: "사진 1 + 사진 2", evidence: "소비기한 밑면 표기일까지 / 2028.02.16까지" });
  });
  it("withholds confirmation for competing dates or different guides and tolerates a repeated date", () => {
    const pair = [guide, stamp];
    expect(expiryEvidence([...pair, { ...stamp, ordinal: 3 }])?.suggestion?.value).toBe("2028-02-16");
    expect(expiryEvidence([...pair, { ordinal: 3, expiryMark: { ...stamp.expiryMark, value: "2028-03-18" } }])?.suggestion).toBeUndefined();
    expect(expiryEvidence([...pair, { ordinal: 3, expiryMark: { ...guide.expiryMark, place: "윗면" } }])?.suggestion).toBeUndefined();
  });
});
