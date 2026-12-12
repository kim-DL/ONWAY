export const CUSTOMER_MAP_VIEW_URI = "ui://geupsikgil/customer-map-v1.html";

const tileOrigin = "https://tile.openstreetmap.org";
export const CUSTOMER_MAP_VIEW_META = {
  ui: { csp: { connectDomains: [], resourceDomains: [tileOrigin] } },
  "openai/widgetCSP": { connect_domains: [], resource_domains: [tileOrigin] },
  "openai/widgetDescription": "급식길의 거래처와 납품 위치를 표시합니다. 지도를 열거나 새로고침을 누르면 조회합니다.",
  "openai/widgetPrefersBorder": true,
  "openai/ui": { availableDisplayModes: ["inline", "fullscreen"] },
};

export const CUSTOMER_MAP_VIEW_HTML = String.raw`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="origin">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://tile.openstreetmap.org; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>급식길 거래처 지도</title><style>
*{box-sizing:border-box}body{margin:0;padding:12px;font:15px/1.5 system-ui,sans-serif;color:#202f35;background:#fff}
main{max-width:1100px;margin:auto}h1,p{margin:0}h1{font-size:20px}.bar,.actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}.bar{justify-content:space-between}
button,summary,label{font:inherit}button{color:inherit;border:1px solid #a3b2b7;background:white;border-radius:6px;cursor:pointer;padding:5px 9px;min-height:36px}
button:disabled{opacity:.6;cursor:default}button:focus-visible,#map:focus-visible,summary:focus-visible{outline:3px solid #11699b;outline-offset:1px}
label{display:flex;align-items:center;gap:5px}#status,#count,#tiles-status{color:#46595e;font-size:13px;margin:6px 0}#status[data-warning]{color:#913b19}
[hidden]{display:none!important}#map{position:relative;isolation:isolate;overflow:hidden;height:clamp(220px,48vh,470px);border:1px solid #abbcb9;border-radius:8px;background:#e3ebe8;touch-action:none;cursor:grab}
#map:active{cursor:grabbing}#tiles,#pins{position:absolute;inset:0;pointer-events:none}#tiles img{position:absolute;width:256px;height:256px;max-width:none;user-select:none}
#pins{width:100%;height:100%}.map-actions{position:absolute;z-index:2;left:8px;top:8px;display:flex;gap:3px}.map-actions button{font-weight:650;min-width:34px;padding:3px 7px}
.credit{position:absolute;right:0;bottom:0;background:white;color:#144553;font-size:11px;padding:1px 4px}
#selected{margin:5px 0;padding:5px 8px;background:#edf5f1;overflow-wrap:anywhere}details{border-top:1px solid #d6dfde}summary{cursor:pointer;padding:6px 0}
ul{list-style:none;margin:0;padding:0;max-height:24vh;overflow:auto}li{border-top:1px solid #e4ebea;padding:5px 2px;overflow-wrap:anywhere}li button{width:100%;border:0;text-align:left;padding:0;min-height:32px}
small{display:block;color:#4d6065}input{accent-color:#18695a}body[data-fullscreen] #map{height:clamp(280px,65vh,740px)}
@media(max-width:360px){body{padding:8px}.bar{align-items:flex-start}.actions{gap:5px}.actions button,.actions label{font-size:13px}}
</style></head><body><main>
<div class="bar"><h1>거래처 지도</h1><div class="actions"><label><input id="closed" type="checkbox">폐업 포함</label><button id="expand" type="button" hidden>크게 보기</button><button id="refresh" type="button">새로고침</button></div></div>
<p id="status" role="status">지도 연결 중입니다.</p>
<div id="map" role="region" tabindex="0" aria-label="거래처 위치 지도. 방향키로 이동하고 더하기와 빼기 키로 확대하거나 축소하세요." hidden>
<div id="tiles" aria-hidden="true"></div><canvas id="pins" aria-hidden="true"></canvas>
<div class="map-actions"><button id="plus" type="button" aria-label="지도 확대">+</button><button id="minus" type="button" aria-label="지도 축소">−</button><button id="fit" type="button">전체 위치</button></div>
<a class="credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
</div>
<p id="tiles-status" role="status" hidden>배경 지도를 불러오지 못했습니다. 아래 목록에서 거래처 주소를 확인하세요.</p>
<p id="selected" aria-live="polite" hidden></p><p id="count" hidden></p>
<details id="directory" hidden><summary>거래처 목록</summary><ul></ul></details>
</main><script>
(() => {
  'use strict';
  const element = id => document.getElementById(id);
  const map = element('map'), tiles = element('tiles'), canvas = element('pins'), directory = element('directory');
  const status = element('status'), list = directory.querySelector('ul');
  const tileOrigin = '${tileOrigin}';
  const snapshot = { rows: new Map(), time: null, version: null, selected: null };
  const camera = { x: .5, y: .5, zoom: 8 };
  const requests = new Map();
  const defaultQuotaCooldown = 15 * 60 * 1000;
  let nextId = 0, bridge = null, disabled = false, generation = 0, loading = false, exposed = true;
  let paused = false, retryAt = 0, inViewport = null, wasVisible = false, opening = true;
  let hostHeight = 0, drag = null, markers = [];
  let displayModes = [];
  function project(point) {
    const rad = Math.min(85.05112878, Math.max(-85.05112878, point.latitude)) * Math.PI / 180;
    return { x: (point.longitude + 180) / 360, y: (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 };
  }
  function visible() { return !disabled && !document.hidden && exposed && inViewport; }
  function bounds() { return { w: map.clientWidth, h: map.clientHeight, world: 256 * Math.pow(2, camera.zoom) }; }
  function fit() {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const row of snapshot.rows.values()) {
      if (!row.deliveryPoint)
        continue;
      const p = project(row.deliveryPoint);
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
      top = Math.min(top, p.y);
      bottom = Math.max(bottom, p.y);
    }
    if (left === Infinity)
      return;
    const { w, h } = bounds();
    const scale = Math.min(Math.max(24, w - 90) / Math.max(1e-12, right - left), Math.max(24, h - 90) / Math.max(1e-12, bottom - top));
    camera.x = (left + right) / 2;
    camera.y = (top + bottom) / 2;
    camera.zoom = Math.max(1, Math.min(16, Math.floor(Math.log2(scale / 256))));
    draw();
  }
  function draw() {
    if (map.hidden || !visible())
      return;
    const { w, h, world } = bounds();
    if (!w || !h)
      return;
    const left = camera.x * world - w / 2, top = camera.y * world - h / 2, side = world / 256;
    const needed = new Set(), existing = new Map(Array.from(tiles.children, img => [img.dataset.key, img]));
    function reportTiles() { element('tiles-status').hidden = !tiles.querySelector('[data-failed]'); }
    for (let x = Math.max(0, Math.floor(left / 256)); x <= Math.min(side - 1, Math.ceil((left + w) / 256) - 1); x++) {
      for (let y = Math.max(0, Math.floor(top / 256)); y <= Math.min(side - 1, Math.ceil((top + h) / 256) - 1); y++) {
        const key = camera.zoom + '/' + x + '/' + y;
        needed.add(key);
        let img = existing.get(key);
        if (!img) {
          img = document.createElement('img');
          img.alt = '';
          img.draggable = false;
          img.referrerPolicy = 'origin';
          img.dataset.key = key;
          img.onload = () => { delete img.dataset.failed; reportTiles(); };
          img.onerror = () => { img.dataset.failed = ''; reportTiles(); };
          tiles.append(img);
          img.src = tileOrigin + '/' + key + '.png';
        }
        img.style.left = (x * 256 - left) + 'px';
        img.style.top = (y * 256 - top) + 'px';
      }
    }
    for (const [key, img] of existing) {
      if (!needed.has(key))
        img.remove();
    }
    reportTiles();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    markers = [];
    for (const row of snapshot.rows.values()) {
      if (!row.deliveryPoint)
        continue;
      const p = project(row.deliveryPoint), x = p.x * world - left, y = p.y * world - top;
      if (x < -10 || x > w + 10 || y < -10 || y > h + 10)
        continue;
      markers.push({ x, y, row });
      ctx.beginPath();
      ctx.arc(x, y, row.customerId === snapshot.selected ? 8 : 6, 0, 2 * Math.PI);
      ctx.fillStyle = row.customerId === snapshot.selected ? '#ac3e12' : row.status === 'closed' ? '#5b6467' : '#116c59';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
    element('plus').disabled = camera.zoom >= 19;
    element('minus').disabled = camera.zoom <= 1;
  }
  function shift(dx, dy) { const { world } = bounds(); camera.x = Math.max(0, Math.min(1, camera.x + dx / world)); camera.y = Math.max(0, Math.min(1, camera.y + dy / world)); draw(); }
  function zoom(by) { camera.zoom = Math.max(1, Math.min(19, camera.zoom + by)); draw(); }
  element('plus').onclick = () => zoom(1);
  element('minus').onclick = () => zoom(-1);
  element('fit').onclick = fit;
  map.onkeydown = e => {
    if (e.target !== map)
      return;
    const steps = { ArrowLeft: [-64, 0], ArrowRight: [64, 0], ArrowUp: [0, -64], ArrowDown: [0, 64] };
    if (steps[e.key])
      shift(...steps[e.key]);
    else if (['+', '='].includes(e.key))
      zoom(1);
    else if (e.key === '-')
      zoom(-1);
    else
      return;
    e.preventDefault();
  };
  map.onpointerdown = e => {
    if (e.button !== 0 || e.target.closest('a,button') || drag)
      return;
    map.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
  };
  map.onpointermove = e => {
    if (!drag || e.pointerId !== drag.id)
      return;
    if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4)
      drag.moved = true;
    if (drag.moved) {
      shift(drag.x - e.clientX, drag.y - e.clientY);
      drag.x = e.clientX;
      drag.y = e.clientY;
    }
  };
  map.onpointerup = e => {
    if (!drag || e.pointerId !== drag.id)
      return;
    if (!drag.moved) {
      const rect = map.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
      let nearest = null, distance = 14;
      for (const marker of markers) {
        const d = Math.hypot(marker.x - x, marker.y - y);
        if (d <= distance) {
          nearest = marker;
          distance = d;
        }
      }
      if (nearest)
        select(nearest.row, false);
    }
    drag = null;
  };
  map.onpointercancel = map.onlostpointercapture = () => { drag = null; };
  function select(row, center) {
    snapshot.selected = row.customerId;
    element('selected').textContent = row.name + ' · ' + (row.address || '주소 미등록') + (row.status === 'closed' ? ' · 폐업' : '');
    element('selected').hidden = false;
    if (center && row.deliveryPoint) {
      const p = project(row.deliveryPoint);
      camera.x = p.x;
      camera.y = p.y;
      camera.zoom = Math.max(15, camera.zoom);
    }
    draw();
  }
  function hideSnapshot() {
    snapshot.selected = null;
    markers = [];
    tiles.replaceChildren();
    canvas.width = 1;
    map.hidden = directory.hidden = element('selected').hidden = element('count').hidden = element('tiles-status').hidden = true;
    element('selected').textContent = element('count').textContent = '';
    list.replaceChildren();
  }
  function clearSnapshot() { hideSnapshot(); snapshot.rows.clear(); snapshot.time = null; snapshot.version = null; }
  function showSnapshot(rows, time) {
    const first = map.hidden;
    snapshot.rows = rows;
    snapshot.time = time;
    const frag = document.createDocumentFragment();
    let located = 0;
    for (const row of rows.values()) {
      const li = document.createElement('li');
      const item = document.createElement(row.deliveryPoint ? 'button' : 'span');
      item.textContent = row.name + (row.status === 'closed' ? ' · 폐업' : '');
      const address = document.createElement('small');
      address.textContent = (row.deliveryPoint ? '' : '좌표 미등록 · ') + (row.address || '주소 미등록');
      item.append(address);
      li.append(item);
      frag.append(li);
      if (row.deliveryPoint) {
        located++;
        item.type = 'button';
        item.onclick = () => select(row, true);
      }
    }
    list.replaceChildren(frag);
    directory.hidden = rows.size === 0;
    if (!located && rows.size)
      directory.open = true;
    element('count').hidden = false;
    element('count').textContent = '거래처 ' + rows.size + '곳 · 지도 표시 ' + located + '곳 · 좌표 미등록 ' + (rows.size - located) + '곳';
    map.hidden = located === 0;
    if (map.hidden) {
      tiles.replaceChildren();
      markers = [];
      canvas.width = 1;
      element('tiles-status').hidden = true;
    }
    const selected = rows.get(snapshot.selected);
    if (selected && selected.deliveryPoint)
      select(selected, false);
    else {
      snapshot.selected = null;
      element('selected').textContent = '';
      element('selected').hidden = true;
    }
    if (first)
      fit();
    else
      draw();
  }
  function send(message) { parent.postMessage({ jsonrpc: '2.0', ...message }, '*'); }
  function rpc(method, params, deadline) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { requests.delete(id); reject({ code: 'TIMEOUT' }); }, deadline);
      requests.set(id, { finish(error, result) {
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve(result);
      } });
      send({ id, method, params });
    });
  }
  function errorCode(value) {
    if (value?._meta?.['mcp/www_authenticate'])
      return 'AUTH_REQUIRED';
    const detail = value?._meta?.error ?? value?.structuredContent?.error ?? value?.error ?? value;
    const nested = detail?.data;
    const codes = [nested?.httpStatus, nested?.statusCode, nested?.status, nested?.code, detail?.statusCode, detail?.status, detail?.code];
    const message = [detail?.message, nested?.message, String(value)].join(' ');
    if (codes.some(c => [429, '429', 'RATE_LIMITED', 'RESOURCE_EXHAUSTED', 'resource-exhausted'].includes(c)) || /\b429\b|too many requests/i.test(message))
      return 'RATE_LIMITED';
    if (codes.some(c => [401, 403, '401', '403', 'AUTH_REQUIRED', 'FORBIDDEN', 'UNAUTHENTICATED', 'PERMISSION_DENIED', 'unauthenticated', 'permission-denied', -32001].includes(c)) || /\b(401|403|unauthori[sz]ed|forbidden|unauthenticated)\b/i.test(message))
      return 'AUTH_REQUIRED';
    if (codes.includes(-32601) || /unknown tool|tool[^.]*not found|method not found/i.test(message))
      return 'UNSUPPORTED';
    return codes.find(c => c !== undefined) ?? '';
  }
  function retryTime(value) {
    const detail = value?._meta?.error ?? value?.structuredContent?.error ?? value?.error ?? value;
    const headers = detail?.data?.headers ?? detail?.headers;
    const header = typeof headers?.get === 'function' ? headers.get('Retry-After') : headers?.['retry-after'] ?? headers?.['Retry-After'];
    const hint = detail?.retryAfterSeconds ?? detail?.data?.retryAfterSeconds ?? header ?? String(detail?.message ?? '').match(/retry-after\s*[:=]\s*(\d+)/i)?.[1];
    const seconds = Number(hint);
    if (Number.isFinite(seconds) && seconds > 0)
      return Date.now() + seconds * 1000;
    const date = typeof hint === 'string' ? Date.parse(hint) : NaN;
    return Number.isFinite(date) && date > Date.now() ? date : Date.now() + defaultQuotaCooldown;
  }
  function unwrap(response) {
    let data = response?.structuredContent ?? response;
    if (!response?.structuredContent && Array.isArray(response?.content)) {
      const entry = response.content.find(v => v.type === 'text');
      if (entry) {
        try {
          data = JSON.parse(entry.text);
        }
        catch {
          if (response?.isError) data = { message: entry.text };
        }
      }
    }
    if (response?.isError || data?.status === 'error')
      throw (errorCode(response) ? response : data);
    if (data?.status !== 'ok' || typeof data.version !== 'string' || !data.version || typeof data.unchanged !== 'boolean' || !Array.isArray(data.customers) || !(data.nextCursor === null || typeof data.nextCursor === 'string' && data.nextCursor)
      || !Number.isFinite(Date.parse(data.retrievedAt)))
      throw { code: 'INVALID_DATA' };
    return data;
  }
  function label(text, warning) { status.textContent = text; status.toggleAttribute('data-warning', !!warning); }
  function timeLabel(time) { return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(time)); }
  function invalidate() { generation++; loading = false; element('refresh').disabled = false; }
  async function refresh() {
    if (!visible() || !bridge || loading || paused || Date.now() < retryAt)
      return;
    const epoch = ++generation;
    const transport = bridge;
    const includeClosed = element('closed').checked, collected = new Map(), cursors = new Set();
    loading = true;
    element('refresh').disabled = true;
    label('전체 거래처를 확인하고 있습니다.');
    try {
      let afterId = null, time, version;
      do {
        const args = { limit: 100, includeClosed };
        if (afterId) {
          args.afterId = afterId;
          args.expectedVersion = version;
        }
        else if (snapshot.version)
          args.knownVersion = snapshot.version;
        const raw = transport === 'mcp' ? await rpc('tools/call', { name: 'list_customer_map_locations', arguments: args }, 30000) :
          await legacyCall(args);
        if (epoch !== generation)
          return;
        const page = unwrap(raw);
        if (afterId && page.version !== version)
          throw { code: 'INVALID_DATA' };
        if (page.unchanged) {
          if (afterId || page.customers.length || page.nextCursor !== null || page.version !== snapshot.version)
            throw { code: 'INVALID_DATA' };
          if (element('count').hidden)
            showSnapshot(snapshot.rows, page.retrievedAt);
          else
            snapshot.time = page.retrievedAt;
          label('최근 확인 ' + timeLabel(snapshot.time));
          return;
        }
        version = page.version;
        for (const row of page.customers) {
          const p = row?.deliveryPoint;
          if (typeof row?.customerId !== 'string' || !row.customerId || typeof row.name !== 'string' || !['active', 'closed'].includes(row.status)
            || !(row.address === null || typeof row.address === 'string') || !(p === null || Number.isFinite(p?.latitude) && Math.abs(p.latitude) <= 90 && Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180))
            throw { code: 'INVALID_DATA' };
          if (includeClosed || row.status !== 'closed')
            collected.set(row.customerId, row);
        }
        time = page.retrievedAt;
        afterId = page.nextCursor;
        if (afterId && cursors.has(afterId))
          throw { code: 'INVALID_DATA' };
        if (afterId)
          cursors.add(afterId);
      } while (afterId);
      showSnapshot(collected, time);
      snapshot.version = version;
      label((collected.size ? '' : '표시할 거래처가 없습니다. ') + '최근 확인 ' + timeLabel(time));
    }
    catch (error) {
      if (epoch !== generation)
        return;
      const code = errorCode(error);
      if (code === 'AUTH_REQUIRED') {
        paused = true;
        clearSnapshot();
        label('조회 권한을 확인할 수 없습니다. 급식길을 다시 연결한 뒤 새로고침하세요.', true);
      }
      else if (code === 'RATE_LIMITED') {
        paused = true;
        retryAt = retryTime(error);
        clearSnapshot();
        label('조회 한도에 도달했습니다. ' + timeLabel(retryAt) + ' 이후 새로고침하세요.', true);
      }
      else if ([-32601, 'METHOD_NOT_FOUND', 'UNSUPPORTED'].includes(code)) {
        paused = true;
        clearSnapshot();
        label('이 연결에서 지도 조회를 지원하지 않습니다. 급식길 플러그인을 확인하세요.', true);
      }
      else if (!element('count').hidden) {
        label('갱신하지 못했습니다. ' + timeLabel(snapshot.time) + '에 확인한 이전 지도를 표시합니다.', true);
      }
      else {
        label('전체 거래처를 불러오지 못했습니다. 다시 시도해 주세요.', true);
      }
    }
    finally {
      if (epoch === generation) {
        loading = false;
        element('refresh').disabled = false;
        resize();
      }
    }
  }
  async function legacyCall(args) {
    let timeout;
    try {
      return await Promise.race([window.openai.callTool('list_customer_map_locations', args),
        new Promise((resolve, reject) => { timeout = setTimeout(() => reject({ code: 'TIMEOUT' }), 30000); })]);
    }
    finally {
      clearTimeout(timeout);
    }
  }
  function resize() {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height === hostHeight)
      return;
    hostHeight = height;
    if (bridge === 'mcp')
      send({ method: 'ui/notifications/size-changed', params: { height } });
    window.openai?.notifyIntrinsicHeight?.(height);
  }
  function revoke() { paused = true; invalidate(); clearSnapshot(); label('조회가 중단되었습니다. 연결을 확인한 뒤 새로고침하세요.', true); }
  function lifecycle() {
    if (inViewport === null || Boolean(visible()) === wasVisible)
      return;
    wasVisible = Boolean(visible());
    if (!wasVisible) {
      opening = false;
      invalidate();
      hideSnapshot();
      if (!paused) label('현재 거래처를 보려면 새로고침하세요.');
    }
  }
  function readOnOpen() {
    if (!opening || inViewport === null || !bridge) return;
    opening = false;
    if (visible()) void refresh();
    else if (!paused) label('현재 거래처를 보려면 새로고침하세요.');
  }
  function context(value) {
    if (value?.availableDisplayModes)
      displayModes = value.availableDisplayModes;
    element('expand').hidden = !displayModes.includes('fullscreen') && typeof window.openai?.requestDisplayMode !== 'function';
    if (value?.displayMode) {
      document.body.toggleAttribute('data-fullscreen', value.displayMode === 'fullscreen');
      element('expand').textContent = value.displayMode === 'fullscreen' ? '작게 보기' : '크게 보기';
    }
    if (value?.displayMode === 'hidden') {
      exposed = false;
      lifecycle();
    }
    else if (!exposed && value?.displayMode) {
      exposed = true;
      lifecycle();
    }
  }
  element('expand').onclick = async () => {
    const button = element('expand'), mode = document.body.hasAttribute('data-fullscreen') ? 'inline' : 'fullscreen';
    button.disabled = true;
    try {
      const reply = bridge === 'mcp' && displayModes.includes('fullscreen') ? await rpc('ui/request-display-mode', { mode }, 5000) : await window.openai.requestDisplayMode({ mode });
      if (reply?.mode)
        context({ displayMode: reply.mode });
    }
    catch {
      label('이 화면에서 보기 크기를 변경할 수 없습니다.', true);
    }
    finally {
      button.disabled = false;
    }
  };
  addEventListener('message', event => {
    if (disabled || event.source !== parent || event.data?.jsonrpc !== '2.0')
      return;
    const msg = event.data;
    if (requests.has(msg.id) && ('result' in msg || 'error' in msg)) {
      const req = requests.get(msg.id);
      requests.delete(msg.id);
      req.finish(msg.error, msg.result);
      return;
    }
    if (msg.method === 'ui/notifications/tool-result' && msg.params?.isError) {
      revoke();
      return;
    }
    if (msg.method === 'ui/notifications/tool-cancelled') {
      revoke();
      return;
    }
    if (msg.method === 'ui/notifications/host-context-changed') {
      context(msg.params);
      return;
    }
    if (msg.method === 'ui/resource-teardown') {
      disabled = true;
      revoke();
      send({ id: msg.id, result: {} });
    }
  });
  function compatibility() {
    if (!disabled && !bridge && typeof window.openai?.callTool === 'function') {
      bridge = 'legacy';
      context(window.openai);
      readOnOpen();
    }
  }
  let connecting = false;
  async function connect() {
    if (disabled || connecting || bridge) return;
    if (parent === window) {
      compatibility();
      if (!bridge) label('급식길을 연결한 ChatGPT에서 지도를 열어 주세요.', true);
      return;
    }
    connecting = true;
    label('지도 연결 중입니다.');
    const fallback = setTimeout(compatibility, 250);
    try {
      const host = await rpc('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'geupsikgil-customer-map', version: '1.0.0' },
        appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }
      }, 30000);
      if (disabled) return;
      const firstConnection = bridge === null;
      bridge = 'mcp';
      send({ method: 'ui/notifications/initialized', params: {} });
      context({ ...host.hostCapabilities, ...host.hostContext });
      hostHeight = 0;
      resize();
      if (firstConnection) readOnOpen();
    } catch {
      compatibility();
      if (!disabled && !bridge) label('급식길 지도에 연결하지 못했습니다. 새로고침으로 다시 연결하세요.', true);
    } finally {
      clearTimeout(fallback);
      connecting = false;
    }
  }
  addEventListener('openai:set_globals', () => { compatibility(); context(window.openai); });
  document.addEventListener('visibilitychange', lifecycle);
  new IntersectionObserver(([entry]) => {
    const initial = inViewport === null;
    inViewport = entry.isIntersecting;
    if (initial && !inViewport) {
      opening = false;
      label('현재 거래처를 보려면 새로고침하세요.');
    }
    lifecycle();
    if (initial) readOnOpen();
  }).observe(document.documentElement);
  addEventListener('pagehide', () => {
    opening = false; wasVisible = false; invalidate(); clearSnapshot();
    if (!paused) label('현재 거래처를 보려면 새로고침하세요.');
  });
  addEventListener('pageshow', event => { if (event.persisted)
    lifecycle(); });
  element('refresh').onclick = () => {
    if (Date.now() < retryAt) return;
    paused = false;
    if (!bridge) { opening = true; void connect(); return; }
    void refresh();
  };
  element('closed').onchange = () => {
    opening = false; invalidate(); clearSnapshot();
    if (Date.now() >= retryAt) label('선택한 조건으로 거래처를 보려면 새로고침하세요.');
  };
  new ResizeObserver(() => { draw(); resize(); }).observe(document.querySelector('main'));
  void connect();
})();
</script></body></html>`;
