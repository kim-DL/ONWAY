export const LEGACY_DELIVERY_WRITE_VIEW_URI = "ui://geupsikgil/delivery-registration-v1.html";
export const DELIVERY_WRITE_VIEW_URI = "ui://geupsikgil/delivery-registration-v2.html";
export const DELIVERY_WRITE_VIEW_META = { ui: { csp: { connectDomains: [], resourceDomains: [] } },
  "openai/widgetCSP": { connect_domains: [], resource_domains: [] }, "openai/widgetPrefersBorder": true,
  "openai/widgetDescription": "직원별 납품처 일괄 등록. 애매한 상호만 선택하고 한 번 승인합니다.",
  "openai/ui": { availableDisplayModes: ["inline", "fullscreen"] } };
export const DELIVERY_WRITE_VIEW_HTML = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>납품처 일괄 등록</title>
<style>
*{box-sizing:border-box}body{font:15px/1.45 system-ui;margin:0;padding:max(14px,env(safe-area-inset-top,0px),var(--safe-top,0px)) max(14px,env(safe-area-inset-right,0px),var(--safe-right,0px)) max(14px,env(safe-area-inset-bottom,0px),var(--safe-bottom,0px)) max(14px,env(safe-area-inset-left,0px),var(--safe-left,0px));color:light-dark(#1d3045,#eef3f9);background:light-dark(#fff,#151c25);color-scheme:light dark}
main{display:grid;gap:12px;max-width:960px;margin:0 auto;min-width:0}header{display:grid;gap:6px;min-width:0}.heading{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}h2,h3,p{margin:0}h2{font-size:19px;letter-spacing:-.02em;min-width:0;overflow-wrap:anywhere}h3{font-size:14px}#expand{flex:none;border:1px solid #879cb455;background:transparent;color:inherit;font-size:13px;padding:8px 10px}#owner,#progress{overflow-wrap:anywhere}#progress{font-size:13px;color:light-dark(#446b91,#aac7e3)}
#rows{min-width:0;display:grid;align-content:start;gap:10px}article{padding:12px;border:1px solid #879cb444;border-radius:10px;display:grid;gap:7px;min-width:0;overflow-wrap:anywhere}.muted,small{font-size:13px;opacity:.8}.review{border-color:#bc995d77}.review-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.review-heading strong{min-width:0}.badge{flex:none;border:1px solid #bc995d55;border-radius:5px;padding:1px 6px;font-size:12px;color:light-dark(#8b632d,#e9bd7e)}
input[type=search],button{font:inherit;min-height:44px;border-radius:8px;padding:9px 11px}input[type=search]{width:100%;min-width:0;border:1px solid #879cb477;background:inherit;color:inherit}button{border:0;background:#446b91;color:#fff;font-weight:600;cursor:pointer}button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible{outline:2px solid #668fb6;outline-offset:2px}label{display:flex;align-items:center;gap:9px;min-height:44px;font-size:13px;overflow-wrap:anywhere}input[type=checkbox]{width:20px;height:20px;flex:none;margin:0}.options{display:flex;flex-wrap:wrap;gap:0 18px}.chosen{font-size:14px;font-weight:600;color:light-dark(#446b91,#aac7e3)}
footer{display:grid;gap:6px;min-width:0;border-top:1px solid #879cb433;padding-top:10px}#status{font-size:13px;line-height:1.45;overflow-wrap:anywhere}.suggestions{display:grid;gap:5px}.suggestions:empty{display:none}.suggestions button{display:grid;gap:2px;text-align:left;background:light-dark(#edf2f7,#253346);color:inherit;overflow-wrap:anywhere;min-width:0}.suggestions strong{font-size:14px}.suggestions small{font-size:12px;font-weight:400}.connected{display:grid;gap:8px;min-width:0}#matched{list-style:none;margin:0;padding:0;border:1px solid #879cb444;border-radius:10px;overflow-wrap:anywhere}#matched li{display:grid;gap:2px;padding:9px 12px;min-width:0}#matched li+li{border-top:1px solid #879cb433}#matched strong{font-size:14px}#matched small{font-size:12px}.failure{color:light-dark(#8b632d,#e9bd7e)}
body.expanded{height:var(--available-height);overflow:hidden}body.expanded main{height:100%;grid-template-rows:auto minmax(0,1fr) auto}body.expanded #rows{overflow:auto;min-height:0;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:3px}[hidden]{display:none!important}
</style></head><body>
<main><header><div class="heading"><h2>납품처 일괄 등록</h2><button id="expand" hidden>크게 보기</button></div><p id="owner" class="muted"></p><p id="progress" role="status"></p></header><div id="rows"></div><footer><p id="status" role="status">사진을 확인하는 중입니다.</p><label id="date-label" hidden><input id="date" type="checkbox">이 사진은 오늘 납품 건입니다.</label><label id="confirm-label" hidden><input id="confirm" type="checkbox">대상 직원과 등록할 거래처를 확인했습니다.</label><button id="approve" disabled hidden>승인하고 등록</button><button id="check" hidden>분석 결과 확인</button></footer></main>
<script>(()=>{
const el=id=>document.getElementById(id),pending=new Map(),selections=new Map();let seq=0,ready=false,current=null,approval=null,targetFiles=[],busy=false,attempt=null,closed=false;
const view={host:{},compat:{},switching:false,lastHeight:null,resultKey:null,globalsResultKey:null};
const send=m=>window.parent.postMessage({jsonrpc:'2.0',...m},'*');
function rpc(method,params,timeout=52000){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(new Error('timeout'))},timeout);pending.set(id,{resolve,reject,timer});send({id,method,params});});}
const call=(name,args)=>ready?rpc('tools/call',{name,arguments:args}):window.openai.callTool(name,args);
const positive=value=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:Infinity;
const inset=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:0;
function resize(){
  if(closed)return;
  const root=document.documentElement,body=document.body,host=view.host,visual=window.visualViewport,dimensions=host.containerDimensions||{};
  const height=Math.max(0,Math.min(innerHeight-inset(visual?.offsetTop),positive(visual?.height),positive(dimensions.height),positive(dimensions.maxHeight),positive(view.compat.maxHeight)));
  root.style.setProperty('--available-height',height+'px');
  for(const edge of ['top','right','bottom','left'])root.style.setProperty('--safe-'+edge,Math.max(inset(host.safeAreaInsets?.[edge]),inset(view.compat.safeArea?.insets?.[edge]))+'px');
  const padding=getComputedStyle(body),main=document.querySelector('main');
  const remaining=height-parseFloat(padding.paddingTop)-parseFloat(padding.paddingBottom)-document.querySelector('header').getBoundingClientRect().height-document.querySelector('footer').getBoundingClientRect().height-24;
  body.classList.toggle('expanded',host.displayMode==='fullscreen'&&remaining>=260);
  const canExpand=ready&&host.availableDisplayModes?.includes('fullscreen')||typeof window.openai?.requestDisplayMode==='function';
  el('expand').hidden=!canExpand;el('expand').disabled=view.switching;el('expand').textContent=host.displayMode==='fullscreen'?'작게 보기':'크게 보기';
  // Fullscreen geometry belongs to the host, including its short-height fallback.
  if(host.displayMode==='fullscreen')return;
  const natural=Math.ceil(main.getBoundingClientRect().height+parseFloat(padding.paddingTop)+parseFloat(padding.paddingBottom));
  if(natural===view.lastHeight)return;view.lastHeight=natural;
  if(ready)send({method:'ui/notifications/size-changed',params:{height:natural}});window.openai?.notifyIntrinsicHeight?.(natural);
}
function updateHost(context){
  const previous=view.host.displayMode;view.host={...view.host,...context};
  if(previous!==view.host.displayMode)view.lastHeight=null;resize();
}
async function changeMode(){
  if(closed||view.switching)return;view.switching=true;resize();
  const mode=view.host.displayMode==='fullscreen'?'inline':'fullscreen';
  try{
    const result=ready&&view.host.availableDisplayModes?.includes('fullscreen')?await rpc('ui/request-display-mode',{mode},5000):await window.openai?.requestDisplayMode?.({mode});
    if(!closed&&result?.mode)updateHost({displayMode:result.mode});
  }catch{}finally{view.switching=false;resize();}
}
function text(tag,value,parent){const node=document.createElement(tag);node.textContent=value;parent.appendChild(node);return node;}
function decisions(){return (current?.rows||[]).flatMap(row=>{if(row.status==='matched')return [{rowId:row.rowId,action:'connect',customerId:row.customerId,rememberAlias:false,aliasText:row.rawName||'확인',expectedAliasRevision:row.aliasRevision}];if(row.status!=='review')return [];const choice=selections.get(row.rowId);if(!choice)return [];if(choice.skip)return [{rowId:row.rowId,action:'skip'}];return choice.id?[{rowId:row.rowId,action:'connect',customerId:choice.id,rememberAlias:choice.remember,aliasText:row.rawName||'확인',expectedAliasRevision:row.aliasRevision}]:[];});}
function refresh(){const chosen=decisions(),needDate=!current?.dateConfirmed&&chosen.some(d=>d.action==='connect'&&current.rows.find(r=>r.rowId===d.rowId)?.needsDateConfirmation);el('date-label').hidden=!needDate;el('approve').disabled=busy||!approval||current?.state==='processing'||!chosen.length||!el('confirm').checked||needDate&&!el('date').checked;document.querySelectorAll('#rows input,#rows button,#date,#confirm').forEach(node=>node.disabled=busy||!!attempt);el('approve').textContent=attempt?'같은 승인 결과 재확인':'승인하고 등록';}
function errorMessage(result){try{return result._meta?.error?.message||JSON.parse(result.content?.find(c=>c.type==='text')?.text||'{}').error?.message||'요청을 완료하지 못했어요.';}catch{return '요청을 완료하지 못했어요.';}}
async function freshFiles(files){return Promise.all(files.map(async(file,index)=>{if(index>=2||typeof window.openai?.getFileDownloadUrl!=='function')return file;try{const value=await window.openai.getFileDownloadUrl({fileId:file.file_id});return typeof value?.downloadUrl==='string'?{...file,download_url:value.downloadUrl}:file;}catch{return file;}}));}async function advance(){if(busy||closed||current?.state!=='processing'||!approval)return;busy=true;refresh();const saved=approval;try{const result=await call('continue_delivery_registration',{planId:saved.planId,revision:saved.revision,approvalToken:saved.approvalToken,files:await freshFiles(saved.files)});if(result.isError){el('status').textContent=errorMessage(result);return;}busy=false;show(result);}catch{el('status').textContent='분석 응답을 확인하지 못했어요. 같은 사진 등록 요청으로 완료한 결과를 다시 확인할 수 있어요. 자동 재분석하지 않습니다.';}finally{busy=false;refresh();resize();}}
function show(result){if(closed)return;if(result?.isError){el('status').textContent=errorMessage(result);return;}const s=result?.structuredContent;if(!s)return;const key=JSON.stringify([s,result._meta||null]);if(key===view.resultKey)return;view.resultKey=key;if(current?.planId!==s.planId)selections.clear();current=s;el('check').hidden=true;approval=result._meta?.deliveryApproval||null;targetFiles=result._meta?.deliveryTargetFiles||[];el('rows').replaceChildren();el('confirm').checked=false;el('date').checked=false;attempt=null;
el('owner').textContent=s.owner?s.owner.displayName+' · '+s.date+' · 내 납품처 + 오늘 납품처':s.date;
el('approve').hidden=s.state==='target_required'||s.state==='committed'||!s.rows.some(r=>r.status==='matched'||r.status==='review');el('confirm-label').hidden=el('approve').hidden;
if(s.state==='target_required'){el('status').textContent=s.note;for(const candidate of s.employeeCandidates){const duplicate=s.employeeCandidates.filter(c=>c.displayName===candidate.displayName).length>1;const button=text('button',candidate.displayName+(duplicate?' · '+candidate.employeeId:''),el('rows'));button.addEventListener('click',async e=>{if(!e.isTrusted||busy)return;busy=true;button.disabled=true;try{const result=await call('preview_delivery_registration',{files:await freshFiles(targetFiles),target:{employeeId:candidate.employeeId}});busy=false;show(result);}catch{el('status').textContent='대상 직원을 다시 선택해주세요.';}finally{busy=false;}});}resize();return;}
const done=s.sources.filter(f=>!['queued','processing'].includes(f.state)).length;el('progress').textContent=done+'/'+s.sources.length+'장 · 자동 연결 '+s.matchedCount+'곳 · 확인 '+s.reviewCount+'곳'+(s.registeredCount?' · 등록 '+s.registeredCount+'곳':'');
for(const source of s.sources.filter(f=>['failed','unknown'].includes(f.state)))text('p',source.sourceId.replace('source-','사진 ')+' · '+source.message,el('rows')).className='failure';
const matched=s.rows.filter(r=>r.status==='matched'||r.status==='registered');
for(const row of s.rows.filter(r=>r.status==='review')){const article=document.createElement('article');article.className='review';el('rows').appendChild(article);const heading=text('div','',article);heading.className='review-heading';text('strong',row.rawName||'읽기 어려운 상호',heading);text('span','확인',heading).className='badge';if(row.address)text('small',row.address,article);if(row.reason)text('small',row.reason,article);const chosen=text('p','거래처를 선택해주세요.',article),search=document.createElement('input');chosen.className='chosen';search.type='search';search.placeholder='기존 거래처 검색';search.setAttribute('aria-label',row.rawName+' 거래처 검색');article.appendChild(search);const suggestions=text('div','',article);suggestions.className='suggestions';const choice=selections.get(row.rowId)||{id:null,remember:false,skip:false};chosen.hidden=!choice.id&&!choice.skip;if(choice.skip)chosen.textContent='이번 목록에서 제외';else if(choice.id)chosen.textContent=approval?.customers.find(c=>c.customerId===choice.id)?.name||row.rawName;selections.set(row.rowId,choice);
function suggest(){suggestions.replaceChildren();const q=search.value.replace(/\\s/g,'').toLowerCase();const choices=(approval?.customers||[]).filter(c=>q?(c.name+' '+c.address).replace(/\\s/g,'').toLowerCase().includes(q):row.candidateIds.includes(c.customerId)).slice(0,10);for(const c of choices){const button=text('button','',suggestions);text('strong',c.name,button);if(c.address)text('small',c.address,button);button.addEventListener('click',()=>{choice.id=c.customerId;choice.skip=false;chosen.textContent=c.name;chosen.hidden=false;skip.checked=false;suggestions.replaceChildren();refresh();});}}
search.addEventListener('input',suggest);suggest();const options=text('div','',article);options.className='options';const rememberLabel=document.createElement('label'),remember=document.createElement('input');remember.type='checkbox';remember.checked=choice.remember;rememberLabel.appendChild(remember);text('span','이 줄임말 기억',rememberLabel);options.appendChild(rememberLabel);remember.addEventListener('change',()=>{choice.remember=remember.checked;});const skipLabel=document.createElement('label'),skip=document.createElement('input');skip.type='checkbox';skip.checked=choice.skip;skipLabel.appendChild(skip);text('span','이번에 제외',skipLabel);options.appendChild(skipLabel);skip.addEventListener('change',()=>{choice.skip=skip.checked;if(skip.checked){choice.id=null;chosen.textContent='이번 목록에서 제외';}else chosen.textContent='거래처를 선택해주세요.';chosen.hidden=!choice.skip&&!choice.id;refresh();});}
if(matched.length){const section=text('section','',el('rows'));section.className='connected';text('h3','연결된 거래처 '+matched.length+'곳',section);const list=text('ol','',section);list.id='matched';for(const row of matched){const customer=approval?.customers.find(c=>c.customerId===row.customerId),item=text('li','',list);text('strong',(row.status==='registered'?'✓ ':'')+(customer?.name||row.rawName),item);const address=customer?.address||row.address;if(address)text('small',address,item);}}
el('status').textContent=s.state==='processing'?'나머지 사진도 이어서 분석합니다.':s.state==='committed'?(s.registeredCount?'등록을 완료했어요.':'등록된 거래처가 없어요. 사진 처리 결과를 확인해주세요.'):(!s.rows.length?'등록할 거래처를 찾지 못했어요. 사진 처리 결과를 확인해주세요.':s.note?.startsWith('거래처 정보가')?s.note:'아직 저장하지 않았어요.');el('check').hidden=s.state!=='processing'||s.canContinue;refresh();resize();if(s.state==='processing'&&s.canContinue)queueMicrotask(advance);}
el('check').addEventListener('click',e=>{if(e.isTrusted)void advance();});el('date').addEventListener('change',refresh);el('confirm').addEventListener('change',refresh);el('approve').addEventListener('click',async e=>{if(!e.isTrusted||el('approve').disabled)return;busy=true;attempt??={planId:approval.planId,revision:approval.revision,approvalToken:approval.approvalToken,dateConfirmed:el('date').checked,decisions:decisions()};refresh();el('status').textContent='등록 결과를 확인하는 중입니다.';try{const result=await call('commit_delivery_registration',attempt);if(result.isError){el('status').textContent=errorMessage(result);if(result._meta?.error?.code!=='WRITE_RESULT_UNKNOWN')attempt=null;return;}busy=false;show(result);}catch{el('status').textContent='이미 저장됐을 수 있어요. 같은 승인 결과 재확인으로 중복 없이 확인합니다.';}finally{busy=false;refresh();resize();}});
function onMessage(e){
  if(e.source!==window.parent||closed)return;const m=e.data;if(!m||m.jsonrpc!=='2.0')return;
  if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(new Error('host error')):p.resolve(m.result);return;}
  if(m.method==='ui/notifications/tool-result')show(m.params);
  if(m.method==='ui/notifications/host-context-changed')updateHost(m.params);
  if(m.method==='ui/resource-teardown'){
    closed=true;approval=null;targetFiles=[];current=null;attempt=null;selections.clear();view.resultKey=null;view.globalsResultKey=null;
    observer.disconnect();window.removeEventListener('message',onMessage);window.removeEventListener('openai:set_globals',compatibility);window.removeEventListener('resize',resize);
    window.visualViewport?.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('scroll',resize);
    pending.forEach(p=>{clearTimeout(p.timer);p.reject(new Error('closed'));});pending.clear();
    if(m.id)send({id:m.id,result:{}});
  }
}
function compatibility(event){
  if(closed)return;const globals={...window.openai,...event?.detail?.globals},changes=event?.detail?.globals||globals;
  for(const key of ['maxHeight','safeArea'])if(key in changes)view.compat[key]=changes[key];
  updateHost(changes.displayMode?{displayMode:changes.displayMode}:{});
  if(globals.toolOutput){
    const meta=globals.toolResponseMetadata,envelope=meta?.mcp_tool_result||meta?.call_tool_result;
    const result=envelope?.structuredContent?envelope:{structuredContent:globals.toolOutput,_meta:envelope?._meta||meta};
    const key=JSON.stringify([result.structuredContent,result._meta||null]);
    if(key!==view.globalsResultKey){view.globalsResultKey=key;show(result);}
  }
}
el('expand').addEventListener('click',event=>{if(event.isTrusted)void changeMode();});
window.addEventListener('message',onMessage);window.addEventListener('openai:set_globals',compatibility);window.addEventListener('resize',resize);
window.visualViewport?.addEventListener('resize',resize);window.visualViewport?.addEventListener('scroll',resize);
const observer=new ResizeObserver(resize);for(const node of [document.querySelector('main'),document.querySelector('header'),document.querySelector('footer')])observer.observe(node);
compatibility();void rpc('ui/initialize',{appInfo:{name:'geupsikgil-delivery-registration',version:'1.15.2'},appCapabilities:{availableDisplayModes:['inline','fullscreen']},protocolVersion:'2026-01-26'}).then(result=>{
  if(closed)return;ready=true;view.lastHeight=null;updateHost({...result.hostCapabilities,...result.hostContext});send({method:'ui/notifications/initialized'});resize();
  if(current?.state==='processing'&&current.canContinue)void advance();
}).catch(()=>compatibility());
})();</script></body></html>`;
