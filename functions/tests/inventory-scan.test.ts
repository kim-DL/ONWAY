import { describe, expect, it, vi } from "vitest";
import { canonicalGtin, scanBarcodesSchema } from "../src/inventory/inventory-barcode-contract.js";
import { findFoodProducts } from "../src/inventory/inventory-food-provider.js";
import sharp from "sharp";
import { analyzeLabel, readLabelResponse } from "../src/inventory/inventory-label-provider.js";
import { labelReadingForClient, labelReadingSchema, scanImageInput } from "../src/inventory/inventory-scan-contract.js";
import { saveInventoryProductWithManufacturerInputSchema } from "../src/inventory/inventory-manufacturer-contract.js";

const raw = (fields: object) => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(fields) }] }] });
const fetchResult = (body: unknown) => vi.fn(async () => Response.json(body));
const printed = (value: string) => ({ value, quote: value });
describe("inventory scan evidence", () => {
  it.each(["20270503까지", "27.05.03까지 14:22 F2", "27.05.03 까 지 F2", "2027. 5. 3.까지.", "2027년 5월 3일 까지 09:04:21"])(
    "recognizes a single end stamp including a printed time or spacing: %s", quote => {
      const mark = readLabelResponse(raw({ kind: "single", expiry: null, expiryMark: quote }), "expiry").expiryMark;
      expect(mark).toMatchObject({ kind: "stamp", value: "2027-05-03" });
      expect(mark?.quote).toMatch(/까\s*지$/u);
      const expiry = { value: "2027-05-03", quote };
      expect(readLabelResponse(raw({ kind: "single", expiry }), "expiry").expiry).toEqual(expiry);
    });
  it.each(["2027.05.03 F2", "2027-05-03 12:20", "2027.05.03 01:12:30 A1"])(
    "offers a complete date without a caption for confirmation only in the date camera: %s", expiryMark => {
      const response = raw({ kind: "single", expiry: null, expiryMark });
      expect(readLabelResponse(response, "expiry")).toMatchObject({ expiry: null, expiryMark: { kind: "stamp", value: "2027-05-03" } });
      expect(readLabelResponse(response)).not.toHaveProperty("expiryMark");
    });
  it.each(["소 비 기 한 27.05.03까지", "2027.05.03. (소비기한)", "EXP2027.05.03", "EXP20270503", "EXP20270503 LOT A13", "유 통 기 한 2027년 5월 3일"])(
    "matches the model value against the complete printed date: %s", quote => {
      const read = (value: string) => readLabelResponse(raw({ kind: "single", expiry: { quote, value } }), "expiry").expiry;
      expect(read("2027-05-03")?.quote).toBe(quote);
      expect(read("2027-05-08")).toBeNull();
    });
  it.each(["소비기한 별도 날인 / 2027.05.03", "소비기한 바닥면 표기일까지 / 2027.05.03", "EXP LOT: 20270503",
    "소비기한 LOT 20270503", "소비기한 2027.05.03 20270504", "소비기한 03/05/07", "EXP2027.05.03 EXP2027.05.04",
    "2027.05.03. (소비기한 별도표기)", "소비기한 밑면에 표시 / 2027.05.03", "EXP 2027.05.03 EXP 2027.05.04 LOT 1",
    "EXP MFG20270503", "EXP L20270503", "EXP 20270503A", "EXP20270503/18/05/2028",
    "20270503", "20270230까지", "2027.05.03까지 27:00", "27.05.03 14:22", "2027.05.03까지 2027.05.04", "27.05.03까지 12:34 LOT 25",
    "2027.05.03 11", "제조일 20270503까지", "제 조 일 2027.05.03 (소비기한)", "2027.05.03까지 12:34 20270504"])(
    "refuses separate guides, codes, uncertain dates or another date: %s", quote => {
      const value = quote.endsWith("03/05/07") ? "2003-05-07" : "2027-05-03";
      for (const purpose of ["expiry", undefined] as const) {
        expect(readLabelResponse(raw({ kind: "single", expiry: { quote, value } }), purpose).expiry).toBeNull();
        expect(readLabelResponse(raw({ kind: "single", expiry: null, expiryMark: quote }), purpose)).not.toHaveProperty("expiryMark");
      }
    });
  it.each([false, true])("declares the optional food Secret only when lookup is enabled (%s)", async enabled => {
    const declared: string[] = [];
    vi.resetModules(); vi.stubEnv("FUNCTIONS_EMULATOR", "false"); vi.stubEnv("INVENTORY_FOOD_LOOKUP_ENABLED", String(enabled));
    vi.doMock("firebase-functions/params", async () => {
      const original = await vi.importActual<typeof import("firebase-functions/params")>("firebase-functions/params");
      return { ...original, defineSecret: (name: string) => { declared.push(name); return original.defineSecret(name); } };
    });
    try {
      const { searchInventoryFoodProducts, analyzeInventoryProductLabel } = await import("../src/inventory/scan-callables.js");
      expect(declared.includes("FOODSAFETY_API_KEY")).toBe(enabled);
      expect(searchInventoryFoodProducts.__endpoint).toMatchObject({ maxInstances: 1, concurrency: 1 });
      expect(searchInventoryFoodProducts.__endpoint.secretEnvironmentVariables?.map(binding => binding.key) ?? []).toEqual(enabled ? ["FOODSAFETY_API_KEY"] : []);
      expect(analyzeInventoryProductLabel.__endpoint.secretEnvironmentVariables?.map(binding => binding.key)).toEqual(["OPENAI_API_KEY"]);
    } finally { vi.doUnmock("firebase-functions/params"); vi.unstubAllEnvs(); vi.resetModules(); }
  });
  it("isolates comparison evidence from printed fields even when either result contains extra data", async () => {
    const make = (background: string) => sharp({ create: { width: 36, height: 28, channels: 3, background } }).jpeg().toBuffer();
    const [current, previous] = await Promise.all([make("#44aa99"), make("#ae5533")]);
    const compared = { verdict: "different" as const, first: "딸기 그림", second: "바닐라 꽃" };
    const labelInput: string[][] = [], pairInput: string[][] = [];
    let failComparison = false;
    const fetcher: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const images = body.input[0].content.map((item: { image_url: string }) => item.image_url.split(",")[1]);
      expect(body.store).toBe(false);
      if (body.text.format.name === "inventory_label") {
        labelInput.push(images);
        return Response.json(raw({ kind: "single", name: printed("두 번째 포장"), faceComparison: compared }));
      }
      pairInput.push(images);
      return failComparison ? new Response("", { status: 503 }) : Response.json(raw(compared));
    };
    const paired = await analyzeLabel(current, "demo", "test-model", fetcher, previous);
    expect(paired).toMatchObject({ name: printed("두 번째 포장"), expiry: null, origin: null, faceComparison: compared });
    expect(labelInput).toEqual([[current.toString("base64")]]);
    expect(pairInput[0]).toHaveLength(2);
    expect(pairInput[0]?.[0]).toBe(previous.toString("base64"));
    expect(labelReadingForClient(paired, {})).not.toHaveProperty("faceComparison");
    expect(labelReadingForClient(paired, { referenceJpeg: previous.toString("base64") }).faceComparison).toEqual(compared);
    failComparison = true;
    expect(await analyzeLabel(current, "demo", "test-model", fetcher, previous)).not.toHaveProperty("faceComparison");
    expect(await analyzeLabel(current, "demo", "test-model", fetcher)).not.toHaveProperty("faceComparison");
    expect(pairInput).toHaveLength(2);
    expect(labelInput).toHaveLength(3);
  });

  it("requests only date evidence for the expiry camera and validates the printed date", async () => {
    const image = Buffer.from("current photo");
    const input = { requestId: crypto.randomUUID(), contentType: "image/jpeg", fileBase64: image.toString("base64") };
    expect(scanImageInput.safeParse({ ...input, purpose: "expiry" }).success).toBe(true);
    expect(scanImageInput.safeParse({ ...input, purpose: "expiry", referenceJpeg: input.fileBase64 }).success).toBe(false);
    expect(scanImageInput.safeParse({ ...input, referenceJpeg: input.fileBase64 }).success).toBe(true);
    let evidence: object = { kind: "single", expiry: null, expiryMark: "27.05.03 까지 F2" };
    const fetcher: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ model: "date-model", store: false, text: { format: { name: "inventory_expiry", strict: true } } });
      expect(Object.keys(body.text.format.schema.properties).sort()).toEqual(["expiry", "expiryMark", "kind"]);
      expect(body.input[0].content).toEqual([{ type: "input_image", detail: "high", image_url: "data:image/jpeg;base64," + input.fileBase64 }]);
      return Response.json(raw(evidence));
    };
    const read = () => analyzeLabel(image, "demo", "date-model", fetcher, undefined, "expiry");
    expect(await read()).toMatchObject({ expiryMark: { value: "2027-05-03", quote: "27.05.03 까지" }, name: null, origin: null });
    evidence = { kind: "single", expiry: { value: "2028-11-01", quote: "제조일 2028.11.01" }, expiryMark: null };
    expect((await read()).expiry).toBeNull();
  });

  it("accepts an expiry caption with a year-last date only when the printed month and day are unambiguous", () => {
    const date = (value: string, quote: string, purpose?: "expiry") =>
      readLabelResponse(raw({ kind: "single", expiry: { value, quote } }), purpose).expiry?.value;
    expect(date("2021-05-18", "EXP:18/05/2021", "expiry")).toBe("2021-05-18");
    expect(date("2021-05-18", "EXP.18/05/2021", "expiry")).toBe("2021-05-18");
    expect(date("2021-05-18", "USE BY 05/18/2021", "expiry")).toBe("2021-05-18");
    expect(date("2027-03-03", "EXP 03.03.2027", "expiry")).toBe("2027-03-03");
    expect(date("2021-05-18", "MFG 18/11/2019 EXP 18/05/2021", "expiry")).toBe("2021-05-18");
    expect(date("2021-05-18", "EXP 18/05/2021")).toBeUndefined();
    for (const quote of ["18/05/2021", "제조일 18/05/2021", "BEST BEFORE 18/05/2021", "EXP 03/04/2027",
      "EXP 18/05/2021 or 19/05/2021", "EXP 18/05/2021 or 03/04/2027", "EXP 31/02/2021", "EXP 05/2021"]) {
      expect(date("2021-05-18", quote, "expiry"), quote).toBeUndefined();
    }
    expect(date("2027-04-03", "EXP 03/04/2027", "expiry")).toBeUndefined();
  });

  it("preserves GS1 packaging identifiers and checks their digits", () => {
    expect(canonicalGtin("8801791000192")).toBe("08801791000192");
    expect(canonicalGtin("036000291452")).toBe("00036000291452");
    expect(canonicalGtin("96385074")).toBe("00000096385074");
    expect(canonicalGtin("10036000291459")).toBe("10036000291459");
    for (const value of ["00000000", "8801791000193", "8801791000192abc", "1234", "+8801791000192"]) expect(canonicalGtin(value)).toBeNull();
    const duplicate = [{ code: "8801791000192", level: "unit" }, { code: "08801791000192", level: "case" }];
    expect(scanBarcodesSchema.safeParse(duplicate).success).toBe(false);
    expect(saveInventoryProductWithManufacturerInputSchema.shape.scanBarcodes.safeParse(duplicate).success).toBe(false);
  });
  it("returns a visual candidate separately when the package has no readable name", () => {
    const visual = { name: "반달형 만두", clues: "투명 봉지에 주름진 반달 모양이 보입니다." };
    expect(readLabelResponse(raw({ kind: "single", visual }))).toMatchObject({ name: null, visual, casePack: null, expiry: null });
    expect(readLabelResponse(raw({ kind: "multiple", visual }))).not.toHaveProperty("visual");
    expect(readLabelResponse(raw({ kind: "single", visual: { name: "만두", clues: "" } }))).not.toHaveProperty("visual");
  });
  it("keeps the printed location and a separate date stamp as evidence only", () => {
    const read = (expiryMark: unknown, extra = {}) => readLabelResponse(raw({ kind: "single", expiryMark, ...extra }));
    for (const [quote, place] of [
      ["소비기한　용기 밑면에 별도 표기", "밑면"], ["유통기한: 캔 뚜껑에 표시된 날짜까지", "뚜껑"],
      ["소비기한 제품 밑면 표기일까지", "밑면"], ["소비기한 : 용기 상단 별도표시일까지", "상단"],
    ]) expect(read(quote)).toMatchObject({ expiry: null, expiryMark: { kind: "location", place, quote } });
    for (const quote of ["2028.02.16까지", "2028년 2월 16일", "2028/2/16", "2028-02-16"]) {
      expect(read(quote)).toMatchObject({ expiry: null, expiryMark: { kind: "stamp", value: "2028-02-16", quote } });
    }
    for (const quote of ["소비기한 별도표기", "소비기한 밑면 또는 윗면 표기", "제조일 캔 뚜껑에 표기", "품질유지기한 캔 밑면에 표기",
      "제조일 2028.02.16", "MFG 2028/02/16", "2028-02-16 2028-04-18", "2028.02.31", "02/03/04", "LOT 20280216", "20280216", "02.16까지",
      "소비기한 15개월", "2028.02.16 F2", "소비기한 밑면 표기 / 제조일 2028.02.16"]) expect(read(quote), quote).not.toHaveProperty("expiryMark");
    expect(read("2028.02.16까지", { kind: "multiple" })).not.toHaveProperty("expiryMark");
    expect(read("2028.02.16", { expiry: { value: "2028-02-16", quote: "제조일 2028.02.16" } })).not.toHaveProperty("expiryMark");
    expect(read("2028.02.16", { expiry: { value: "2028-02-16", quote: "소비기한 2028.02.16" } })).not.toHaveProperty("expiryMark");
  });
  it("accepts a Korean until stamp with a short year and trailing production marks", () => {
    const date = "2027-05-03";
    for (const line of ["27.05.03 까지 Z0 F2", "27.05.03 까지 20 F2", "27.05.03 까지", "2027.05.03 까지 F1"]) {
      const { expiryMark } = readLabelResponse(raw({ kind: "single", expiryMark: line }));
      expect(expiryMark, line).toEqual({ kind: "stamp", value: date, quote: line.split("까지")[0] + "까지" });
      const explicit = readLabelResponse(raw({ kind: "single", expiry: { value: date, quote: line } }));
      expect(explicit.expiry?.value, line).toBe(date);
    }
    for (const line of ["제조일 27.05.03 까지 F2", "27.05.03 까지 27.06.03", "27.05.03 까지 LOT 270503",
      "27.05.03 까지 MFG", "27.02.30 까지 F2", "27.05.03 Z0 F2", "03/05/07까지", "27.05.03 까지 20270504"]) {
      expect(readLabelResponse(raw({ kind: "single", expiryMark: line })), line).not.toHaveProperty("expiryMark");
      expect(readLabelResponse(raw({ kind: "single", expiry: { value: date, quote: line } })).expiry, line).toBeNull();
    }
    expect(readLabelResponse(raw({ kind: "single", expiry: { value: "2027-05-08", quote: "27.05.03 까지 F2" } })).expiry).toBeNull();
  });
  it("keeps the printed ingredient and its countries together in the existing origin field", () => {
    const ingredientOrigins = ["밀:미국산,호주산", "팜유(말레이시아산)", "쌀:국산", "고춧가루(국산)", "쌀:국산"];
    const read = (extra = {}) => readLabelResponse(raw({ kind: "single", ingredientOrigins, ...extra }));
    expect(read().origin).toEqual({
      value: "원재료: 밀(미국산, 호주산) · 팜유(말레이시아산) · 쌀(국산) · 고춧가루(국산)",
      quote: ingredientOrigins.slice(0, 4).join(" / "),
    });
    const product = { value: "대한민국", quote: "제조국: 대한민국" };
    expect(read({ origin: product }).origin).toEqual(product);
    expect(read({ origin: { value: "국산", quote: "쌀:국산" } }).origin?.value).toContain("쌀(국산)");
    expect(read({ origin: { value: "쌀:국산", quote: "원산지: 쌀:국산" }, ingredientOrigins: ["소맥분(밀:미국산,호주산)"] }).origin?.value).toBe("원재료: 밀(미국산, 호주산)");
    expect(read({ kind: "multiple" }).origin).toBeNull();
    for (const quote of ["원재료명:국산", "미국산,호주산", "제조원(국산)", "제조원: 서울특별시", "산도조절제(구연산)", "쌀(국산, 70%)"]) {
      expect(read({ ingredientOrigins: [quote] }).origin, quote).toBeNull();
    }
    const long = read({ ingredientOrigins: Array.from({ length: 35 }, (_, i) => "시험원료" + i + "(프랑스산)") });
    expect(labelReadingSchema.safeParse(long).success).toBe(true);
    expect(long.origin?.value).toMatch(/\(프랑스산\) 등$/u);
  });
  it("serves only optional reading fields understood by each app version", () => {
    const reading = readLabelResponse(raw({ kind: "single", expiryMark: "2028.02.16", visual: { name: "라면", clues: "라면 그림" } }));
    const printed = labelReadingSchema.omit({ visual: true, expiryMark: true });
    const prior = labelReadingSchema.omit({ expiryMark: true });
    expect(printed.safeParse(labelReadingForClient(reading, {})).success).toBe(true);
    expect(prior.parse(labelReadingForClient(reading, { includeVisual: true })).visual).toEqual(reading.visual);
    expect(labelReadingForClient(reading, { includeExpiryMark: true })).not.toHaveProperty("visual");
    expect(labelReadingForClient(reading, { includeVisual: true, includeExpiryMark: true })).toEqual(reading);
  });
  it("keeps clear printed names while rejecting unsupported fields and lot dates", () => {
    const fields = { kind: "single", name: printed("들깨수제비"), manufacturer: { value: "판매업체", quote: "판매원 판매업체" },
      netContent: { value: "750g", quote: "총 내용량 750g" }, innerContents: printed("20입"),
      casePack: { count: 8, unit: "봉", quote: "1박스 = 18봉" }, expiry: { value: "2027-02-30", quote: "소비기한 2027.02.30" } };
    const read = readLabelResponse(raw(fields));
    expect(read).toMatchObject({ name: printed("들깨수제비"), netContent: fields.netContent, manufacturer: null, expiry: null, innerContents: null, casePack: null });
    const good = readLabelResponse(raw({ ...fields, casePack: { count: 18, unit: "봉", quote: "1박스 = 18봉" },
      expiry: { value: "2027-02-17", quote: "소비기한 2027. 2. 17" } }));
    expect(good.casePack?.count).toBe(18); expect(good.expiry?.value).toBe("2027-02-17");
    expect(readLabelResponse(raw({ ...fields, expiry: { value: "2027-02-17", quote: "제조일 2027.02.17 소비기한 별도 표기" } })).expiry).toBeNull();
    for (const quote of ["소비기한 2027.02.17 / 2027.02.20", "소비기한 2027.02.17 · 소비기한 2027.02.20"]) {
      expect(readLabelResponse(raw({ ...fields, expiry: { value: "2027-02-17", quote } })).expiry).toBeNull();
    }
    expect(readLabelResponse(raw({ ...fields, expiry: { value: "2027-02-17", quote: "제조일 26.11.27 소비기한 27.2.17" } })).expiry?.value).toBe("2027-02-17");
    expect(readLabelResponse(raw({ ...fields, kind: "multiple" })).name).toBeNull();
    expect(readLabelResponse(raw({ kind: "single", name: printed("단호박 미니전") })).casePack).toBeNull();
    expect(labelReadingSchema.safeParse({ ...good, initialStock: 18 }).success).toBe(false);
  });
  it("keeps a factory's name in its own row and accepts counted units per case in either order", () => {
    const factory = (value: string, quote: string) => readLabelResponse(raw({ kind: "single", manufacturer: { value, quote } })).manufacturer?.value;
    expect(factory("팔도", "제조원 팔도 이천공장 F1")).toBe("팔도");
    expect(factory("GS", "제조원 팔도 / 유통전문판매원 GS")).toBeUndefined();
    expect(factory("GS", "유통전문판매원 GS")).toBeUndefined();
    const pack = (quote: string) => readLabelResponse(raw({ kind: "single", casePack: { count: 12, unit: "봉", quote } })).casePack?.count;
    expect(pack("12봉/박스")).toBe(12);
    expect(pack("12봉 / 1 BOX")).toBe(12);
    expect(pack("112봉/박스")).toBeUndefined();
    expect(pack("12개/봉")).toBeUndefined();
  });
  it("requires product-country evidence and accepts dates printed on either side of the expiry label", () => {
    const date = "2027-02-17";
    const expiry = (quote: string) => readLabelResponse(raw({ kind: "single", expiry: { value: date, quote } })).expiry?.value;
    for (const quote of ["EXP. 2027/02/17", "2027.02.17까지 (소비기한)", "유통기한 27년 2월 17일까지", "MFG 2026-11-01 / EXP 20270217"]) expect(expiry(quote), quote).toBe(date);
    for (const quote of ["품질유지기한 2027.02.17", "2027.02.17", "소비기한 별도 표기 / 포장일 2027.02.17", "제조일 2027.02.17 소비기한 별도 표기", "EXP 2027.02.17 / 2027.03.20", "2027.03.20 / 2027.02.17 (소비기한)"]) expect(expiry(quote), quote).toBeUndefined();
    expect(readLabelResponse(raw({kind: "single", expiry: {value: "2005-06-07", quote: "EXP 05/06/07"}})).expiry).toBeNull();
    const origin = (quote: string, value: string) => readLabelResponse(raw({ kind: "single", origin: { value, quote } })).origin?.value;
    for (const [quote, value] of [["원산지: 국내산", "국내산"], ["제조국명: 베트남", "베트남"], ["Product of Italy", "Italy"], ["Made in Korea", "Korea"]]) expect(origin(quote!, value!), quote).toBe(value);
    expect(origin("원산지: 돼지고기(국내산)", "돼지고기(국내산)")).toBeUndefined();
    for (const quote of ["원재료명 | 원산지: 국내산", "판매원 주소: 국내산", "돼지고기 원산지: 국내산", "원재료: 국내산", "원산지: 돼지고기(국내산)"]) expect(origin(quote, "국내산"), quote).toBeUndefined();
  });
  it("returns only active exact GTIN matches and never converts shelf life into an expiry", async () => {
    const row = { BAR_CD: "8801791000192", END_DT: "", CLSBIZ_DT: "", PRDLST_REPORT_NO: "110", PRDLST_NM: "쌈장", BSSH_NM: "검증식품", PRDLST_DCNM: "혼합장", POG_DAYCNT: "제조일로부터 24개월" };
    const get = fetchResult({ C005: { RESULT: { CODE: "INFO-000" }, row: [row, { ...row, PRDLST_REPORT_NO: "111", END_DT: "20150202" },
      { ...row, PRDLST_REPORT_NO: "112", CLSBIZ_DT: "20250101" }, { ...row, PRDLST_REPORT_NO: "113", BAR_CD: "036000291452" }] } });
    expect(await findFoodProducts({ by: "code", value: row.BAR_CD }, "test", get)).toEqual({ status: "ok", more: false,
      items: [{ reportNo: "110", name: "쌈장", manufacturer: "검증식품", category: "혼합장" }] });
  });
  it("retries a busy provider key once and returns a recoverable status if it stays busy", async () => {
    const busy = { RESULT: { CODE: "INFO-500" } };
    const query = { by: "name", value: "고기만두" } as const;
    const recover = fetchResult(busy).mockImplementationOnce(async () => Response.json(busy))
      .mockImplementationOnce(async () => Response.json({ I1250: { RESULT: { CODE: "INFO-200" } } }));
    expect((await findFoodProducts(query, "test", recover)).status).toBe("ok");
    expect(recover).toHaveBeenCalledTimes(2);
    const occupied = fetchResult(busy);
    expect((await findFoodProducts(query, "test", occupied)).status).toBe("unavailable");
    expect(occupied).toHaveBeenCalledTimes(2);
  });
  it("keeps same-name candidates separate by report, filters discontinued rows, and degrades without a key", async () => {
    const row = { PRDLST_REPORT_NO: "100", PRDLST_NM: "고기만두", BSSH_NM: "A", PRODUCTION: "아니오" };
    const get = fetchResult({ I1250: { RESULT: { CODE: "INFO-000" }, total_count: "50", row: [row, { ...row, PRDLST_REPORT_NO: "101", BSSH_NM: "B" },
      { ...row, PRDLST_REPORT_NO: "102", PRODUCTION: "예" }] } });
    const q = { by: "name", value: "고기만두" } as const;
    expect((await findFoodProducts(q, "", get)).status).toBe("unconfigured"); expect(get).not.toHaveBeenCalled();
    const result = await findFoodProducts(q, "test", get);
    expect(result.more).toBe(true); expect(result.items.map(i => i.manufacturer)).toEqual(["A", "B"]);
    expect((await findFoodProducts(q, "test", fetchResult({ RESULT: { CODE: "INFO-110" } }))).status).toBe("unconfigured");
    expect((await findFoodProducts(q, "test", fetchResult({ RESULT: { CODE: "INFO-300" } }))).status).toBe("unavailable");
  });
});
