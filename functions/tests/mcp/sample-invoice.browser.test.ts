import { chromium, webkit, expect as dom } from "@playwright/test";
import { it,describe,expect } from "vitest";
import { SAMPLE_VIEW_HTML } from "../../src/mcp/sample-invoice-view.js";
import { prepareSampleRows, type Sku } from "../../src/mcp/sample-invoice-model.js";
import { sampleFixture } from "./sample-invoice-fixture.js";

for (const engine of [chromium,webkit]) describe.skipIf(process.env.MCP_BROWSER_TEST!=="true")("sample approval / "+engine.name(),()=>{
  it("requires selection, separates the dates, and retries only the failed row",async()=>{
    const browser=await engine.launch();
    try {
      const page=await browser.newPage({viewport:{width:320,height:550}});
      const sku:Sku={productId:"demo",name:"오징어김치전 1kg",specification:"",manufacturer:"사옹원",unitLabel:"봉",status:"active",revision:1,stockRevision:1};
      const rows=prepareSampleRows(sampleFixture(),{files:[],selection:"blank_price",managementDate:"2027-06-08",missingOrigin:"미확인",requireWriteAccess:false},[sku]);
      const summary={rows,supplier:"사옹원",reference:"TEST",managementDate:"2027-06-08",validUntil:Date.now()+60000,canWrite:true,state:"awaiting_approval",
        chatApproval:{planId:"demo",eligibleRows:[1,4,6,8,9],canApproveAll:true}};
      await page.setContent('<iframe style="width:100%;height:500px;border:0" sandbox="allow-scripts"></iframe>');
      await page.evaluate(({html,summary})=>{
        const iframe=document.querySelector("iframe")!;
        const calls:number[][]=[];Object.assign(window,{calls});
        window.addEventListener("message",event=>{
          const m=event.data;if(event.source!==iframe.contentWindow||!m?.method)return;
          const send=(msg:object)=>iframe.contentWindow!.postMessage({jsonrpc:"2.0",...msg},"*");
          if(m.method==="ui/initialize")send({id:m.id,result:{}});
          if(m.method==="ui/notifications/initialized")send({method:"ui/notifications/tool-result",params:{structuredContent:summary,_meta:{sampleApproval:{planId:"demo",approvalToken:"synthetic"}}}});
          if(m.method==="tools/call"){const run=m.params.arguments.runRows;calls.push(run);
            send({id:m.id,result:{structuredContent:{results:run.map((n:number)=>({rowNumber:n,state:calls.length===1&&n===4?"failed":"saved",message:calls.length===1&&n===4?"다시 확인":"저장 완료"}))}}});}
        });
        iframe.srcdoc=html;
      },{html:SAMPLE_VIEW_HTML,summary});
      const frame=page.frameLocator("iframe"),button=frame.getByRole("button");
      await dom(frame.getByText(/관리용 날짜 2027-06-08/)).toBeVisible();
      await dom(frame.getByText(/채팅에 ‘승인할게’/)).toBeVisible();
      await dom(frame.getByRole("checkbox")).toHaveCount(5);
      await dom(button).toBeDisabled();
      expect(await frame.locator("footer").evaluate(e=>e.getBoundingClientRect().bottom<=window.innerHeight)).toBe(true);
      await frame.getByRole("checkbox",{name:/1번/}).check();
      await frame.getByRole("checkbox",{name:/4번/}).check();
      await dom(button).toContainText("12봉");
      await frame.getByRole("button").evaluate(b=>(b as HTMLButtonElement).click());
      expect(await page.evaluate(()=>Reflect.get(window,"calls"))).toEqual([]);
      await button.click();
      await dom(button).toContainText("남은 1행");
      await button.click();await dom(button).toContainText("저장 결과 확인 완료");await dom(button).toBeDisabled();
      expect(await page.evaluate(()=>Reflect.get(window,"calls"))).toEqual([[1,4],[4]]);
      expect(await frame.locator("body").evaluate(b=>b.scrollWidth<=b.clientWidth)).toBe(true);
    }finally{await browser.close();}
  },30000);
});
