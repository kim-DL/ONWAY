import { chromium, webkit, expect as expectBrowser, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DELIVERY_WRITE_VIEW_HTML } from "../../src/mcp/delivery-write-view.js";

for (const engine of ["chromium", "webkit"] as const) describe.skipIf(process.env.MCP_BROWSER_TEST !== "true")(`delivery approval UI / ${engine}`, () => {
  let browser: Browser; const pages: Page[] = [];
  beforeAll(async () => { browser = await ({ chromium, webkit }[engine]).launch({ headless: true }); });
  afterEach(async () => { await Promise.all(pages.splice(0).map((p) => p.close())); });
  afterAll(async () => { await browser?.close(); });
  async function mount(processing = false, width = 390, height = 700,
    options: { many?: boolean; count?: number; matched?: boolean; compatibility?: boolean; fullscreen?: boolean; unsupported?: boolean } = {}) {
    const page = await browser.newPage({ viewport: { width, height } }); pages.push(page);
    const errors: string[] = [], network: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { if (/^https?:/.test(r.url())) network.push(r.url()); });
    await page.setContent('<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>');
    await page.evaluate(({ html, processing, options }) => {
      const frame = document.querySelector("iframe")!;
      const send = (message: unknown) => frame.contentWindow!.postMessage(message, "*");
      const row = { rowId: "source-1-row-1", sourceId: "source-1", kind: "customer_list", rawName: "합성", address: "", date: null,
        dateStatus: "absent", dateUncertain: false, uncertain: false, status: "review", customerId: null as string | null, candidateIds: ["c1"],
        reason: "기존 거래처를 선택해주세요.", matchSource: null, aliasRevision: null, needsDateConfirmation: false };
      const initial = { structuredContent: { status: "ok", state: processing ? "processing" : "awaiting_approval", planId: "156bd427-5e3d-48b1-a725-a65af7aa97fb", revision: 2,
        owner: { employeeId: "staff", displayName: "합성직원" }, date: "2026-11-08", employeeCandidates: [], rows: [row],
        sources: [{ sourceId: "source-1", state: "complete", message: "" }], matchedCount: 0, registeredCount: 0, reviewCount: 1,
        dateConfirmationRequired: false, dateConfirmed: false, canContinue: false, replayed: false, note: "" },
        _meta: { deliveryApproval: { planId: "156bd427-5e3d-48b1-a725-a65af7aa97fb", revision: 2, approvalToken: "a".repeat(43), files: [],
          customers: [{ customerId: "c1", name: "<img src=x onerror=alert(1)> 아주 긴 합성 거래처 이름 지점", address: "합성 주소" }] } } };
      if (options.many) {
        initial.structuredContent.rows = Array.from({ length: options.count ?? 15 }, (_, i) => ({ ...row, rowId: `source-1-row-${i + 1}`, rawName: `합성 거래처 ${i + 1}`,
          status: options.matched ? "matched" : "review", customerId: options.matched ? "c1" : null }));
        initial.structuredContent.reviewCount = options.matched ? 0 : initial.structuredContent.rows.length;
        initial.structuredContent.matchedCount = options.matched ? initial.structuredContent.rows.length : 0;
      }
      const state = { calls: [] as Array<{ params: { name: string; arguments: Record<string, unknown> }; id: number }>, initial,
        response: null as unknown, hold: true, modeRequests: [] as string[], sizes: [] as number[], rejectMode: false,
        context: { displayMode: options.fullscreen ? "fullscreen" : "inline", availableDisplayModes: options.unsupported ? ["inline"] : ["inline", "fullscreen"],
          containerDimensions: { height: innerHeight, width: innerWidth }, safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } } };
      (window as unknown as { deliveryTest: typeof state }).deliveryTest = state;
      window.addEventListener("message", (event) => {
        if (event.source !== frame.contentWindow) return; const m = event.data;
        if (m.method === "ui/initialize" && !options.compatibility) send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostCapabilities: { serverTools: {} }, hostContext: state.context } });
        if (m.method === "ui/notifications/initialized") send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: initial });
        if (m.method === "ui/notifications/size-changed") state.sizes.push(m.params.height);
        if (m.method === "ui/request-display-mode") {
          state.modeRequests.push(m.params.mode);
          if (state.rejectMode) { send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "unavailable" } }); return; }
          state.context.displayMode = m.params.mode;
          send({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: state.context });
          send({ jsonrpc: "2.0", id: m.id, result: { mode: m.params.mode } });
        }
        if (m.method === "tools/call") { state.calls.push(m); if (!state.hold) send({ jsonrpc: "2.0", id: m.id, result: state.response }); }
      });
      const compatibility = options.compatibility ? `<script>window.openai={toolOutput:${JSON.stringify(initial.structuredContent)},toolResponseMetadata:${JSON.stringify(initial._meta)},displayMode:'inline',maxHeight:${innerHeight},notifyIntrinsicHeight:height=>parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{height}},'*'),requestDisplayMode:async({mode})=>{window.openai.displayMode=mode;window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{displayMode:mode}}}));return {mode};},callTool:async()=>new Promise(()=>{})};</script>` : "";
      frame.srcdoc = html.replace("</head>", `${compatibility}</head>`);
    }, { html: DELIVERY_WRITE_VIEW_HTML, processing, options });
    const frame = page.frameLocator("iframe"); await frame.locator("#owner").filter({ hasText: "합성직원" }).waitFor();
    return { page, frame, errors, network };
  }
  it("selects only an ambiguous row and submits one trusted approval without image/secret rendering", async () => {
    const { page, frame, errors, network } = await mount();
    expect(await frame.locator("img").count()).toBe(0); expect(await frame.locator("body").innerText()).not.toContain("aaaaaaa");
    await expectBrowser(frame.locator("#approve")).toBeDisabled();
    await frame.locator(".suggestions button").click(); await frame.getByLabel("이 줄임말 기억").check(); await frame.locator("#confirm").check();
    await expectBrowser(frame.locator("#approve")).toBeEnabled();
    await frame.locator("#approve").evaluate((button) => (button as HTMLButtonElement).click());
    expect(await page.evaluate(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length)).toBe(0);
    await frame.locator("#approve").click(); await expectBrowser(frame.locator("#approve")).toBeDisabled();
    await page.waitForFunction(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length === 1);
    const calls = await page.evaluate(() => (window as unknown as { deliveryTest: { calls: Array<{ params: unknown }> } }).deliveryTest.calls);
    expect(calls).toHaveLength(1); expect(calls[0]!.params).toMatchObject({ name: "commit_delivery_registration", arguments: {
      approvalToken: "a".repeat(43), decisions: [{ action: "connect", customerId: "c1", rememberAlias: true, aliasText: "합성" }],
    } }); expect(errors).toEqual([]); expect(network).toEqual([]);
  });
  it("releases a definitive failure for editing but freezes an unknown write and replays the exact approval", async () => {
    const { page, frame } = await mount();
    await page.evaluate(() => { const state = (window as unknown as { deliveryTest: { hold: boolean; response: unknown } }).deliveryTest;
      state.hold = false; state.response = { isError: true, _meta: { error: { code: "INVALID_DATA", message: "줄임말 연결을 확인해주세요." } } }; });
    await frame.locator(".suggestions button").click(); await frame.getByLabel("이 줄임말 기억").check(); await frame.locator("#confirm").check(); await frame.locator("#approve").click();
    await expectBrowser(frame.locator("#status")).toHaveText("줄임말 연결을 확인해주세요.");
    await expectBrowser(frame.getByLabel("이 줄임말 기억")).toBeEnabled(); await frame.getByLabel("이 줄임말 기억").uncheck();
    await page.evaluate(() => { (window as unknown as { deliveryTest: { response: unknown } }).deliveryTest.response = { isError: true, _meta: { error: { code: "WRITE_RESULT_UNKNOWN", message: "결과 불명" } } }; });
    await frame.locator("#approve").click(); await expectBrowser(frame.locator("#status")).toHaveText("결과 불명");
    await expectBrowser(frame.getByLabel("이 줄임말 기억")).toBeDisabled(); await frame.locator("#approve").click();
    await page.waitForFunction(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length === 3);
    const calls = await page.evaluate(() => (window as unknown as { deliveryTest: { calls: Array<{ params: { arguments: { decisions: Array<{ rememberAlias: boolean }> } } }> } }).deliveryTest.calls);
    expect(calls).toHaveLength(3); expect(calls[0]!.params.arguments.decisions[0]!.rememberAlias).toBe(true);
    expect(calls[1]!.params.arguments.decisions[0]!.rememberAlias).toBe(false); expect(calls[2]!.params).toEqual(calls[1]!.params);
  });
  it("does not poll another in-flight analysis and leaves landscape review accessible by page scrolling", async () => {
    const { page, frame, errors } = await mount(true, 667, 320);
    await expectBrowser(frame.locator("#check")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length)).toBe(0);
    expect(await frame.locator("main").evaluate((main) => getComputedStyle(main).maxHeight)).toBe("none");
    await frame.locator("#check").click(); await page.waitForFunction(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length === 1);
    expect(errors).toEqual([]);
  });
  it("shows connected names immediately and gives a long inline list one document scroll", async () => {
    const { frame, errors, network } = await mount(false, 320, 480, { many: true, matched: true, unsupported: true });
    await expectBrowser(frame.getByRole("button", { name: "크게 보기", exact: true })).toBeHidden();
    const names = frame.locator("#matched");
    await expectBrowser(names).toBeVisible();
    expect(await names.innerText()).toContain("아주 긴 합성 거래처 이름 지점");
    expect(await frame.locator("#rows").evaluate(node => node.clientHeight >= node.scrollHeight - 1)).toBe(true);
    await frame.locator("#confirm").check();
    await expectBrowser(frame.locator("#approve")).toBeEnabled();
    expect(await frame.locator("body").evaluate(node => node.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]); expect(network).toEqual([]);
  });
  it("expands the same list without losing choices and keeps approval reachable after a height change", async () => {
    const { page, frame, errors } = await mount(false, 390, 900, { many: true });
    const first = frame.locator("article").first(), last = frame.locator("article").last();
    await first.locator(".suggestions button").click();
    await first.getByLabel("이 줄임말 기억").check();
    await last.locator("input[type=search]").fill("아주 긴");
    await frame.locator("#confirm").check();
    await frame.getByRole("button", { name: "크게 보기", exact: true }).click();
    await expectBrowser(frame.getByRole("button", { name: "작게 보기", exact: true })).toBeVisible();
    await expectBrowser(first.getByLabel("이 줄임말 기억")).toBeChecked();
    await expectBrowser(last.locator("input[type=search]")).toHaveValue("아주 긴");
    await expectBrowser(frame.locator("#confirm")).toBeChecked();
    const fullSizeCount = await page.evaluate(() => (window as unknown as { deliveryTest: { sizes: number[] } }).deliveryTest.sizes.length);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => (window as unknown as { deliveryTest: { sizes: number[] } }).deliveryTest.sizes.length)).toBe(fullSizeCount);
    const listHeight = await frame.locator("#rows").evaluate(node => node.clientHeight);
    expect(listHeight).toBeGreaterThan(500);
    await last.locator("input[type=search]").scrollIntoViewIfNeeded();
    await expectBrowser(last.locator("input[type=search]")).toBeInViewport();
    await expectBrowser(frame.locator("#approve")).toBeInViewport();
    expect(await page.evaluate(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length)).toBe(0);
    await page.setViewportSize({ width: 667, height: 320 });
    await page.evaluate(() => {
      const state = (window as unknown as { deliveryTest: { context: { containerDimensions: { width: number; height: number } } } }).deliveryTest;
      state.context.containerDimensions = { height: 320, width: 667 };
      document.querySelector("iframe")!.contentWindow!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: state.context }, "*");
    });
    await expectBrowser.poll(() => frame.locator("#rows").evaluate(node => node.clientHeight >= node.scrollHeight - 1)).toBe(true);
    await last.locator("input[type=search]").scrollIntoViewIfNeeded();
    await last.locator("input[type=search]").fill("합성");
    await expectBrowser(last.locator("input[type=search]")).toBeInViewport();
    await frame.locator("#confirm").scrollIntoViewIfNeeded();
    await expectBrowser(frame.locator("#confirm")).toBeInViewport();
    expect(await frame.locator("body").evaluate(node => node.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
  it("keeps an unknown approval frozen across display changes and safely declines fullscreen", async () => {
    const { page, frame, errors } = await mount();
    await page.evaluate(() => {
      const state = (window as unknown as { deliveryTest: { hold: boolean; rejectMode: boolean; response: unknown } }).deliveryTest;
      state.rejectMode = true; state.hold = false;
      state.response = { isError: true, _meta: { error: { code: "WRITE_RESULT_UNKNOWN", message: "결과 불명" } } };
    });
    await frame.locator(".suggestions button").click();
    await frame.getByLabel("이 줄임말 기억").check();
    await frame.locator("#confirm").check(); await frame.locator("#approve").click();
    await expectBrowser(frame.locator("#status")).toHaveText("결과 불명");
    await frame.getByRole("button", { name: "크게 보기", exact: true }).click();
    await expectBrowser(frame.getByRole("button", { name: "크게 보기", exact: true })).toBeEnabled();
    await expectBrowser(frame.locator("#status")).toHaveText("결과 불명");
    await expectBrowser(frame.getByLabel("이 줄임말 기억")).toBeDisabled();
    await page.evaluate(() => {
      const state = (window as unknown as { deliveryTest: { context: { displayMode: string } } }).deliveryTest;
      state.context.displayMode = "fullscreen";
      document.querySelector("iframe")!.contentWindow!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: state.context }, "*");
    });
    await expectBrowser(frame.getByRole("button", { name: "작게 보기", exact: true })).toBeVisible();
    await frame.locator("#approve").click();
    await page.waitForFunction(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls.length === 2);
    const calls = await page.evaluate(() => (window as unknown as { deliveryTest: { calls: Array<{ params: unknown }> } }).deliveryTest.calls);
    expect(calls[1]!.params).toEqual(calls[0]!.params); expect(errors).toEqual([]);
  });
  it("preserves compatibility selections and confirmation when only globals change", async () => {
    const { frame, errors } = await mount(false, 320, 700, { compatibility: true });
    await frame.locator(".suggestions button").click();
    await frame.getByLabel("이 줄임말 기억").check();
    await frame.locator("input[type=search]").fill("합성");
    await frame.locator("#confirm").check();
    await frame.getByRole("button", { name: "크게 보기", exact: true }).click();
    await expectBrowser(frame.getByRole("button", { name: "작게 보기", exact: true })).toBeVisible();
    await expectBrowser(frame.locator("#confirm")).toBeChecked();
    await expectBrowser(frame.getByLabel("이 줄임말 기억")).toBeChecked();
    await expectBrowser(frame.locator("input[type=search]")).toHaveValue("합성");
    await frame.locator("body").evaluate(() => {
      window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: { maxHeight: 350, safeArea: { insets: { bottom: 40 } } } } }));
    });
    await expectBrowser(frame.locator("#confirm")).toBeChecked();
    await expectBrowser(frame.locator("#approve")).toBeEnabled();
    expect(errors).toEqual([]);
  });
  it("keeps a completed app-only result when compatibility globals still contain the initial preview", async () => {
    const { page, frame, errors } = await mount(false, 390, 800, { compatibility: true });
    const committed = await page.evaluate(() => {
      const state = (window as unknown as { deliveryTest: { initial: { structuredContent: Record<string, unknown> & { rows: Array<Record<string, unknown>> } } } }).deliveryTest;
      return { structuredContent: { ...state.initial.structuredContent, revision: 3, state: "committed", registeredCount: 1, matchedCount: 0, reviewCount: 0,
        rows: state.initial.structuredContent.rows.map(row => ({ ...row, status: "registered", customerId: "c1" })) } };
    });
    await frame.locator("body").evaluate((_body, result) => {
      (window as unknown as { openai: { callTool: () => Promise<unknown> } }).openai.callTool = async () => result;
    }, committed);
    await frame.locator(".suggestions button").click(); await frame.locator("#confirm").check(); await frame.locator("#approve").click();
    expect(await page.evaluate(() => (window as unknown as { deliveryTest: { calls: unknown[] } }).deliveryTest.calls)).toEqual([]);
    await expectBrowser(frame.locator("#status")).toHaveText("등록을 완료했어요.");
    await expectBrowser(frame.locator("#approve")).toBeHidden();
    await frame.getByRole("button", { name: "크게 보기", exact: true }).click();
    await expectBrowser(frame.getByRole("button", { name: "작게 보기", exact: true })).toBeVisible();
    await expectBrowser(frame.locator("#status")).toHaveText("등록을 완료했어요.");
    await expectBrowser(frame.locator("#approve")).toBeHidden();
    await expectBrowser(frame.locator(".review")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
  it("stabilizes an auto-sized inline host with 100 rows and keeps safe-area approval reachable", async () => {
    const { page, frame, errors } = await mount(false, 390, 900, { many: true, matched: true, count: 100 });
    await page.evaluate(() => {
      const state = (window as unknown as { deliveryTest: { sizes: number[]; context: { displayMode: string; containerDimensions: { height: number; width: number }; safeAreaInsets: { bottom: number } } } }).deliveryTest;
      const iframe = document.querySelector("iframe")!;
      iframe.style.height = `${state.sizes.at(-1)}px`;
      window.addEventListener("message", event => {
        if (event.source !== iframe.contentWindow || event.data.method !== "ui/notifications/size-changed") return;
        iframe.style.height = `${event.data.params.height}px`;
      });
    });
    await frame.locator("body").evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const sizeCount = await page.evaluate(() => (window as unknown as { deliveryTest: { sizes: number[] } }).deliveryTest.sizes.length);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as unknown as { deliveryTest: { sizes: number[] } }).deliveryTest.sizes.length)).toBe(sizeCount);
    await expectBrowser(frame.locator("#matched li")).toHaveCount(100);
    await frame.locator("#matched li").last().scrollIntoViewIfNeeded();
    await expectBrowser(frame.locator("#matched li").last()).toBeInViewport();
    await page.evaluate(() => {
      const state = (window as unknown as { deliveryTest: { context: { displayMode: string; containerDimensions: { height: number; width: number }; safeAreaInsets: { bottom: number } } } }).deliveryTest;
      const iframe = document.querySelector("iframe")!; iframe.style.height = "900px";
      state.context.displayMode = "fullscreen"; state.context.containerDimensions = { height: 900, width: 390 }; state.context.safeAreaInsets.bottom = 48;
      scrollTo(0, 0); iframe.contentWindow!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: state.context }, "*");
    });
    await expectBrowser(frame.getByRole("button", { name: "작게 보기", exact: true })).toBeVisible();
    await frame.locator("#confirm").check();
    await expectBrowser(frame.locator("#approve")).toBeInViewport();
    expect(await frame.locator("#approve").evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(852);
    expect(errors).toEqual([]);
  });
});
