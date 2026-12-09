import { describe,it,expect,vi } from "vitest";
import sharp from "sharp";
import { sampleInvoiceReader } from "../../src/mcp/sample-invoice-reader.js";
import { prepareSampleRows, sampleChatSelection, samplePreviewInput } from "../../src/mcp/sample-invoice-model.js";
import { sampleFixture } from "./sample-invoice-fixture.js";
const input=samplePreviewInput.parse({files:[{file_id:"demo",download_url:"https://demo.invalid/test"}],selection:"blank_price",managementDate:"2027-06-08",missingOrigin:"미확인"});
const sku={productId:"demo",name:"오징어김치전 1kg",manufacturer:"사옹원",specification:"",unitLabel:"봉",revision:1,stockRevision:1,status:"active" as const};
describe("sample invoice extraction and matching",()=>{
  it("accepts explicit chat approval and exact row subsets", () => {
    for (const command of ["승인할게", "승인할께.", "등록해줘", "모두 등록해 주세요!"]) {
      expect(sampleChatSelection(command)).toBe("all");
    }
    expect(sampleChatSelection("1번과 6번만 등록해줘")).toEqual([1, 6]);
    expect(sampleChatSelection("1·4·6·8·9번만 승인할게")).toEqual([1, 4, 6, 8, 9]);
    for (const command of ["‘등록해줘’", "등록해줘?", "승인하지 마", "승인할게요?", "승인할게. 아직 저장하지 마.",
      "일부만 등록해줘", "0번만 승인할게", "1번과 1번만 등록해줘", "다른 카드 등록해줘"]) {
      expect(sampleChatSelection(command)).toBeNull();
    }
  });
  it("reads a single synthetic photo with a structured vision request and handles a refused response",async()=>{
    const doc=sampleFixture();
    const image=await sharp(Buffer.from('<svg width="550" height="550" xmlns="http://www.w3.org/2000/svg"><rect width="550" height="550" fill="white"/>'+doc.rows.map((r,i)=>'<text x="10" y="'+(30+i*45)+'">'+[r.rowNumber,r.name,r.quantity,r.unit,r.unitPrice??""].join("  ")+'</text>').join("")+'</svg>')).png().toBuffer();
    const printed = { ...doc, rows: doc.rows.map(({quantityUnit, ...row}) => ({...row, printedQuantityUnit: quantityUnit})) };
    const mock=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(printed)}]}]})})
      .mockResolvedValueOnce({ok:true,json:async()=>({status:"completed",output:[{type:"message",content:[{type:"refusal"}]}]})});
    const reader=sampleInvoiceReader(["demo.invalid"],()=>"synthetic", "demo",undefined,mock,async()=>image);
    const result=await reader(input.files[0]!);
    expect(result.document).toEqual(doc);
    const request=JSON.parse(mock.mock.calls[0]![1].body);
    expect(request.store).toBe(false);
    expect(request.text.format).toMatchObject({strict:true,type:"json_schema"});
    expect(request.input[0].content[0].image_url).toMatch(/^data:image\/jpeg;base64,/);
    await expect(reader(input.files[0]!)).rejects.toMatchObject({code:"failed-precondition"});
  });
  it("preserves original numbers, excludes numeric zero and does not merge a paid line",()=>{
    const rows=prepareSampleRows(sampleFixture(),input,[sku]);
    expect(rows.map(r=>[r.rowNumber,r.kind,r.baseQuantity])).toEqual([[1,"new",10],[4,"existing",2],[6,"new",2],[8,"new",2],[9,"new",2]]);
    expect(rows.reduce((sum,r)=>sum+r.baseQuantity!,0)).toBe(18);
    expect(rows.every(r=>r.origin==="미확인"&&r.boxPackSize===5)).toBe(true);
  });
  it("blocks unreadable price, unknown units, conflicting and multiple matches",()=>{
    const doc=sampleFixture();doc.rows[1]!.priceState="unreadable";doc.rows[1]!.unitPrice=null;doc.rows[0]!.quantityUnit="?";
    const rows=prepareSampleRows(doc,input,[sku,{...sku,productId:"other"}]);
    expect(rows.filter(r=>r.kind==="blocked").map(r=>r.rowNumber)).toEqual([1,2]);
    expect(rows.find(r=>r.rowNumber===4)?.kind).toBe("review");
    const uncertain=sampleFixture();uncertain.rows[3]!.name="매운맛 오징어김치전";uncertain.rows[3]!.brand="";
    expect(prepareSampleRows(uncertain,input,[sku]).find(r=>r.rowNumber===4)?.kind).toBe("review");
    expect(prepareSampleRows(doc,input,[{...sku,manufacturer:"다른 제조사"}]).find(r=>r.rowNumber===4)?.kind).toBe("review");
    doc.rows[0]!.quantityUnit="박스";doc.rows[0]!.quantity=2;
    expect(prepareSampleRows(doc,{...input,selection:[1]},[])[0]?.baseQuantity).toBe(10);
  });
  it("resolves the maker and joined family printed on Saongwon rows without using the header alone", () => {
    const doc = sampleFixture();
    const row = doc.rows[3]!;
    Object.assign(row, { name: "(냉동)사옹원/봄단비오징어김치전", manufacturer: "", brand: "" });
    const one = () => prepareSampleRows(doc, { ...input, selection: [4] }, [sku])[0];
    expect(one()).toMatchObject({ manufacturer: "사옹원", kind: "existing", baseQuantity: 2 });
    Object.assign(row, { name: "(냉동)사옹원/봄단비오징어김치전1kg*5봉", specification: "1kg*5봉", brand: "사옹원" });
    expect(one()).toMatchObject({ name: "봄단비 오징어김치전", specification: "1kg", kind: "existing", baseQuantity: 2 });
    row.quantityUnit = "";
    expect(one()?.kind).toBe("blocked");
    row.quantityUnit = "봉";
    row.name = "미등록 품목";
    expect(one()).toMatchObject({ manufacturer: "", kind: "blocked" });
  });
  it("requires complete, consistently numbered evidence for each selected row",()=>{
    const doc=sampleFixture();expect(()=>prepareSampleRows({...doc,complete:false},input,[])).toThrow();
    expect(()=>prepareSampleRows(doc,{...input,selection:[20]},[])).toThrow();
    doc.rows[0]!.rowNumber=4;expect(()=>prepareSampleRows(doc,input,[])).toThrow();
  });
});
