import { afterEach, describe, expect, it } from "vitest";
import { chromium, webkit, expect as browserExpect, type Browser } from "@playwright/test";
import { CUSTOMER_MAP_VIEW_HTML } from "../../src/mcp/customer-map-view.js";

type Args = { afterId?: string; knownVersion?: string; expectedVersion?: string; limit: number; includeClosed: boolean };
type Respond = (args: Args) => unknown;
const browsers: Browser[] = [];
afterEach(async () => { await Promise.all(browsers.splice(0).map(browser => browser.close())); });

function row(id: string, name: string, longitude: number | null, closed = false) {
  return { customerId: id, name, address: "합성 주소 " + id, status: closed ? "closed" : "active",
    deliveryPoint: longitude === null ? null : { latitude: 37.5, longitude } };
}
const located = row("map-a", "합성 거래처 A", 127.02841);
const missing = row("map-b", "<img src=x> 합성 B", null);
function reply(customers: ReturnType<typeof row>[], nextCursor: string | null = null, version = "v1", unchanged = false) {
  return { structuredContent: { status: "ok", retrievedAt: "2026-11-22T01:13:00Z", timezone: "Asia/Seoul", customers, nextCursor, version, unchanged } };
}
function failure(code: string, retryAfterSeconds: number | null = null) {
  return { isError: true, _meta: { error: { code, retryAfterSeconds } }, content: [] };
}
async function mount(engine: typeof chromium, initial: Respond, legacy = false, failTiles = false, holdInit = false) {
  const browser = await engine.launch({ headless: true }); browsers.push(browser);
  const page = await browser.newPage({ viewport: { width: 320, height: 600 } });
  const requests: Args[] = [], tileRequests: string[] = [], otherRequests: string[] = [], errors: string[] = [];
  let respond = initial;
  await page.exposeFunction("listMapPage", (name: string, args: Args) => {
    if (name !== "list_customer_map_locations") throw Error("Unexpected tool");
    requests.push(args);
    return respond(args);
  });
  await page.clock.install({ time: new Date("2026-11-22T01:13:00Z") });
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", async route => {
    const request = route.request(), url = request.url();
    if (url === "https://fixture.test/") {
      await route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width"><style>body{margin:0}iframe{width:100%;height:580px;border:0}</style><iframe id="view"></iframe>' });
    } else if (url.startsWith("https://tile.openstreetmap.org/")) {
      tileRequests.push(url);
      if (failTiles) await route.abort("failed");
      else await route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64") });
    } else { otherRequests.push(url); await route.abort(); }
  });
  await page.goto("https://fixture.test/");
  await page.evaluate(({ html, legacy, holdInit }) => {
    const view = document.querySelector<HTMLIFrameElement>("#view")!;
    const call = (window as unknown as { listMapPage: (n: string, a: Args) => Promise<unknown> }).listMapPage;
    const pending: number[] = [];
    let waiting = holdInit;
    const initialized = (id: number) => view.contentWindow!.postMessage({ jsonrpc: "2.0", id, result: { hostContext: { availableDisplayModes: ["inline", "fullscreen"] } } }, "*");
    Object.assign(window, { pendingMapInit: pending, releaseMapInit: () => { waiting = false; pending.splice(0).forEach(initialized); } });
    window.addEventListener("message", async e => {
      if (e.source !== view.contentWindow || e.data?.jsonrpc !== "2.0" || (legacy && !holdInit)) return;
      const { method, id, params } = e.data;
      if (method === "ui/initialize") { if (waiting) pending.push(id); else initialized(id); }
      if (method === "ui/request-display-mode") view.contentWindow!.postMessage({ jsonrpc: "2.0", id, result: { mode: params.mode } }, "*");
      if (method === "ui/notifications/initialized") view.contentWindow!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { status: "ok", view: "customer_map" } } }, "*");
      if (method === "tools/call") {
        const result = await call(params.name, params.arguments);
        const envelope = result && typeof result === "object" && "rpcError" in result ? { error: result.rpcError } : { result };
        view.contentWindow!.postMessage({ jsonrpc: "2.0", id, ...envelope }, "*");
      }
    });
    view.srcdoc = legacy ? html.replace("<script>", "<script>window.openai={callTool:(n,a)=>parent.listMapPage(n,a)};dispatchEvent(new CustomEvent('openai:set_globals'));</script><script>") : html;
  }, { html: CUSTOMER_MAP_VIEW_HTML, legacy, holdInit });
  const frame = page.frameLocator("#view");
  if (legacy) { await frame.locator("#status").waitFor(); await page.clock.fastForward(2000); }
  const signal = (method: string, params: unknown = {}) => page.evaluate(({ method, params }) => {
    document.querySelector<HTMLIFrameElement>("iframe")!.contentWindow!.postMessage({ jsonrpc: "2.0", method, params }, "*");
  }, { method, params });
  async function waitForHandshake() {
    await page.waitForFunction(() => (window as unknown as { pendingMapInit: number[] }).pendingMapInit.length > 0);
  }
  const releaseHandshake = () => page.evaluate(() => (window as unknown as { releaseMapInit(): void }).releaseMapInit());
  return { page, frame, requests, tileRequests, otherRequests, errors, signal, waitForHandshake, releaseHandshake, change: (fn: Respond) => { respond = fn; } };
}
for (const engine of [chromium, webkit]) describe.skipIf(process.env.MCP_BROWSER_TEST !== "true")(`Customer map / ${engine.name()}`, () => {
  it("connects after a slow standard handshake without duplicating a compatibility read", async () => {
    for (const legacy of [false, true]) {
      const ui = await mount(engine, () => reply([located]), legacy, false, true);
      await ui.waitForHandshake();
      await ui.page.clock.fastForward(4_000);
      if (legacy) await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
      else expect(ui.requests).toHaveLength(0);
      await ui.releaseHandshake();
      await browserExpect(ui.frame.getByRole("button", { name: "크게 보기" })).toBeVisible();
      await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
      expect(ui.requests).toHaveLength(1);
    }
  });
  it("lets users reconnect after a timed-out handshake", async () => {
    const ui = await mount(engine, () => reply([located]), false, false, true);
    await ui.waitForHandshake(); await ui.page.clock.fastForward(35_000);
    await browserExpect(ui.frame.locator("#status")).toContainText("새로고침");
    await ui.releaseHandshake();
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
    expect(ui.requests).toHaveLength(1);
  });
  it("loads through an empty middle page, shows only a complete map and requests only visible map tiles", async () => {
    const ui = await mount(engine, args => args.afterId === "next-b" ? reply([missing]) :
      args.afterId === "next-a" ? reply([], "next-b") : reply([located], "next-a"));
    await browserExpect(ui.frame.locator("#count")).toHaveText("거래처 2곳 · 지도 표시 1곳 · 좌표 미등록 1곳");
    expect(ui.requests.map(x => x.afterId)).toEqual([undefined, "next-a", "next-b"]);
    expect(ui.requests.map(x => x.expectedVersion)).toEqual([undefined, "v1", "v1"]);
    await ui.frame.locator("summary").click();
    await browserExpect(ui.frame.locator("li")).toHaveCount(2);
    await browserExpect(ui.frame.getByText(missing.name)).toBeVisible();
    expect(await ui.frame.locator("li img").count()).toBe(0);
    await ui.frame.getByRole("button", { name: /합성 거래처 A/ }).click();
    await browserExpect(ui.frame.locator("#selected")).toContainText(located.address);
    await ui.frame.getByRole("button", { name: "지도 확대" }).click();
    await ui.frame.getByRole("button", { name: "크게 보기" }).click();
    await ui.frame.getByRole("button", { name: "작게 보기" }).click();
    await ui.frame.locator("#map").focus(); await ui.page.keyboard.press("ArrowLeft"); await ui.page.keyboard.press("-");
    await browserExpect(ui.frame.getByRole("link", { name: /OpenStreetMap/ })).toBeVisible();
    expect(ui.tileRequests.length).toBeGreaterThan(0);
    expect(ui.tileRequests.every(url => /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(url))).toBe(true);
    expect(await ui.frame.locator("#tiles img").first().getAttribute("referrerpolicy")).toBe("origin");
    expect(await ui.frame.locator("body").evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
    expect(ui.otherRequests).toEqual([]); expect(ui.errors).toEqual([]);
  });
  it("makes no periodic reads, keeps the previous map on a failed manual scan, and clears revoked data", async () => {
    const ui = await mount(engine, () => reply([located]));
    await browserExpect(ui.frame.locator("#count")).toContainText("거래처 1곳");
    ui.change(args => args.afterId ? failure("TEMPORARY_UNAVAILABLE") : reply([missing], "partial"));
    await ui.page.clock.fastForward(24 * 60 * 60_000);
    expect(ui.requests).toHaveLength(1);
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("#status")).toContainText("이전 지도");
    expect(await ui.frame.locator("ul").textContent()).toContain(located.name);
    expect(await ui.frame.locator("ul").textContent()).not.toContain(missing.name);
    ui.change(() => failure("FORBIDDEN")); await ui.frame.getByRole("button", { name: "새로고침" }).click();
    await ui.page.clock.fastForward(10_000);
    await browserExpect(ui.frame.locator("#status")).toContainText("권한");
    await browserExpect(ui.frame.locator("ul")).toBeEmpty();
    await browserExpect(ui.frame.locator("#map")).toBeHidden();
    await ui.page.clock.fastForward(16 * 60_000); expect(ui.requests).toHaveLength(4);
  });
  it("stops at quota, honors retry time across hide and return and reads again on manual retry", async () => {
    const ui = await mount(engine, () => reply([located]));
    await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
    ui.change(() => failure("RATE_LIMITED", 120)); await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("#status")).toContainText("조회 한도");
    await browserExpect(ui.frame.locator("ul")).toBeEmpty();
    await browserExpect(ui.frame.locator("#map")).toBeHidden();
    await ui.signal("ui/notifications/host-context-changed", { displayMode: "hidden" });
    await ui.signal("ui/notifications/host-context-changed", { displayMode: "inline" });
    await ui.frame.locator("#refresh").click(); expect(ui.requests).toHaveLength(2);
    await ui.page.clock.fastForward(16 * 60_000); expect(ui.requests).toHaveLength(2);
    ui.change(() => reply([])); await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("#status")).toContainText("표시할 거래처가 없습니다");
    expect(ui.requests).toHaveLength(3);
    expect(ui.requests.at(-1)?.knownVersion).toBeUndefined();
  });
  it("drops an in-flight scan on hide and applies a staged closed filter only on manual refresh", async () => {
    let resume!: (value: unknown) => void;
    const ui = await mount(engine, () => reply([located]));
    await browserExpect(ui.frame.locator("#count")).toContainText("1곳");
    ui.change(() => new Promise(resolve => { resume = resolve; }));
    await ui.frame.locator("#refresh").click();
    await ui.page.clock.fastForward(10_000);
    await expect.poll(() => typeof resume).toBe("function");
    await ui.signal("ui/notifications/host-context-changed", { displayMode: "hidden" });
    await browserExpect(ui.frame.locator("ul")).toBeEmpty();
    resume(reply([located], "obsolete")); await ui.page.clock.fastForward(18 * 60_000);
    expect(ui.requests).toHaveLength(2);
    ui.change(args => reply(args.includeClosed ? [row("closed", "합성 폐업", null, true)] : []));
    await ui.signal("ui/notifications/host-context-changed", { displayMode: "inline" });
    await browserExpect(ui.frame.locator("#status")).toContainText("새로고침");
    expect(ui.requests).toHaveLength(2);
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("#status")).toContainText("표시할 거래처가 없습니다");
    await ui.frame.getByLabel("폐업 포함").check();
    await ui.page.clock.fastForward(30 * 60_000);
    expect(ui.requests).toHaveLength(3);
    await browserExpect(ui.frame.locator("#status")).toContainText("선택한 조건");
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("ul")).toContainText("합성 폐업 · 폐업");
    expect(ui.requests.at(-1)?.includeClosed).toBe(true);
    expect(ui.requests.at(-1)?.knownVersion).toBeUndefined();
    await ui.signal("ui/notifications/tool-result", reply([located]));
    expect(await ui.frame.locator("ul").textContent()).not.toContain(located.name);
  });
  it("reuses only the last complete version after reauthorization, rejects a changed version midstream", async () => {
    const ui = await mount(engine, () => reply([located]));
    await browserExpect(ui.frame.locator("#count")).toContainText("1곳");
    ui.change(() => reply([], null, "v1", true));
    await ui.signal("ui/notifications/host-context-changed", { displayMode: "hidden" });
    await browserExpect(ui.frame.locator("ul")).toBeEmpty();
    await ui.signal("ui/notifications/host-context-changed", { displayMode: "inline" });
    await ui.page.clock.fastForward(2 * 60 * 60_000);
    expect(ui.requests).toHaveLength(1);
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
    expect(ui.requests.at(-1)?.knownVersion).toBe("v1");
    ui.change(args => args.afterId ? reply([], null, "v3") : reply([missing], "changed", "v2"));
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("#status")).toContainText("이전 지도");
    expect(await ui.frame.locator("ul").textContent()).not.toContain(missing.name);
    expect(ui.requests.at(-1)?.expectedVersion).toBe("v2");
    expect(ui.requests.at(-1)?.knownVersion).toBeUndefined();
  });
  it("renders the legacy host and keeps its directory when the basemap is unavailable", async () => {
    const ui = await mount(engine, () => reply([located]), true, true);
    await browserExpect(ui.frame.locator("#count")).toContainText("거래처 1곳");
    await browserExpect(ui.frame.locator("#tiles-status")).toBeVisible();
    await ui.frame.locator("summary").click();
    await browserExpect(ui.frame.getByRole("button", { name: /합성 거래처 A/ })).toBeVisible();
    expect(ui.requests).toHaveLength(1);
  });
  it("does not read on scrolling the widget back into view or focusing it", async () => {
    const ui = await mount(engine, () => reply([located]));
    await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
    await ui.page.evaluate(() => {
      document.body.style.overflowAnchor = "none";
      const spacer = document.createElement("div");
      spacer.style.height = "1500px";
      document.body.prepend(spacer);
      window.scrollTo(0, 0);
    });
    await browserExpect(ui.frame.locator("ul")).toBeEmpty();
    await ui.page.locator("iframe").scrollIntoViewIfNeeded(); await ui.frame.locator("#refresh").focus();
    await ui.page.clock.fastForward(60 * 60_000);
    await browserExpect(ui.frame.locator("#status")).toContainText("새로고침");
    expect(ui.requests).toHaveLength(1);
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
    expect(ui.requests).toHaveLength(2);
  });
  it("pauses a transport-level quota error on either bridge and preserves its Retry-After", async () => {
    for (const legacy of [false, true]) {
      const ui = await mount(engine, () => {
        if (legacy) throw Error("HTTP 429 Too Many Requests; Retry-After: 3600");
        return { rpcError: { code: -32603, message: "Upstream failed", data: { httpStatus: 429, headers: { "Retry-After": "3600" } } } };
      }, legacy);
      await browserExpect(ui.frame.locator("#status")).toContainText("조회 한도");
      await ui.page.clock.fastForward(40 * 60_000); await ui.frame.locator("#refresh").click();
      expect(ui.requests).toHaveLength(1);
      ui.change(() => reply([]));
      await ui.page.clock.fastForward(21 * 60_000); await ui.frame.locator("#refresh").click();
      await browserExpect(ui.frame.locator("#status")).toContainText("표시할 거래처가 없습니다");
    }
  });
  it("clears a nested HTTP authorization failure and stops polling an unsupported connection", async () => {
    const ui = await mount(engine, () => reply([located]));
    await browserExpect(ui.frame.locator("ul")).toContainText(located.name);
    ui.change(() => ({ rpcError: { code: -32603, message: "Upstream failed", data: { status: 403 } } }));
    await ui.frame.locator("#refresh").click();
    await browserExpect(ui.frame.locator("#status")).toContainText("조회 권한");
    await browserExpect(ui.frame.locator("ul")).toBeEmpty();
    ui.change(() => ({ isError: true, content: [{ type: "text", text: "Tool list_customer_map_locations not found" }] }));
    await ui.frame.locator("#refresh").click(); await ui.page.clock.fastForward(10_000);
    await browserExpect(ui.frame.locator("#status")).toContainText("지원하지 않습니다");
    await ui.page.clock.fastForward(16 * 60_000);
    expect(ui.requests).toHaveLength(3);
  });
});
