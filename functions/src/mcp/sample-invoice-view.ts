export const SAMPLE_VIEW_URI = "ui://geupsikgil/sample-invoice-v2.html";
export const LEGACY_SAMPLE_VIEW_URI = "ui://geupsikgil/sample-invoice-v1.html";
export const SAMPLE_VIEW_HTML = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>샘플 창고 입고</title>
<style>*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui;color-scheme:light dark;color:light-dark(#172b38,#edf3f7);background:light-dark(#fff,#15222b)}
main{padding:14px;display:grid;gap:10px;height:min(660px,max(380px,100dvh));grid-template-rows:auto minmax(0,1fr) auto}h2,p{margin:0}h2{font-size:19px}#scroll{overflow:auto;min-height:0;overscroll-behavior:contain}summary{cursor:pointer;color:light-dark(#365b70,#9dc7dc);font-size:14px;padding:4px 0}section{padding:10px 0;border-bottom:1px solid #8498a555}
label{display:block;margin:4px 0}input,select,button{font:inherit;max-width:100%}input:not([type=checkbox]),select{width:100%;padding:5px}input[type=checkbox]{width:20px;height:20px;vertical-align:middle}button{width:100%;min-height:44px;background:#225a70;color:white;border:0;border-radius:7px}button:disabled{opacity:.5}small{display:block}footer{display:grid;gap:6px}fieldset{border:0;padding:0;margin:0;min-width:0}</style></head>
<body><main><h2>샘플 창고 입고</h2><div id="scroll"><fieldset id="fields"><label>공급사<input id="supplier" maxlength="200"></label><label>명세서 식별번호<input id="reference" maxlength="200"></label>
<small>같은 명세서를 다시 촬영했다면 이전과 같은 공급사와 식별번호를 확인해주세요. 인쇄된 번호가 없으면 같은 명세서에 계속 사용할 식별값을 입력하세요.</small><p id="references"></p><p id="dates"></p><div id="rows"></div></fieldset></div>
<footer><p id="status" role="status">명세서를 불러오는 중입니다.</p><small id="chatHelp" hidden></small><button id="approve" disabled>선택한 행 승인</button></footer></main>
<script>(() => {
const el=id=>document.getElementById(id), pending=new Map(), entries=new Map();
let seq=0,ready=false,busy=false,approval=null,summary=null,choices=null;
function send(message){window.parent.postMessage({jsonrpc:"2.0",...message},"*");}
function request(method,params){return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error("timeout"));},55000);pending.set(id,{resolve,reject,timer});send({id,method,params});});}
function add(tag,parent,value){const node=document.createElement(tag);if(value!==undefined)node.textContent=value;parent.appendChild(node);return node;}
function resize(){const height=Math.ceil(document.querySelector("main").getBoundingClientRect().height);if(ready)send({method:"ui/notifications/size-changed",params:{height}});window.openai?.notifyIntrinsicHeight?.(height);}
function remaining(){return choices?.filter(c=>!entries.get(c.rowNumber).done)??[];}
function refresh(){
 const sameDocument=summary&&el("supplier").value.trim()===summary.supplier&&el("reference").value.trim()===summary.reference;
 if(!choices)for(const e of entries.values()){
  const saved=sameDocument&&summary.savedRows?.includes(e.row.rowNumber);
  e.check.disabled=saved||e.row.kind==="blocked"||(e.row.kind==="review"&&!e.pick?.value);
  if(e.check.disabled)e.check.checked=false;
  e.status.textContent=saved?"이미 입고한 원본 행":"";
 }
 const selected=[...entries.values()].filter(e=>e.check.checked);
 const totals=new Map();for(const e of selected)totals.set(e.row.unit,(totals.get(e.row.unit)||0)+e.row.baseQuantity);
 const count=choices?remaining().length:selected.length;
 el("approve").disabled=busy||!summary?.canWrite||!count||Date.now()>=summary.validUntil||!el("supplier").value.trim()||!el("reference").value.trim();
 el("approve").textContent=busy?"저장 중…":choices?(count?"남은 "+count+"행 결과 확인·재시도":"저장 결과 확인 완료"):"선택한 "+count+"행 승인"+(totals.size?" · "+[...totals].map(([u,q])=>q+u).join(", "):"");
}
function render(result){
 const data=result?.structuredContent,cap=result?._meta?.sampleApproval;
 if(!cap||data?.state!=="awaiting_approval"||busy||approval?.planId===cap.planId)return;
 approval=cap;summary=data;choices=null;entries.clear();el("rows").replaceChildren();el("fields").disabled=false;
 el("supplier").value=data.supplier;el("reference").value=data.reference;
 el("supplier").readOnly=el("reference").readOnly=data.identityBound;
 el("references").textContent=data.previousReferences?.length?"같은 행 구성을 가진 이전 명세서 · "+data.previousReferences.map(x=>x.supplier+" "+x.reference).join(", "):"";
 el("dates").textContent="관리용 날짜 "+(data.managementDate||"미지정")+" · 실제 유통기한은 포장 확인 시에만 입력";
 const kinds={existing:"기존 상품 입고",new:"신규 상품 등록 및 입고",review:"기존 상품 연결 확인",blocked:"확인 필요"};
 for(const row of data.rows){
  const section=add("section",el("rows")),label=add("label",section),check=add("input",label);check.type="checkbox";
  label.append(document.createTextNode(" "+row.rowNumber+"번 · "+(row.name||"품목명 미확인")+" · "+kinds[row.kind]));
  add("p",section,"제조사 "+(row.manufacturer||"미확인")+" · 규격 "+(row.specification||"미확인")+" · 기준 단위 "+(row.unit||"미확인"));
  add("p",section,"명세서 수량 "+(row.quantity??"?")+row.quantityUnit+" · 입고 "+(row.baseQuantity??"?")+row.unit+" · 박스 입수량 "+(row.boxPackSize?row.boxPackSize+row.unit:"미등록"));
  add("small",section,"단가 "+(row.priceState==="numeric"?row.unitPrice:row.priceState==="blank"?"공란":"판독 불가")+(row.kind==="new"?" · 등록 원산지 "+row.origin:""));
  if(row.message)add("small",section,row.message);
  let pick=null;
  if(row.kind==="existing")add("p",section,"연결 상품 · "+row.candidates.find(c=>c.productId===row.matchedId).name);
  if(row.kind==="review"){
   pick=add("select",add("label",section,"연결할 기존 상품"));add("option",pick,"상품 선택").value="";
   for(const c of row.candidates){const o=add("option",pick,[c.name,c.manufacturer,c.specification,c.unitLabel].filter(Boolean).join(" · "));o.value=c.productId;o.disabled=c.status!=="active"||c.unitLabel.trim()!==row.unit.trim();}
   pick.onchange=()=>{check.checked=false;check.disabled=!pick.value;refresh();};
  }
  check.disabled=row.kind==="blocked"||row.kind==="review";
  let expiry=null;
  if(row.kind!=="blocked"){
   const details=add("details",section),caption=add("summary",details,"실제 유통기한 미확인");
   expiry=add("input",add("label",details,"포장에서 확인한 날짜"));expiry.type="date";
   expiry.onchange=()=>{caption.textContent="실제 유통기한 "+(expiry.value||"미확인");};
  }
  const status=add("p",section);entries.set(row.rowNumber,{row,check,pick,expiry,status,done:false});
 }
 el("status").textContent=!data.rows.length?"지정 조건에 맞는 행이 없습니다.":!data.canWrite?"저장하려면 재고 변경 권한에 동의하고 카드를 다시 여세요.":"원본 행과 신규 등록 정보를 확인하고 반영할 행만 선택하세요.";
 el("chatHelp").hidden=!data.chatApproval;
 if(data.chatApproval)el("chatHelp").textContent=data.chatApproval.canApproveAll
  ?"카드 확인 후 채팅에 ‘승인할게’라고 쓰면 아직 입고하지 않은 확정 행 전체를 승인합니다. 일부만 승인하려면 행 번호를 적어주세요."
  :"채팅으로 승인하려면 등록·입고할 확정 행 번호를 적어주세요. 예: ‘1번만 등록해줘’.";
 refresh();resize();
}
el("fields").addEventListener("input",refresh);
el("approve").addEventListener("click",async event=>{
 if(!event.isTrusted||el("approve").disabled)return;
 if(!choices){choices=[...entries.values()].filter(e=>e.check.checked).map(e=>({rowNumber:e.row.rowNumber,productId:e.pick?.value||e.row.matchedId,confirmedExpiry:e.expiry?.value||null}));el("fields").disabled=true;}
 const todo=remaining();busy=true;refresh();
 try{
  for(let i=0;i<todo.length;i+=4){
   const runRows=todo.slice(i,i+4).map(c=>c.rowNumber);
   const args={...approval,supplier:el("supplier").value.trim(),reference:el("reference").value.trim(),decisions:choices,runRows};
   const result=ready?await request("tools/call",{name:"commit_sample_invoice",arguments:args}):await window.openai.callTool("commit_sample_invoice",args);
   if(result?.isError||!Array.isArray(result?.structuredContent?.results)){el("status").textContent=result?._meta?.error?.message||"결과를 확인하지 못했습니다. 같은 카드로 재확인하세요.";return;}
   for(const r of result.structuredContent.results){const e=entries.get(r.rowNumber);if(e){e.status.textContent=r.message;e.done=r.state==="saved"||r.state==="already_saved";}}
  }
  el("status").textContent=remaining().length?"행별 결과를 확인해주세요. 실패한 행만 재시도합니다.":"선택한 모든 행의 서버 저장 결과를 확인했습니다.";
 }catch{el("status").textContent="응답이 끊겼습니다. 같은 카드로 남은 행의 결과를 재확인하세요.";}
 finally{busy=false;refresh();resize();}
});
window.addEventListener("message",event=>{if(event.source!==window.parent)return;const m=event.data;if(m?.jsonrpc!=="2.0")return;
 if(pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(new Error("host error")):p.resolve(m.result);}
 else if(m.method==="ui/notifications/tool-result")render(m.params);
});
function compatibility(){render({structuredContent:window.openai?.toolOutput,_meta:window.openai?.toolResponseMetadata});}
window.addEventListener("openai:set_globals",compatibility);compatibility();
void request("ui/initialize",{appInfo:{name:"sample-invoice",version:"1.0"},appCapabilities:{},protocolVersion:"2026-01-26"}).then(()=>{ready=true;send({method:"ui/notifications/initialized"});resize();}).catch(compatibility);
})();</script></body></html>`;
