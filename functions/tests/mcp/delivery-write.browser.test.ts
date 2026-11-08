import { chromium, webkit, expect as expectBrowser, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DELIVERY_WRITE_VIEW_HTML } from "../../src/mcp/delivery-write-view.js";

for (const engine of ["chromium", "webkit"] as const) describe.skipIf(process.env.MCP_BROWSER_TEST !== "true")(`delivery approval UI / ${engine}`, () => {
  let browser: Browser; const pages: Page[] = [];
  beforeAll(async () => { browser = await ({ chromium, webkit }[engine]).launch({ headless: true }); });
  afterEach(async () => { await Promise.all(pages.splice(0).map((p) => p.close())); });
  afterAll(async () => { await browser?.close(); });
  async function mount(processing = false, width = 390, height = 700) {
    const page = await browser.newPage({ viewport: { width, height } }); pages.push(page);
    const errors: string[] = [], network: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { if (/^https?:/.test(r.url())) network.push(r.url()); });
    await page.setContent('<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>');
    await page.evaluate(({ html, processing }) => {
      const frame = document.querySelector("iframe")!;
      const send = (message: unknown) => frame.contentWindow!.postMessage(message, "*");
      const row = { rowId: "source-1-row-1", sourceId: "source-1", kind: "customer_list", rawName: "합성", address: "", date: null,
        dateStatus: "absent", dateUncertain: false, uncertain: false, status: "review", customerId: null, candidateIds: ["c1"],
        reason: "기존 거래처를 선택해주세요.", matchSource: null, aliasRevision: null, needsDateConfirmation: false };
      const initial = { structuredContent: { status: "ok", state: processing ? "processing" : "awaiting_approval", planId: "156bd427-5e3d-48b1-a725-a65af7aa97fb", revision: 2,
        owner: { employeeId: "staff", displayName: "합성직원" }, date: "2026-11-08", employeeCandidates: [], rows: [row],
        sources: [{ sourceId: "source-1", state: "complete", message: "" }], matchedCount: 0, registeredCount: 0, reviewCount: 1,
        dateConfirmationRequired: false, dateConfirmed: false, canContinue: false, replayed: false, note: "" },
        _meta: { deliveryApproval: { planId: "156bd427-5e3d-48b1-a725-a65af7aa97fb", revision: 2, approvalToken: "a".repeat(43), files: [],
          customers: [{ customerId: "c1", name: "<img src=x onerror=alert(1)> 아주 긴 합성 거래처 이름 지점", address: "합성 주소" }] } } };
      const state = { calls: [] as Array<{ params: { name: string; arguments: Record<string, unknown> }; id: number }>, initial,
        response: null as unknown, hold: true };
      (window as unknown as { deliveryTest: typeof state }).deliveryTest = state;
      window.addEventListener("message", (event) => {
        if (event.source !== frame.contentWindow) return; const m = event.data;
        if (m.method === "ui/initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostCapabilities: { serverTools: {} }, hostContext: {} } });
        if (m.method === "ui/notifications/initialized") send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: initial });
        if (m.method === "tools/call") { state.calls.push(m); if (!state.hold) send({ jsonrpc: "2.0", id: m.id, result: state.response }); }
      }); frame.srcdoc = html;
    }, { html: DELIVERY_WRITE_VIEW_HTML, processing });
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
});
