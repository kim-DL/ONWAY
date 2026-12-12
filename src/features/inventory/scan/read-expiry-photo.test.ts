import { expect, it, vi } from "vitest";
import { readExpiryPhoto } from "./read-expiry-photo";
import { scanRepository } from "./repository";

vi.mock("./repository", () => ({ scanRepository: { analyze: vi.fn() } }));
vi.mock("./device-photo", () => ({ prepareDevicePhoto: async (file: File) => ({ file }) }));
const file = new File(["synthetic"], "date.jpg");
const read = (current = "") => readExpiryPhoto(file, current, new AbortController().signal, null);
const single = { kind: "single" as const, name: null, manufacturer: null, netContent: null, innerContents: null,
  casePack: null, origin: null, expiry: null };
const analyze = vi.mocked(scanRepository.analyze);
it("shows the printed evidence, uses the date camera and protects existing or unlabelled dates", async () => {
  const mark = { kind: "stamp" as const, value: "2027-05-03", quote: "27.05.03 까 지" };
  analyze.mockResolvedValueOnce({ ...single, expiryMark: mark });
  expect(await read()).toEqual({ apply: mark.value, message: expect.stringContaining(mark.quote) });
  expect(analyze).toHaveBeenCalledWith(file, expect.any(String), false, { purpose: "expiry" });
  analyze.mockResolvedValueOnce({ ...single, expiryMark: { ...mark, quote: "2027.05.03" } });
  expect(await read()).toEqual({ candidate: mark.value, message: expect.stringContaining("확인") });
  analyze.mockResolvedValueOnce({ ...single, expiry: { value: mark.value, quote: "소비기한 2027.05.03" } });
  expect(await read("2027-06-01")).toEqual({ candidate: mark.value, message: expect.stringContaining("2027‑06‑01") });
});
it("explains the next action for a location guide, multiple packages and a service failure", async () => {
  analyze.mockResolvedValueOnce({ ...single, expiryMark: { kind: "location", place: "밑면", quote: "소비기한 밑면 표기" } });
  expect(await read()).toEqual({ message: expect.stringContaining("밑면") });
  analyze.mockResolvedValueOnce({ ...single, kind: "multiple" });
  expect(await read()).toEqual({ message: expect.stringContaining("한 제품") });
  analyze.mockRejectedValueOnce({ code: "functions/unavailable" });
  expect(await read()).toEqual({ message: expect.stringContaining("서비스") });
  analyze.mockRejectedValueOnce({ code: "functions/resource-exhausted" });
  expect(await read()).toEqual({ message: expect.stringContaining("한도") });
});
