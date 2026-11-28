import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, devices, expect, test, type Locator, type Page, type Request, type Route, type TestInfo } from "@playwright/test";
import { build } from "esbuild";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import sharp from "sharp";
import { PHASE3_TEST_PINS } from "../../scripts/fixtures/phase3-auth";
import { assertInventoryE2EEnvironment, groupInventoryE2EPageSequences, INVENTORY_E2E_ORIGIN, INVENTORY_E2E_PROJECT } from "../../scripts/inventory-e2e-safety";
import { INVENTORY_PRODUCT_PATH, INVENTORY_SETTINGS_PATH, inventoryListPageSchema, inventoryLocationMap, inventoryLotSchema, inventoryProductDetailSchema, inventoryProductSchema, inventorySettingsSchema, type InventoryProduct } from "../../src/domain/inventory";
import { inventoryProductDetailWithManufacturerSchema, normalizeInventoryManufacturerName } from "../../src/domain/inventory-manufacturer";

const productName = "에뮬레이터 검증 만두";
let productId = "";
let firstPhotoId = "";
let firstPhoto: Buffer;
let replacementPhoto: Buffer;
let adminSdkLoginBundle = "";
const allowedOrigins = new Set([INVENTORY_E2E_ORIGIN, "http://127.0.0.1:9099", "http://127.0.0.1:8080", "http://127.0.0.1:5001", "http://127.0.0.1:9199"]);
const control = () => {
  assertInventoryE2EEnvironment();
  return getApps().find((app) => app.name === "inventory-ui-control") ?? initializeApp({ projectId: INVENTORY_E2E_PROJECT }, "inventory-ui-control");
};
const db = () => getFirestore(control());
const manufacturerReservationId = (normalizedName: string) => createHash("sha256").update(normalizedName).digest("hex");
async function storedProduct() {
  return (await db().doc(`${INVENTORY_PRODUCT_PATH}/${productId}`).get()).data() as InventoryProduct;
}
async function call(name: string, token: string | null, data: unknown) {
  assertInventoryE2EEnvironment();
  const response = await fetch(`http://127.0.0.1:5001/${INVENTORY_E2E_PROJECT}/asia-northeast3/${name}`, {
    method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: token } : {}) }, body: JSON.stringify({ data }), signal: AbortSignal.timeout(30_000),
  });
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() as { result?: unknown; error?: { status: string } } };
}
async function chooseMode(page: Page, mode: string) {
  const trigger = page.getByRole("button", { name: /^업무 모드 변경, 현재 / });
  await expect(trigger.or(page.getByRole("group", { name: "업무 모드" }))).toBeVisible();
  if (await trigger.isVisible()) {
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "업무 모드 선택", exact: true });
    await picker.locator(`button[data-mode="${mode}"]`).click();
    await expect(picker).toHaveCount(0);
  } else {
    await page.getByRole("group", { name: "업무 모드" }).locator(`button[data-mode="${mode}"]`).click();
  }
  await expect(page.locator("main.workspace-shell")).toHaveAttribute("data-mode", mode);
}
async function waitForAuthenticatedBoundary(page: Page) {
  const modeUi = page.getByRole("button", { name: /^업무 모드 변경, 현재 / })
    .or(page.getByRole("group", { name: "업무 모드" }));
  const authenticatedShellFallback = page.locator('[data-auth-stage="workspace"]');
  const authFailure = page.locator("#pin-error").filter({ hasText: /\S/ });

  // The emulator's first callable can take 4–5 seconds. Wait for AuthGate to
  // leave PIN/resolving state before starting the unchanged 5-second mode UI
  // assertion. A failure alert ends readiness immediately with its message.
  await expect(modeUi.or(authenticatedShellFallback).or(authFailure))
    .toBeVisible({ timeout: 10_000 });
  if (await authFailure.isVisible()) {
    throw new Error(`Employee authentication failed: ${(await authFailure.innerText()).trim()}`);
  }
}
function expiryAfter(days: number) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
async function login(page: Page, pin: string) {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await page.getByLabel("직원 PIN", { exact: true }).fill(pin);
  const contextResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/getInventoryContext"));
  await page.getByRole("button", { name: "급식길 시작하기" }).click();
  await waitForAuthenticatedBoundary(page);
  await chooseMode(page, "inventory");
  await expect(page.getByRole("navigation").getByRole("button", { name: "실사", exact: true })).toHaveCount(0);
  const response = await contextResponse;
  expect(response.ok()).toBe(true);
  const authorization = response.request().headers().authorization;
  expect(authorization).toMatch(/^Bearer /);
  await expect(page.getByRole("region", { name: "재고 관리", exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "재고 불러오는 중" })).toHaveCount(0);
  return authorization!;
}
async function loginAdmin(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.context().grantPermissions(["local-network-access"], { origin: INVENTORY_E2E_ORIGIN });
  await page.route("**/inventory-admin-auth", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body>Local inventory admin sign-in fixture</body></html>" }));
  await page.goto("/inventory-admin-auth");
  await page.addScriptTag({ content: adminSdkLoginBundle });
  const token = await page.evaluate(() => (window as unknown as { __inventoryAdminFixture: Promise<string> }).__inventoryAdminFixture);
  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "관리자 주요 메뉴" });
  await expect(navigation).toBeVisible({ timeout: 20_000 });
  const contextResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/getInventoryContext"));
  await navigation.getByRole("button", { name: /^재고 관리/ }).click();
  expect((await contextResponse).ok()).toBe(true);
  await expect(page.getByRole("region", { name: "재고 관리", exact: true })).toBeVisible();
  return `Bearer ${token}`;
}
async function openListOptions(page: Page) {
  await page.getByRole("button", { name: "목록 옵션", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "목록 옵션", exact: true });
  await expect(sheet).toBeVisible();
  return sheet;
}
async function closeListOptions(sheet: Locator) {
  await sheet.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(sheet).toHaveCount(0);
}
async function capture(page: Page, info: TestInfo, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}
async function checkGlassPreference(page: Page) {
  if (page.context().browser()?.browserType().name() !== "chromium") return;
  const session = await page.context().newCDPSession(page);
  const button = page.getByRole("button", { name: "직접 입력", exact: true });
  const webgl = await page.evaluate(() => {
    const context = document.createElement("canvas").getContext("webgl2");
    context?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(context);
  });
  for (const value of ["reduce", "no-preference"]) {
    await session.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value }] });
    const face = await button.evaluate(el => getComputedStyle(el).getPropertyValue("--solid-glass").trim());
    expect(face).toBe(value === "reduce" ? "#fafaf8" : "");
    if (value === "no-preference" && webgl) await expect(button.locator("canvas")).toBeVisible();
    else await expect(button.locator("canvas")).toHaveCount(0);
  }
}
async function captureInventoryList(page: Page, info: TestInfo, name: string) {
  const workspace = page.getByRole("region", { name: "재고 관리", exact: true });
  await expect(workspace).toHaveClass(/shell-page/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Screenshots should show the heading and list context, not the scroll offset
  // left by an earlier button interaction. This does not change production UX.
  await page.locator(".workspace-content").evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
  const geometry = await workspace.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const paddingLeft = parseFloat(style.paddingLeft);
    const paddingRight = parseFloat(style.paddingRight);
    return {
      viewport: innerWidth, left: rect.left, right: rect.right, paddingLeft, paddingRight,
      contentLeft: rect.left + parseFloat(style.borderLeftWidth) + paddingLeft,
      contentRight: rect.right - parseFloat(style.borderRightWidth) - paddingRight,
      cards: Array.from(element.querySelectorAll("article"), (card) => {
        const box = card.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      }),
    };
  });
  const path = info.outputPath(`${name}-geometry.json`);
  await writeFile(path, JSON.stringify(geometry, null, 2));
  await info.attach(`${name}-geometry`, { path, contentType: "application/json" });
  expect(geometry.paddingLeft, "inventory needs a visible left gutter").toBeGreaterThan(0);
  expect(geometry.paddingRight, "inventory needs a visible right gutter").toBeGreaterThan(0);
  expect(geometry.paddingLeft).toBeCloseTo(geometry.paddingRight, 1);
  expect(geometry.cards.length).toBeGreaterThan(0);
  for (const card of geometry.cards) {
    expect(card.width).toBeGreaterThan(0);
    expect(card.left).toBeGreaterThanOrEqual(geometry.contentLeft - 0.5);
    expect(card.right).toBeLessThanOrEqual(geometry.contentRight + 0.5);
  }
  const controls = await workspace.evaluate((element) => {
    const search = element.querySelector('input[aria-label="품목 검색"]')!.parentElement!.getBoundingClientRect();
    const options = element.querySelector('button[aria-label="목록 옵션"]')!.getBoundingClientRect();
    return {
      search: search.toJSON(), options: options.toJSON(),
    };
  });
  // DOMRect subtraction can yield 47.9999847 for a 48px control. This epsilon
  // is far below a layout subpixel; an actual undersized target still fails.
  const minimumTarget = 48 - 0.0001;
  expect(controls.search.height).toBeGreaterThanOrEqual(minimumTarget);
  expect(controls.options.width).toBeGreaterThanOrEqual(minimumTarget);
  expect(controls.options.height).toBeGreaterThanOrEqual(minimumTarget);
  expect(controls.search.right).toBeLessThanOrEqual(controls.options.left);
  expect(controls.options.right).toBeLessThanOrEqual(geometry.contentRight + 0.5);
  await capture(page, info, name);
}
async function verifyFloatingAction(page: Page, cards: Locator, info: TestInfo, name: string) {
  const scroller = page.locator(".workspace-content");
  const fab = page.getByRole("group", { name: "새 품목 등록 방식" });
  await scroller.evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
  const before = await fab.boundingBox();
  expect(before).not.toBeNull();
  const list = (await page.locator("[data-inventory-results]").boundingBox())!;
  expect(before!.x + before!.width).toBeCloseTo(list.x + list.width, 0);
  const viewport = (await scroller.boundingBox())!;
  expect(viewport.y + viewport.height, "rows can scroll behind the entire floating action").toBeGreaterThanOrEqual(before!.y + before!.height);
  await scroller.evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: "instant" }));
  const after = await fab.boundingBox();
  expect(after).not.toBeNull();
  expect(after!.x).toBeCloseTo(before!.x, 1);
  expect(after!.y).toBeCloseTo(before!.y, 1);
  expect(after!.height).toBeGreaterThanOrEqual(48);
  const finalCard = cards.last();
  const last = await finalCard.boundingBox();
  expect(last).not.toBeNull();
  expect(last!.y + last!.height, "final card must scroll above the floating action").toBeLessThanOrEqual(after!.y);
  await finalCard.click({ trial: true });
  const more = page.getByRole("button", { name: "품목 더 보기", exact: true });
  const moreBox = await more.count() ? await more.boundingBox() : null;
  if (moreBox) {
    if (moreBox.y + moreBox.height > after!.y) {
      const path = info.outputPath(`${name}-overflow.json`);
      await writeFile(path, JSON.stringify({ before, after, last, moreBox, currentLast: await finalCard.boundingBox(), scroll: await scroller.evaluate((e) => ({ top: e.scrollTop, height: e.scrollHeight, client: e.clientHeight })) }));
      await info.attach(`${name}-overflow`, { path, contentType: "application/json" });
    }
    expect(moreBox.y + moreBox.height, "load more must not sit behind the floating action").toBeLessThanOrEqual(after!.y);
    await more.click({ trial: true });
  }
  await info.attach(name, { body: JSON.stringify({ viewport: page.viewportSize(), before, after, last, more: moreBox }, null, 2), contentType: "application/json" });
}
async function verifyDetailActions(detail: Locator) {
  // The sheet-rise transform changes viewport coordinates for 260ms. Measure
  // the fixed actions only after it settles, keeping the same layout tolerance.
  await expect.poll(() => detail.locator(".bottom-sheet").evaluate((sheet) =>
    sheet.getAnimations().filter((animation) => animation.playState === "running" || animation.pending).length,
  )).toBe(0);
  // A desktop pointer can remain over an action after the registration sheet closes.
  // Compare all four resting surfaces in the same interaction state.
  await detail.page().mouse.move(0, 0);
  const actions = await Promise.all(["출고", "입고", "조정", "품목 정보 수정"].map(async (name) => {
    const button = detail.getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    return button.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: getComputedStyle(element.querySelector("[data-kind]") ?? element).color, rect: rect.toJSON(), icons: element.querySelectorAll("svg").length };
    });
  }));
  expect(new Set(actions.map((action) => action.background)).size, "inventory actions share the neutral surface").toBe(1);
  expect(new Set(actions.map((action) => action.color)).size, "each inventory action has a distinct ink color").toBe(4);
  for (const [index, action] of actions.entries()) {
    expect(action.rect.height).toBeGreaterThanOrEqual(44);
    expect(action.icons).toBe(1);
    if (index > 0) expect(actions[index - 1]!.rect.right).toBeLessThanOrEqual(action.rect.left);
  }
  const secondary = [detail.getByRole("button", { name: "수량 일치 확인", exact: true }), detail.getByRole("button", { name: "더보기", exact: true })];
  const positions = await Promise.all(secondary.map((button) => button.boundingBox()));
  expect(positions[0]!.y).toBeGreaterThanOrEqual(actions[0]!.rect.bottom);
  expect(positions[0]!.x + positions[0]!.width).toBeLessThanOrEqual(positions[1]!.x);
  for (const name of ["품목 삭제", "비활성화", "입출고·실사 이력"]) await expect(detail.getByRole("button", { name, exact: true })).toHaveCount(0);
  await detail.locator(".bottom-sheet__body").evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: "instant" }));
  for (const [index, button] of secondary.entries()) {
    const after = await button.boundingBox();
    expect(after!.y).toBeCloseTo(positions[index]!.y, 1);
    expect(after!.height).toBeGreaterThanOrEqual(44);
    if (await button.isEnabled()) await button.click({ trial: true });
  }
  await detail.locator(".bottom-sheet__body").evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
}
async function captureOfflineAccessibility(page: Page, info: TestInfo, name: string) {
  if (process.env.INVENTORY_E2E_DEBUG_OFFLINE !== "true") return;
  const dom = await page.locator("dialog").evaluateAll((dialogs) => dialogs.map((dialog) => {
    const style = (element: Element) => {
      const computed = getComputedStyle(element);
      return { tag: element.tagName, id: element.id, ariaHidden: element.getAttribute("aria-hidden"),
        display: computed.display, visibility: computed.visibility, contentVisibility: computed.contentVisibility,
        opacity: computed.opacity, rect: element.getBoundingClientRect().toJSON() };
    };
    const heading = dialog.querySelector("h2");
    return { modal: dialog.matches(":modal"), labelledBy: dialog.getAttribute("aria-labelledby"),
      heading: heading?.outerHTML, name: dialog.getAttribute("aria-label"),
      styles: [dialog, ...dialog.querySelectorAll("header, h2, label, textarea")].map(style) };
  }));
  const session = await page.context().newCDPSession(page);
  const tree = await session.send("Accessibility.getFullAXTree");
  await session.detach();
  const ax = tree.nodes.filter((node) => ["dialog", "heading", "textbox"].includes(String(node.role?.value)))
    .map((node) => ({ role: node.role?.value, name: node.name, ignored: node.ignored, ignoredReasons: node.ignoredReasons }));
  await writeFile(info.outputPath(`${name}.json`), JSON.stringify({
    dom, ax, snapshot: await page.locator("dialog").ariaSnapshot(),
    namedDialogs: await page.getByRole("dialog", { name: "새 품목 등록", exact: true }).count(),
    allDialogs: await page.getByRole("dialog").count(),
  }, null, 2));
}
function waitForMutationResponse(page: Page, callable: string) {
  return page.waitForResponse(response => response.request().method() === "POST"
    && new URL(response.url()).pathname.endsWith("/" + callable), { timeout: 60_000 });
}
async function submitScanMutation(dialog: Locator, label: string, callable: string) {
  const [response] = await Promise.all([
    waitForMutationResponse(dialog.page(), callable),
    dialog.getByRole("button", { name: label, exact: true }).click(),
  ]);
  expect(response.ok(), callable).toBe(true);
}
async function submitMutation(page: Page, dialog: Locator, label: string, callable: string) {
  // Each actual callable may cold-start independently. Wait for its response,
  // while asserting the production UI prevents duplicate submissions in flight.
  const completed = waitForMutationResponse(page, callable);
  const returnsDetail = ["recordInventoryMovement", "recordInventoryCount", "updateInventoryLot"].includes(callable);
  const detailReads: Request[] = [];
  const observe = (request: Request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/getInventoryProduct")) detailReads.push(request);
  };
  page.on("request", observe);
  try {
    await dialog.getByRole("button", { name: label, exact: true }).click();
    await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
    const response = await completed;
    expect(response.ok(), callable).toBe(true);
    const body = await response.json() as { result?: { product?: unknown; detail?: unknown; replayed?: boolean } };
    const input = response.request().postDataJSON().data as Record<string, unknown>;
    expect(input.includeSummary).toBe(true);
    if (returnsDetail) {
      expect(input.includeDetail).toBe(true);
      if (callable === "recordInventoryCount") { expect(input.matchOnly).toBe(true); expect(input.reason).toBe(""); }
      expect(body.result?.replayed).toBe(false);
      const snapshot = inventoryProductDetailSchema.parse(body.result?.detail);
      expect(snapshot.product).toEqual(inventoryProductSchema.parse(body.result?.product));
    }
    await expect(dialog).toHaveCount(0);
    if (callable === "saveInventoryProduct" && input.productId === null) {
      expect(input.includeDetail).toBe(true);
      const detailSchema = input.includeManufacturerReference === true ? inventoryProductDetailWithManufacturerSchema : inventoryProductDetailSchema;
      const snapshot = detailSchema.parse(body.result?.detail);
      await expect(page.getByRole("dialog", { name: snapshot.product.name, exact: true }).getByRole("button", { name: "입고", exact: true })).toBeEnabled();
      expect(detailReads, "new registration must use the server-confirmed initial lots").toHaveLength(0);
    }
    if (returnsDetail && callable !== "recordInventoryCount") {
      const product = inventoryProductSchema.parse(body.result?.product);
      const parent = page.getByRole("dialog", { name: product.name, exact: true });
      await expect(parent.getByRole("status").filter({ hasText: "최신 재고" })).toHaveCount(0);
      await expect(parent.getByRole("button", { name: "입고", exact: true })).toBeEnabled();
      // Flush React's committed effects, without adding an arbitrary sleep.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(detailReads, "a confirmed mutation snapshot must avoid another product-detail RPC").toHaveLength(0);
    }
    if (callable === "recordInventoryCount") {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(detailReads.filter((request) => request.postDataJSON().data.productId === input.productId), "count continuation must not reread the confirmed product").toHaveLength(0);
    }
    return { input, result: body.result };
  } finally { page.off("request", observe); }
}
async function openMore(page: Page, detail: Locator) {
  await detail.getByRole("button", { name: "더보기", exact: true }).click();
  const more = page.getByRole("dialog", { name: "품목 더보기", exact: true });
  await expect(more.getByRole("button", { name: "입출고·실사 이력", exact: true })).toBeVisible();
  return more;
}
async function expectReadOnlyCount(dialog: Locator, lotCount: number) {
  await expect(dialog.locator('input, select, textarea')).toHaveCount(0);
  await expect(dialog.getByRole("list", { name: "확인할 유통기한별 재고", exact: true }).getByRole("listitem")).toHaveCount(lotCount);
  await expect(dialog.getByText(lotCount > 1 ? "유통기한별 재고가 실제 수량과 일치하나요?" : "재고 수량과 실제 수량이 일치하나요?", { exact: true })).toBeVisible();
}
async function openProduct(page: Page) {
  await page.getByRole("button", { name: new RegExp(`${productName}, .*상세 보기`) }).click();
  const detail = page.getByRole("dialog", { name: productName, exact: true });
  await expect(detail.getByRole("button", { name: "입고", exact: true })).toBeVisible();
  return detail;
}

test.skip(process.env.INVENTORY_E2E !== "true", "Run with the guarded inventory emulator launcher.");
test.use({ actionTimeout: 20_000, navigationTimeout: 60_000 });
test.setTimeout(180_000);
test.beforeAll(async () => {
  assertInventoryE2EEnvironment();
  firstPhoto = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#9ecfc3" } }).jpeg().toBuffer();
  replacementPhoto = await sharp({ create: { width: 480, height: 640, channels: 3, background: "#e4b9ad" } }).jpeg().toBuffer();
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { initializeApp } from "firebase/app";
      import { getAuth, connectAuthEmulator, setPersistence, browserLocalPersistence, GoogleAuthProvider, signInWithCredential } from "firebase/auth";
      import { getFunctions, connectFunctionsEmulator, httpsCallable } from "firebase/functions";
      if (location.origin !== "${INVENTORY_E2E_ORIGIN}") throw new Error("Inventory admin fixture is local only.");
      window.__inventoryAdminFixture = (async () => {
        const app = initializeApp({ apiKey:"demo-api-key", authDomain:"${INVENTORY_E2E_PROJECT}.firebaseapp.com", projectId:"${INVENTORY_E2E_PROJECT}", appId:"1:1234567890:web:${INVENTORY_E2E_PROJECT}" });
        const auth = getAuth(app); connectAuthEmulator(auth,"http://127.0.0.1:9099",{disableWarnings:true});
        const functions = getFunctions(app,"asia-northeast3"); connectFunctionsEmulator(functions,"127.0.0.1",5001);
        await setPersistence(auth,browserLocalPersistence);
        const credential = await signInWithCredential(auth,GoogleAuthProvider.credential(JSON.stringify({sub:"inventory-m3-admin",email:"admin@onnuriway.test",email_verified:true,name:"재고 M3 관리자"})));
        await httpsCallable(functions,"activateAdminSession")({appVersion:"inventory-m3-e2e"});
        return credential.user.getIdToken(true);
      })();
    ` }, bundle: true, write: false, platform: "browser", format: "iife", logLevel: "silent",
  });
  adminSdkLoginBundle = bundle.outputFiles[0]!.text;
});
test.beforeEach(async ({ context }) => {
  assertInventoryE2EEnvironment();
  // Observe only the test page's sheet bookkeeping, never tokens or data stores.
  // This preserves native history behavior while retaining evidence of a
  // save/close race that may otherwise disappear before the failure screenshot.
  await context.addInitScript(() => {
    const trace: Array<Record<string, unknown>> = [];
    const debug = window as typeof window & { __inventorySheetTrace?: typeof trace; __inventoryCaptureSheetState?: (event: string) => void };
    debug.__inventorySheetTrace = trace;
    const nodeIds = new WeakMap<Node, number>();
    let nextNodeId = 0;
    const nodeId = (node: Node | null) => { if (!node) return null; if (!nodeIds.has(node)) nodeIds.set(node, ++nextNodeId); return nodeIds.get(node); };
    const elementInfo = (node: Element) => ({ node: nodeId(node), tag: node.tagName, id: node.id,
      className: node.getAttribute("class"), hidden: node.getAttribute("aria-hidden"), inert: node.hasAttribute("inert") });
    const dialogsState = () => Array.from(document.querySelectorAll("dialog"), (dialog) => {
      const label = dialog.getAttribute("aria-labelledby");
      const target = label ? document.getElementById(label) : null;
      const heading = dialog.querySelector("h2");
      const ancestors = [];
      for (let ancestor = dialog.parentElement; ancestor; ancestor = ancestor.parentElement) ancestors.push(elementInfo(ancestor));
      return { node: nodeId(dialog), parent: nodeId(dialog.parentNode), open: dialog.hasAttribute("open"),
        modal: dialog.matches(":modal"), connected: dialog.isConnected,
        labelledBy: label, labelExists: !!target, labelText: target?.textContent?.trim() ?? null,
        headingId: heading?.id ?? null, headingText: heading?.textContent?.trim() ?? null, ancestors };
    });
    const record = (event: string, stack?: string) => {
      trace.push({ event, at: Math.round(performance.now()), online: navigator.onLine,
        activeElement: document.activeElement ? elementInfo(document.activeElement) : null,
        sheet: history.state?.onnuriwaySheet ?? null, dialogs: dialogsState(),
        ...(stack ? { stack, url: location.href } : {}) });
      if (trace.length > 250) trace.shift();
    };
    debug.__inventoryCaptureSheetState = record;
    const push = history.pushState.bind(history);
    history.pushState = (...args: Parameters<History["pushState"]>) => { record("push.before"); push(...args); record("push.after"); };
    const replace = history.replaceState.bind(history);
    history.replaceState = (...args: Parameters<History["replaceState"]>) => { record("replace.before", new Error("Test-only history caller").stack); replace(...args); record("replace.after"); };
    const back = history.back.bind(history);
    history.back = () => { record("back"); back(); };
    window.addEventListener("popstate", () => record("popstate"));
    for (const event of ["online", "offline"]) window.addEventListener(event, () => {
      record(event); requestAnimationFrame(() => record(`${event}.rendered`));
    });
    window.addEventListener("DOMContentLoaded", () => {
      let signature = "";
      const observer = new MutationObserver(() => {
        const next = JSON.stringify(dialogsState());
        if (next !== signature) { signature = next; record("dialogs"); }
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "id", "aria-labelledby", "aria-hidden", "inert"] });
    });
  });
  // Test guard, not a fake app response: all actual application/emulator HTTP
  // responses pass through unchanged. External calls can never leave the test.
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (allowedOrigins.has(url.origin) || ["blob:", "data:"].includes(url.protocol)) await route.continue();
    else await route.abort("blockedbyclient");
  });
});

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus || page.isClosed()) return;
  const trace = await page.evaluate(() => {
    const debug = window as typeof window & { __inventorySheetTrace?: unknown; __inventoryCaptureSheetState?: (event: string) => void };
    debug.__inventoryCaptureSheetState?.("test.failed.final");
    return debug.__inventorySheetTrace;
  }).catch(() => null);
  if (trace) {
    const path = info.outputPath("inventory-sheet-history.json");
    await writeFile(path, JSON.stringify(trace, null, 2));
    await info.attach("inventory-sheet-history", { path, contentType: "application/json" });
  }
});

test("inventory notices follow assignment, live adjustments and silent reconnect history", async ({ page, browser }, info) => {
  const operator = await browser.newPage({ baseURL: INVENTORY_E2E_ORIGIN });
  const coworker = await browser.newPage({ baseURL: INVENTORY_E2E_ORIGIN });
  await operator.route("**/*", route => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await coworker.route("**/*", route => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  try {
    const admin = await loginAdmin(operator);
    const adminButton = operator.getByRole("group", { name: "새 품목 등록 방식" });
    await expect(adminButton).toBeVisible();
    for (const width of [390, 800, 1280]) {
      await operator.setViewportSize({ width, height: 900 });
      const button = (await adminButton.boundingBox())!;
      const viewport = (await operator.locator(".admin-content").boundingBox())!;
      const results = (await operator.locator("[data-inventory-results]").boundingBox())!;
      expect(button.x + button.width).toBeCloseTo(results.x + results.width, 0);
      expect(viewport.y + viewport.height).toBeGreaterThanOrEqual(button.y + button.height);
      if (width <= 820) {
        const nav = (await operator.getByRole("navigation", { name: "관리자 빠른 메뉴" }).boundingBox())!;
        expect(button.y + button.height).toBeLessThanOrEqual(nav.y);
      }
    }
    const name = "간장 불고기 1kg";
    const id = randomUUID();
    const create = await call("saveInventoryProduct", admin, { requestId: id, productId: null, expectedRevision: null,
      draft: { name, manufacturer: "", specification: "", origin: "", unitLabel: "봉", unitsPerBox: 1, defaultLocationId: "freezer1", note: "", urgent: false },
      initialStock: { quantity: 81, lot: { label: "", expiryState: "dated", expiryDate: expiryAfter(20) } } });
    expect(create.status).toBe(200);
    const staff = await login(coworker, PHASE3_TEST_PINS.salesA);
    let revision = (create.body.result as InventoryProduct).stockRevision;
    const move = async (kind: "receive" | "issue" | "adjust", quantity: number, actor = staff) => {
      const command = { requestId: randomUUID(), expectedStockRevision: revision, kind, productId: id,
        locationId: "freezer1", lotId: id + "-freezer1", quantity, reason: "" };
      const result = await call("recordInventoryMovement", actor, command);
      expect(result.status).toBe(200);
      revision = (result.body.result as { product: InventoryProduct }).product.stockRevision;
      return command;
    };
    await move("adjust", 80);
    const secondLocation = await call("recordInventoryMovement", staff, {
      requestId: randomUUID(), expectedStockRevision: revision, kind: "receive", productId: id,
      locationId: "refrigerated", lotId: null, newLot: { label: "", expiryState: "dated", expiryDate: expiryAfter(30) }, quantity: 500, reason: "",
    });
    expect(secondLocation.status).toBe(200);
    revision = (secondLocation.body.result as { product: InventoryProduct }).product.stockRevision;
    const token = await login(page, PHASE3_TEST_PINS.delivery);
    const stockRow = page.getByRole("button", { name: new RegExp(name + ", .*상세 보기") });
    await expect(stockRow).toHaveAccessibleName(name + ", 580 봉, 상세 보기");
    const bell = page.getByRole("button", { name: /^재고 알림함/ });
    await expect(bell).toHaveCount(0);
    expect((await call("assignInventoryNoticeRecipient", token, { employeeId: "EMP-DELIVERY", assigned: true,
      expectedRevision: 0, requestId: randomUUID() })).body.error?.status).toBe("PERMISSION_DENIED");
    await operator.getByRole("navigation", { name: "관리자 주요 메뉴" }).getByRole("button", { name: /^직원 관리/ }).click();
    await operator.getByRole("searchbox", { name: "직원 검색" }).fill("EMP-DELIVERY");
    const assignment = operator.getByRole("switch", { name: "재고 알림 수신 직원" });
    await assignment.click();
    await expect(assignment).toBeChecked();
    await bell.click();
    const inbox = page.getByRole("dialog", { name: "재고 알림함" });
    const closeInbox = () => inbox.getByRole("button", { name: "닫기" }).click();
    await expect(inbox.getByText("확인하지 않은 알림이 없습니다.")).toBeVisible();
    await closeInbox();
    const search = page.getByRole("searchbox", { name: "품목 검색" });
    await search.focus();
    const card = page.getByRole("status").filter({ hasText: name });
    await page.setViewportSize({ width: 320, height: 780 });
    await checkGlassPreference(page);
    await coworker.getByRole("button", { name: new RegExp(name + ", .*상세 보기") }).click();
    await coworker.getByRole("dialog", { name, exact: true }).getByRole("button", { name: "출고", exact: true }).click();
    const form = coworker.getByRole("dialog", { name: "출고 기록", exact: true });
    await form.getByRole("spinbutton", { name: "출고 수량 (봉)", exact: true }).fill("1");
    let allowStockRead!: () => void;
    const heldRead = new Promise<void>(resolve => { allowStockRead = resolve; });
    const holdStock = async (route: Route) => { await heldRead; await route.fallback(); };
    await page.route("**/getInventoryProduct", holdStock);
    const first = await submitMutation(coworker, form, "출고 기록", "recordInventoryMovement");
    revision = inventoryProductSchema.parse(first.result?.product).stockRevision;
    try {
      await expect(card).toContainText("−1봉");
      await expect(card).toContainText("냉동1 · 출고");
      await expect(stockRow).toHaveAccessibleName(name + ", 580 봉, 상세 보기");
    } finally { allowStockRead(); }
    await expect(stockRow).toHaveAccessibleName(name + ", 579 봉, 상세 보기");
    await page.unroute("**/getInventoryProduct", holdStock);
    await expect(search).toBeFocused();
    const addButton = page.getByRole("group", { name: "새 품목 등록 방식" });
    const checkActionPosition = async () => {
      const button = (await addButton.boundingBox())!;
      const viewport = (await page.locator(".workspace-content").boundingBox())!;
      const results = (await page.locator("[data-inventory-results]").boundingBox())!;
      expect(button.x + button.width).toBeCloseTo(results.x + results.width, 0);
      expect(viewport.y + viewport.height).toBeGreaterThanOrEqual(button.y + button.height);
    };
    await checkActionPosition();
    for (const button of await page.getByRole("group", { name: "업무 모드" }).getByRole("button").all()) {
      const bounds = await button.boundingBox();
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
    }
    await capture(page, info, "notice-mobile");
    await page.setViewportSize({ width: 1280, height: 900 });
    expect((await call("recordInventoryMovement", staff, first.input)).status).toBe(200);
    await move("receive", 2);
    await expect(card).toContainText("냉동1 · 입고");
    await expect(card).toContainText("+2봉");
    await expect(stockRow).toHaveAccessibleName(name + ", 581 봉, 상세 보기");
    await expect(card).toContainText("외 1건");
    await checkActionPosition();
    await capture(page, info, "notice-desktop");
    const cardBounds = (await card.boundingBox())!;
    const addBounds = (await addButton.boundingBox())!;
    expect(cardBounds.y + cardBounds.height).toBeLessThanOrEqual(addBounds.y);
    await expect(card).toHaveCount(0, { timeout: 9000 });
    const confirmedRead = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/acknowledgeInventoryInbox"));
    await bell.click();
    await expect(inbox.getByRole("listitem")).toHaveCount(2);
    await expect(inbox.getByRole("listitem").first()).toContainText("냉동1 · 입고");
    await expect(inbox.getByRole("listitem").nth(1)).toContainText("냉동1 · 출고");
    expect((await confirmedRead).status()).toBe(200);
    await expect(page.locator("button[data-unread]")).toHaveAttribute("data-unread", "false");
    await capture(page, info, "inbox-desktop");
    await closeInbox();
    const locations = page.getByRole("group", { name: "보관 장소" });
    await locations.getByRole("button", { name: "냉동1", exact: true }).click();
    await expect(stockRow).toHaveAccessibleName(name + ", 81 봉, 상세 보기");
    await locations.getByRole("button", { name: "냉장", exact: true }).click();
    await expect(stockRow).toHaveAccessibleName(name + ", 500 봉, 상세 보기");
    await locations.getByRole("button", { name: "전체", exact: true }).click();
    await page.context().setOffline(true);
    await expect(bell).toHaveCount(0);
    await move("adjust", 12);
    await page.context().setOffline(false);
    await bell.click();
    await expect(inbox.getByRole("listitem")).toHaveCount(1);
    await expect(bell).toHaveAttribute("data-unread", "false");
    await closeInbox();
    await expect(card).toHaveCount(0);
    await expect(stockRow).toHaveAccessibleName(name + ", 512 봉, 상세 보기");
    await page.reload();
    await bell.click();
    await expect(inbox.getByRole("listitem")).toHaveCount(0);
    await closeInbox();
    await expect(card).toHaveCount(0);
    await move("adjust", 19, token);
    await page.setViewportSize({ width: 390, height: 844 });
    await bell.click();
    await expect(inbox.getByRole("listitem")).toHaveCount(0);
    await capture(page, info, "inbox-mobile");
    await closeInbox();
    await page.getByRole("button", { name: new RegExp(name + ", .*상세 보기") }).click();
    const detail = page.getByRole("dialog", { name, exact: true });
    await expect(detail.getByRole("button", { name: "조정", exact: true })).toBeEnabled();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(detail.getByRole("combobox", { name: "상세 보관 장소" })).toHaveValue("freezer1");
    const quantity = detail.getByText("현재 재고", { exact: true }).locator("../..").locator("strong").first();
    await expect(quantity).toHaveText("19봉");
    await move("adjust", 15);
    const refresh = detail.getByRole("button", { name: "최신 수량 보기" });
    await expect(detail.getByRole("status").filter({ hasText: "냉동1 수량 조정 · −4봉" })).toBeVisible();
    const reader = await browser.newPage({ ...devices["Pixel 7"], baseURL: INVENTORY_E2E_ORIGIN });
    try {
      await reader.route("**/*", route => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      await login(reader, PHASE3_TEST_PINS.delivery);
      const readerLogo = reader.getByRole("button", { name: /^재고 알림함/ });
      await expect(readerLogo).toHaveAttribute("data-unread", "true");
      await readerLogo.tap();
      await expect(reader.getByRole("dialog", { name: "재고 알림함" }).getByText("−4봉")).toBeVisible();
      await expect(page.locator("button[data-unread]")).toHaveAttribute("data-unread", "false");
      await expect(quantity).toHaveText("19봉");
      await expect(refresh).toBeEnabled();
    } finally { await reader.close(); }
    let releaseRead!: () => void;
    const delayed = new Promise<void>(resolve => { releaseRead = resolve; });
    await page.route("**/getInventoryProduct", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      await delayed;
      await route.fulfill({ status: 503, json: { error: { status: "UNAVAILABLE", message: "Fixture read failed" } } });
    });
    try {
      await refresh.click();
      await expect(refresh).toBeDisabled();
    } finally { releaseRead(); }
    const failedDetail = page.getByRole("dialog", { name: "품목 상세", exact: true });
    await expect(failedDetail.getByRole("alert")).toBeVisible();
    const retryRefresh = failedDetail.getByRole("button", { name: "최신 수량 보기" });
    await expect(retryRefresh).toBeEnabled();
    await page.unroute("**/getInventoryProduct");
    await retryRefresh.click();
    await expect(detail.getByRole("button", { name: "최신 수량 보기" })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "조정", exact: true })).toBeEnabled();
    await expect(quantity).toHaveText("15봉");
    await detail.getByRole("button", { name: "닫기", exact: true }).click();
    const options = await openListOptions(page);
    await options.getByRole("button", { name: "앱 설정" }).click();
    const personal = page.getByRole("switch", { name: "재고 변경 알림" });
    await personal.click();
    await expect(personal).not.toBeChecked();
    await expect(bell).toHaveCount(0);
    await move("adjust", 12);
    await personal.click();
    await expect(personal).toBeChecked();
    await bell.click();
    await expect(inbox.getByRole("listitem")).toHaveCount(0);
    await expect(bell).toHaveAttribute("data-unread", "false");
    await expect(inbox.getByText("−3봉", { exact: true })).toHaveCount(0);
    // Seed older synthetic deliveries to exercise paging without another 50
    // stock commands. Only the guarded emulator fixture owns these documents.
    const channel = (await db().doc("companies/onnuri/inventoryNoticePolicies/EMP-DELIVERY").get()).get("channel");
    const batch = db().batch();
    const batchTime = new Date();
    for (let index = 0; index < 52; index++) {
      batch.create(db().collection("companies/onnuri/inventoryNotices").doc(`00000000-0000-4000-8000-${String(52 - index).padStart(12, "0")}`), {
        audience: [channel], productId: id, productName: `지난 알림 ${index + 1}`, locationId: "freezer1",
        delta: 1, unitLabel: "봉", stockRevision: 1, createdAt: batchTime,
      });
    }
    await batch.commit();
    await expect(bell).toHaveAttribute("data-unread", "true");
    await expect(inbox.getByRole("listitem")).toHaveCount(0);
    await closeInbox();
    await bell.click();
    await expect(inbox.getByRole("listitem")).toHaveCount(50);
    await inbox.getByRole("button", { name: "이전 알림 보기" }).click();
    await expect(inbox.getByRole("listitem")).toHaveCount(2);
    await expect(inbox.getByRole("listitem").filter({ hasText: "지난 알림 52" })).toContainText("냉동1 · 수량 조정");
    await inbox.getByRole("button", { name: "더 최근 알림" }).click();
    await expect(inbox.getByRole("listitem")).toHaveCount(50);
    const phone = await browser.newPage({ ...devices["Pixel 7"], baseURL: INVENTORY_E2E_ORIGIN });
    try {
      await phone.route("**/*", route => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      await login(phone, PHASE3_TEST_PINS.delivery);
      const phoneBell = phone.getByRole("button", { name: /^재고 알림함/ });
      await phoneBell.tap();
      const phoneInbox = phone.getByRole("dialog", { name: "재고 알림함" });
      await expect(phoneInbox.getByRole("listitem")).toHaveCount(0);
      await phoneInbox.getByRole("button", { name: "닫기" }).tap();
      const phoneCard = phone.getByRole("status").filter({ hasText: name });
      await expect(phoneCard).toHaveCount(0);
      await move("issue", 1);
      await expect(phoneCard).toContainText("냉동1 · 출고");
      await expect(phoneCard).toContainText("−1봉");
      await capture(phone, info, "notice-touch");
      await expect(bell).toHaveAttribute("data-unread", "true");
      await phoneBell.tap();
      await expect(phoneInbox.getByRole("listitem")).toHaveCount(1);
      await expect(bell).toHaveAttribute("data-unread", "false");
      await expect(phoneBell).toHaveAttribute("data-unread", "false");
      await phoneInbox.getByRole("button", { name: "닫기" }).tap();
      await coworker.reload();
      await coworker.getByRole("button", { name: new RegExp(name + ", .*상세 보기") }).click();
      await coworker.getByRole("dialog", { name, exact: true }).getByRole("button", { name: "입고", exact: true }).click();
      const receiving = coworker.getByRole("dialog", { name: "입고 기록", exact: true });
      await receiving.getByLabel("유통기한 날짜", { exact: true }).fill(expiryAfter(30));
      await receiving.getByRole("spinbutton", { name: "입고 수량 (봉)", exact: true }).fill("3");
      await submitMutation(coworker, receiving, "입고 기록", "recordInventoryMovement");
      await expect(phoneCard).toContainText("냉동1 · 입고");
      await expect(phoneCard).toContainText("+3봉");
      await assignment.click();
      await expect(phoneCard).toHaveCount(0);
      await expect(phoneBell).toHaveCount(0);
      await expect(inbox).toHaveCount(0);
      await expect(bell).toHaveCount(0);
      await expect(personal).toHaveCount(0);
    } finally { await phone.close(); }
  } finally { await coworker.close(); await operator.close(); }
});

test("360px list options keep readable row toggles and a persistent count-mode segment", async ({ page }, info) => {
  const consoleIssues: string[] = [];
  page.on("console", (message) => { if (["warning", "error"].includes(message.type())) consoleIssues.push(message.text()); });
  page.on("pageerror", (error) => consoleIssues.push(error.message));
  await login(page, PHASE3_TEST_PINS.delivery);

  let sheet = await openListOptions(page);
  let inactive = sheet.getByRole("checkbox", { name: "비활성 품목 보기", exact: true });
  let urgent = sheet.getByRole("checkbox", { name: "임박 상품만 보기 100일 이내 · 기한 지난 품목 포함", exact: true });
  let countMode = sheet.getByRole("switch", { name: "재고조사 모드", exact: true });
  const geometry = await sheet.evaluate((dialog) => {
    const inputs = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const rows = inputs.map((input) => {
      const row = input.closest("label")!;
      const label = row.querySelector(":scope > span:not([aria-hidden])")!;
      const rowRect = row.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      const labelRect = label.getBoundingClientRect();
      return { height: rowRect.height, inputLeft: inputRect.left, labelLeft: labelRect.left, fontSize: parseFloat(getComputedStyle(label).fontSize) };
    });
    const control = inputs.find((input) => input.getAttribute("role") === "switch")!.closest("label")!.lastElementChild!;
    return {
      rows,
      segmentWidth: control.getBoundingClientRect().width,
      segmentTargets: [...control.children].map((child) => child.getBoundingClientRect().height),
      sheetFits: dialog.scrollWidth <= dialog.clientWidth,
      pageFits: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  expect(geometry.sheetFits).toBe(true);
  expect(geometry.pageFits).toBe(true);
  expect(geometry.rows.slice(0, 2).every((row) => row.height >= 56 && row.inputLeft < row.labelLeft && row.fontSize >= 16)).toBe(true);
  expect(geometry.rows[2]!.height).toBeGreaterThanOrEqual(64);
  expect(geometry.segmentWidth).toBeGreaterThanOrEqual(150);
  expect(geometry.segmentTargets.every((height) => height >= 40)).toBe(true);

  await inactive.locator("..").click(); await expect(inactive).toBeChecked();
  await inactive.locator("..").click(); await expect(inactive).not.toBeChecked();
  await urgent.locator("..").click(); await expect(urgent).toBeChecked();
  await countMode.locator("..").click(); await expect(countMode).toBeChecked();
  await capture(page, info, "inventory-list-options-360");
  await closeListOptions(sheet);
  await expect(page.getByRole("status").filter({ hasText: "재고조사 ON" })).toBeVisible();

  sheet = await openListOptions(page);
  inactive = sheet.getByRole("checkbox", { name: "비활성 품목 보기", exact: true });
  urgent = sheet.getByRole("checkbox", { name: "임박 상품만 보기 100일 이내 · 기한 지난 품목 포함", exact: true });
  countMode = sheet.getByRole("switch", { name: "재고조사 모드", exact: true });
  await expect(inactive).not.toBeChecked();
  await expect(urgent).toBeChecked();
  await expect(countMode).toBeChecked();
  await urgent.uncheck();
  await countMode.uncheck();
  await closeListOptions(sheet);
  await expect(page.getByRole("status").filter({ hasText: "재고조사 ON" })).toHaveCount(0);
  expect(consoleIssues).toEqual([]);
});

test("manufacturer picker preloads once and keeps cached choices usable during slow and failed refreshes", async ({ page }, info) => {
  // Install before the coordinator captures Date.now, then advance only wall time.
  await page.clock.setFixedTime(new Date());
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  const name = `캐시 검증 제조사 ${randomUUID().slice(0, 8)}`;
  expect((await call("createInventoryManufacturer", token, { requestId: randomUUID(), name })).status).toBe(200);
  let listRequests = 0;
  page.on("request", (request) => { if (new URL(request.url()).pathname.endsWith("/listInventoryManufacturers")) listRequests += 1; });
  const preloaded = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/listInventoryManufacturers"));
  await page.getByRole("button", { name: "직접 입력", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "새 품목 등록", exact: true });
  expect((await preloaded).ok()).toBe(true);
  await editor.getByRole("button", { name: "제조사 선택하기", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "제조사 선택", exact: true });
  await expect(picker.getByRole("option", { name, exact: true })).toBeVisible();
  await picker.getByRole("button", { name: "닫기", exact: true }).click();
  await editor.getByRole("button", { name: "제조사 선택하기", exact: true }).click();
  await expect(picker.getByRole("option", { name, exact: true })).toBeVisible();
  expect(listRequests).toBe(1);
  await picker.getByRole("button", { name: "닫기", exact: true }).click();

  await page.clock.setFixedTime(new Date(Date.now() + 61_000));
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  let refreshPending = false;
  await page.route("**/listInventoryManufacturers", async (route) => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    refreshPending = true;
    await refreshGate;
    await route.continue();
  });
  const refreshed = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/listInventoryManufacturers"));
  try {
    await editor.getByRole("button", { name: "제조사 선택하기", exact: true }).click();
    await expect.poll(() => refreshPending).toBe(true);
    await expect(picker.getByRole("status").filter({ hasText: "최신 제조사 목록 확인 중" })).toBeVisible();
    await expect(picker.getByRole("option", { name, exact: true })).toBeVisible();
    await capture(page, info, "manufacturer-cached-during-refresh");
    await picker.getByRole("combobox", { name: "제조사 검색", exact: true }).fill(name);
    await picker.getByRole("option", { name, exact: true }).click();
    await expect(editor.getByRole("button", { name, exact: true })).toBeVisible();
    expect(listRequests).toBe(2);
  } finally { releaseRefresh(); }
  expect((await refreshed).ok()).toBe(true);
  await page.unroute("**/listInventoryManufacturers");

  await page.clock.setFixedTime(new Date(Date.now() + 122_000));
  await page.route("**/listInventoryManufacturers", async (route) => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { status: "UNAVAILABLE", message: "Emulator-only cache refresh failure" } }) });
  });
  await editor.getByRole("button", { name, exact: true }).click();
  await expect(picker.getByRole("alert")).toContainText("기존 목록을 표시");
  await expect(picker.getByRole("option", { name, exact: true })).toBeVisible();
  await capture(page, info, "manufacturer-cached-after-refresh-failure");
  await page.unroute("**/listInventoryManufacturers");
  await picker.getByRole("button", { name: "다시 시도", exact: true }).click();
  await expect(picker.getByRole("alert")).toHaveCount(0);
  await expect(picker.getByText("최신 제조사 목록 확인 중", { exact: true })).toHaveCount(0);
  await expect(picker.getByRole("option", { name, exact: true })).toBeVisible();
  expect(listRequests).toBe(4);
});

test("admin manages manufacturers through the real callable without changing the current draft", async ({ page }) => {
  const token = await loginAdmin(page);
  await page.setViewportSize({ width: 360, height: 800 });
  const suffix = randomUUID().slice(0, 8);
  const originalName = `M3 관리 ${suffix}`;
  const renamedName = `M3 변경 ${suffix}`;
  const duplicateName = `M3 중복 ${suffix}`;
  const createdResponse = await call("createInventoryManufacturer", token, { requestId: randomUUID(), name: originalName });
  const duplicateResponse = await call("createInventoryManufacturer", token, { requestId: randomUUID(), name: duplicateName });
  expect(createdResponse.status).toBe(200); expect(duplicateResponse.status).toBe(200);
  const created = createdResponse.body.result as { manufacturerId: string; revision: number; normalizedName: string };

  await page.getByRole("button", { name: "직접 입력", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "새 품목 등록", exact: true });
  await editor.getByRole("button", { name: "제조사 선택하기", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "제조사 선택", exact: true });
  const search = picker.getByRole("combobox", { name: "제조사 검색", exact: true });
  await search.fill(originalName);
  let manage = picker.getByRole("button", { name: `${originalName} 관리`, exact: true });
  await expect(manage).toBeVisible();
  const geometry = await picker.evaluate((dialog) => ({
    sheetFits: dialog.scrollWidth <= dialog.clientWidth,
    pageFits: document.documentElement.scrollWidth <= innerWidth,
  }));
  expect(geometry).toEqual({ sheetFits: true, pageFits: true });
  const manageGeometry = await manage.evaluate((button) => ({ tag: button.tagName, width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height }));
  expect(manageGeometry.tag).toBe("BUTTON");
  expect(manageGeometry.width).toBeGreaterThanOrEqual(44); expect(manageGeometry.height).toBeGreaterThanOrEqual(44);

  await manage.click();
  let management = page.getByRole("dialog", { name: "제조사 관리", exact: true });
  await expect(management).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(management).toHaveCount(0); await expect(picker).toBeVisible();
  await expect(editor.getByRole("button", { name: "제조사 선택하기", exact: true })).toBeVisible();

  await manage.click(); management = page.getByRole("dialog", { name: "제조사 관리", exact: true });
  await expect(management).toBeVisible();
  await page.goBack();
  await expect(management).toHaveCount(0); await expect(picker).toBeVisible();

  await manage.click();
  await page.getByRole("dialog", { name: "제조사 관리", exact: true }).getByRole("button", { name: "이름 수정", exact: true }).click();
  let renameSheet = page.getByRole("dialog", { name: "제조사 이름 수정", exact: true });
  await expect(renameSheet).toContainText("기존 품목에 저장된 제조사명은 변경되지 않습니다.");
  const renameInput = renameSheet.getByLabel("수정할 제조사명", { exact: true });
  await expect(renameInput).toBeFocused(); await renameInput.fill(renamedName);
  let updateRequest: { requestId: string; manufacturerId: string; expectedRevision: number; name?: string; active?: false } | undefined;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/updateInventoryManufacturer")) {
      updateRequest = (request.postDataJSON() as { data: typeof updateRequest }).data;
    }
  });
  const renameResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/updateInventoryManufacturer"));
  await renameSheet.getByRole("button", { name: "이름 수정", exact: true }).click();
  expect((await renameResponse).ok()).toBe(true);
  await expect(renameSheet).toHaveCount(0);
  expect(updateRequest).toMatchObject({ manufacturerId: created.manufacturerId, expectedRevision: created.revision, name: renamedName });
  const renameRequestId = updateRequest!.requestId;
  await expect(picker.getByRole("status").filter({ hasText: "기존 품목의 제조사명은 그대로 유지됩니다." })).toBeVisible();
  await expect(editor.getByRole("button", { name: "제조사 선택하기", exact: true })).toBeVisible();

  const oldReservation = await db().doc(`companies/onnuri/inventoryManufacturerNames/${manufacturerReservationId(created.normalizedName)}`).get();
  const newNormalizedName = normalizeInventoryManufacturerName(renamedName);
  const newReservation = await db().doc(`companies/onnuri/inventoryManufacturerNames/${manufacturerReservationId(newNormalizedName)}`).get();
  expect(oldReservation.data()).toMatchObject({ manufacturerId: created.manufacturerId, active: false });
  expect(newReservation.data()).toMatchObject({ manufacturerId: created.manufacturerId, active: true });
  expect((await db().doc(`auditLogs/inventory-${renameRequestId}`).get()).data()).toMatchObject({
    eventType: "INVENTORY_MANUFACTURER_UPDATED", targetId: created.manufacturerId, changedFields: ["name"],
  });

  await search.fill(renamedName);
  manage = picker.getByRole("button", { name: `${renamedName} 관리`, exact: true });
  await manage.click();
  await page.getByRole("dialog", { name: "제조사 관리", exact: true }).getByRole("button", { name: "이름 수정", exact: true }).click();
  renameSheet = page.getByRole("dialog", { name: "제조사 이름 수정", exact: true });
  await renameSheet.getByLabel("수정할 제조사명", { exact: true }).fill(duplicateName);
  await renameSheet.getByRole("button", { name: "이름 수정", exact: true }).click();
  await expect(renameSheet.getByRole("alert")).toContainText("기존 제조사를 사용해주세요");
  await expect(renameSheet.getByLabel("수정할 제조사명", { exact: true })).toHaveValue(duplicateName);
  await page.keyboard.press("Escape"); await expect(renameSheet).toHaveCount(0); await expect(picker).toBeVisible();

  await search.fill(renamedName); manage = picker.getByRole("button", { name: `${renamedName} 관리`, exact: true });
  await manage.click();
  management = page.getByRole("dialog", { name: "제조사 관리", exact: true });
  await management.getByRole("button", { name: "비활성화", exact: true }).click();
  const deactivateSheet = page.getByRole("dialog", { name: "제조사 비활성화", exact: true });
  await expect(deactivateSheet).toContainText("기존 품목의 제조사명과 연결은 유지됩니다.");
  await expect(deactivateSheet).toContainText("다시 활성화할 수 없어요");
  updateRequest = undefined;
  const deactivateResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/updateInventoryManufacturer"));
  await deactivateSheet.getByRole("button", { name: "비활성화", exact: true }).click();
  expect((await deactivateResponse).ok()).toBe(true);
  expect(updateRequest).toMatchObject({ manufacturerId: created.manufacturerId, expectedRevision: 2, active: false });
  await expect(deactivateSheet).toHaveCount(0);
  await expect(picker.getByRole("button", { name: `${renamedName} 관리`, exact: true })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "제조사 선택하기", exact: true })).toBeVisible();
  expect((await db().doc(`companies/onnuri/inventoryManufacturers/${created.manufacturerId}`).get()).data()).toMatchObject({
    name: renamedName, active: false, revision: 3,
  });
  expect((await db().doc(`auditLogs/inventory-${updateRequest!.requestId}`).get()).data()).toMatchObject({
    eventType: "INVENTORY_MANUFACTURER_UPDATED", targetId: created.manufacturerId, changedFields: ["active"],
  });
});

test("AI scan registration uses the administrator's location and lets staff change it", async ({ page, browser }) => {
  await loginAdmin(page);
  const staff = await browser.newContext({ baseURL: INVENTORY_E2E_ORIGIN });
  try {
    await page.getByRole("button", { name: "재고 설정" }).click();
    await page.getByRole("button", { name: "보관 장소 담당자" }).click();
    const owners = page.getByRole("dialog", { name: "보관 장소 담당자" });
    await owners.getByLabel("냉동2 담당자").selectOption("EMP-DELIVERY");
    await submitScanMutation(owners, "담당자 저장", "setInventoryLocationAssignments");
    await expect(owners).toHaveCount(0);
    const employee = await staff.newPage();
    const token = await login(employee, PHASE3_TEST_PINS.delivery);
    expect((await call("getInventoryLocationAssignments", token, {})).status).toBe(403);
    const old = await call("getInventoryContext", token, {});
    expect(old.body.result).not.toHaveProperty("assignedLocations");
    await employee.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
    await employee.getByRole("dialog", { name: "제품 스캔", exact: true }).getByRole("button", { name: "닫기", exact: true }).click();
    const location = employee.getByRole("combobox", { name: "기본 보관 장소", exact: true });
    await expect(location).toHaveValue("freezer2");
    await location.selectOption("refrigerated");
    await expect(location).toHaveValue("refrigerated");
  } finally { await staff.close(); await db().doc("companies/onnuri/inventorySettings/locationOwners").delete(); }
});

test("AI scan registration recovers after camera permission is changed", async () => {
  // Headless Shell cannot capture video. Use Chromium's real permission checks and a virtual camera.
  const browser = await chromium.launch({ channel: "chromium", args: ["--use-fake-device-for-media-stream"] });
  try {
    const context = await browser.newContext({ baseURL: INVENTORY_E2E_ORIGIN });
    const page = await context.newPage();
    await page.route("**/*", route => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await page.addInitScript(() => {
      const original = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function(this: AudioNode, ...args: Parameters<typeof original>) {
        if (args[0] instanceof AudioDestinationNode) {
          const meter = this.context.createAnalyser();
          meter.fftSize = 256;
          Reflect.apply(original, this, [meter]);
          const wave = new Float32Array(meter.fftSize);
          let samples = 0;
          const timer = setInterval(() => {
            meter.getFloatTimeDomainData(wave);
            if (wave.some(value => Math.abs(value) > 0.015)) document.documentElement.dataset.scanAudioHeard = "yes";
            if (++samples > 65) { clearInterval(timer); meter.disconnect(); }
          }, 8);
        }
        return Reflect.apply(original, this, args);
      } as typeof original;
    });
    const media = await context.newCDPSession(page);
    const { targetInfo } = await media.send("Target.getTargetInfo");
    if (!targetInfo.browserContextId) throw new Error("An isolated browser context is required for the camera permission test.");
    const permission = { permission: { name: "camera" }, origin: INVENTORY_E2E_ORIGIN, browserContextId: targetInfo.browserContextId };
    await media.send("Browser.setPermission", { ...permission, setting: "denied" });
    await login(page, PHASE3_TEST_PINS.delivery);
    await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
    const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
    const help = camera.getByText("카메라 권한 설정 방법", { exact: true });
    await help.click();
    await expect(camera.getByText("아이폰 Safari", { exact: true })).toBeVisible();
    await expect(camera.getByText("안드로이드 Chrome", { exact: true })).toBeVisible();
    await expect(camera.getByRole("button", { name: "앨범", exact: true })).toBeEnabled();
    await expect(camera.getByRole("button", { name: "번호 입력", exact: true })).toBeEnabled();
    const pickerPromise = page.waitForEvent("filechooser");
    await camera.getByRole("button", { name: "기본 카메라로 촬영" }).click();
    const picker = await pickerPromise;
    expect(await picker.element().getAttribute("capture")).toBe("environment");
    await picker.setFiles([]);

    await media.send("Browser.setPermission", { ...permission, setting: "granted" });
    await camera.getByRole("button", { name: "급식길 카메라 열기" }).click();
    await expect(camera.getByRole("button", { name: "사진 촬영" })).toBeEnabled();
    await expect(help).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-scan-audio-heard", "yes");
    const stream = await camera.locator("video").evaluateHandle(video => (video as HTMLVideoElement).srcObject as MediaStream);
    expect(await stream.evaluate(s => s.getTracks().map(track => track.kind))).toEqual(["video"]);
    await camera.getByRole("button", { name: "닫기", exact: true }).click();
    expect(await stream.evaluate(s => s.getTracks().every(track => track.readyState === "ended"))).toBe(true);
    await stream.dispose();
    await page.getByRole("dialog", { name: "AI 스캔 등록", exact: true }).getByRole("button", { name: "닫기", exact: true }).click();
    await page.evaluate(() => { delete document.documentElement.dataset.scanAudioHeard; });
    await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
    await expect(camera.getByRole("button", { name: "사진 촬영" })).toBeEnabled();
    await expect(page.locator("html")).toHaveAttribute("data-scan-audio-heard", "yes");
  } finally {
    await browser.close();
  }
});

test("AI scan registration reads the exact frozen portrait frame and preserves the native capture route", async ({ page }, info) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  const maker = "초점 검증 식품";
  expect((await call("createInventoryManufacturer", token, { requestId: crypto.randomUUID(), name: maker })).status).toBe(200);
  await page.setViewportSize({ width: 412, height: 892 });
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const image = document.createElement("canvas"); image.width = 720; image.height = 1280;
      const ctx = image.getContext("2d")!;
      const soft = document.createElement("canvas"); soft.width = 360; soft.height = 280;
      const patch = soft.getContext("2d")!;
      for (let x = 0; x < soft.width; x++) {
        const value = Math.round(125 + 90 * Math.sin(x * 2 * Math.PI / 125));
        patch.fillStyle = "rgb(" + [value, value, value].join(",") + ")"; patch.fillRect(x, 0, 1, soft.height);
      }
      const paint = () => {
        ctx.fillStyle = document.body.dataset.nextScene ? "#dd3428" : "#27875b";
        ctx.fillRect(0, 0, image.width, image.height);
        ctx.fillStyle = "white"; ctx.font = "30px sans-serif"; ctx.fillText("작은 포장 글씨 150 g", 120, 640);
        if (document.body.dataset.softText) ctx.drawImage(soft, 180, 500);
      };
      paint();
      const tick = setInterval(paint, 80);
      const stream = image.captureStream(12);
      const track = stream.getVideoTracks()[0]!;
      Object.defineProperty(navigator.mediaDevices, "getSupportedConstraints", { configurable: true, value: () => ({ pointsOfInterest: true }) });
      Object.defineProperty(track, "getCapabilities", { value: () => ({ focusMode: ["continuous", "single-shot"] }) });
      const settings = track.getSettings.bind(track);
      let focus = "continuous";
      Object.defineProperty(track, "getSettings", { value: () => ({ ...settings(), focusMode: focus }) });
      Object.defineProperty(track, "applyConstraints", { value: async (request: { advanced?: Array<{ focusMode?: string }> }) => {
        focus = request.advanced?.[0]?.focusMode ?? focus;
        document.body.dataset.testFocus = focus;
        if (focus === "single-shot") document.body.dataset.focusPulses = String(Number(document.body.dataset.focusPulses || 0) + 1);
      } });
      (window as Window & { fixtureStream?: MediaStream }).fixtureStream = stream;
      stream.getTracks()[0]!.addEventListener("ended", () => clearInterval(tick), { once: true });
      return stream;
    } });
  });
  const sent: Buffer[] = [];
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push(Buffer.from(route.request().postDataJSON().data.fileBase64, "base64"));
    await route.fulfill({ json: { result: { kind: "single", name: { value: "초점 검증", quote: "초점 검증" },
      manufacturer: { value: maker, quote: "제조원 " + maker }, origin: null, expiry: null,
      netContent: { value: "150 g", quote: "내용량 150 g" }, innerContents: null, casePack: null } },
      headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await expect(camera.getByRole("button", { name: "사진 촬영", exact: true })).toBeVisible();
  const activeHeight = await camera.locator("video").evaluate(element => {
    const video = element as HTMLVideoElement;
    const bounds = video.getBoundingClientRect();
    return Math.min(bounds.height, bounds.width * video.videoHeight / video.videoWidth);
  });
  expect(activeHeight).toBeGreaterThan(540);
  const oldHeight = await camera.locator("video").evaluate(element => {
    const video = element as HTMLVideoElement;
    const viewer = video.parentElement!, body = viewer.closest(".bottom-sheet__body") as HTMLElement;
    const savedViewer = viewer.style.cssText, savedBody = body.style.cssText;
    viewer.style.aspectRatio = "1 / 1.05";
    viewer.style.maxHeight = "min(49dvh, 430px)";
    body.style.paddingInline = "20px";
    const bounds = video.getBoundingClientRect();
    const height = Math.min(bounds.height, bounds.width * video.videoHeight / video.videoWidth);
    viewer.style.cssText = savedViewer; body.style.cssText = savedBody;
    return height;
  });
  expect(activeHeight / oldHeight).toBeGreaterThan(1.35);
  await writeFile(info.outputPath("camera-viewport.json"), JSON.stringify({ previous: oldHeight, current: activeHeight }));
  await camera.getByRole("button", { name: "누른 곳에 초점 맞추기" }).press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-focus-pulses", "1");
  await page.evaluate(() => { document.body.dataset.softText = "yes"; });
  await expect(page.locator("body")).toHaveAttribute("data-focus-pulses", "2", { timeout: 9000 });
  await page.evaluate(() => { delete document.body.dataset.softText; });
  await expect(page.locator("body")).toHaveAttribute("data-test-focus", "continuous");
  await capture(page, info, "portrait-scan");
  await camera.getByRole("button", { name: "지금 화면 멈춰 보기" }).click();
  const frozen = page.getByRole("dialog", { name: "멈춘 화면 확인" });
  await expect(frozen.getByText(/720 × 1280/)).toBeVisible();
  await page.evaluate(() => { document.body.dataset.nextScene = "red"; });
  const downloadEvent = page.waitForEvent("download");
  await frozen.getByRole("link", { name: "기기에 사진 저장" }).click();
  const stream = await (await downloadEvent).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const saved = Buffer.concat(chunks);
  expect(await sharp(saved).metadata()).toMatchObject({ width: 720, height: 1280 });
  expect(sent).toHaveLength(0);
  await frozen.getByRole("button", { name: "이 화면으로 판독" }).click();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue("초점 검증");
  await expect(review.getByRole("button", { name: maker, exact: true })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(await sharp(sent[0]).metadata()).toMatchObject({ width: 720, height: 1280 });
  const digest = (bytes: Buffer) => sharp(bytes).removeAlpha().raw().toBuffer()
    .then(pixels => createHash("sha256").update(pixels).digest("hex"));
  expect(await digest(saved)).toBe(await digest(sent[0]!));
  const [r, g] = await sharp(saved).extract({ left: 40, top: 40, width: 1, height: 1 }).raw().toBuffer();
  expect(g).toBeGreaterThan(r! + 45);
  const isStopped = () => page.evaluate(() => (window as Window & { fixtureStream?: MediaStream }).fixtureStream!.getTracks().every(track => track.readyState === "ended"));
  expect(await isStopped()).toBe(true);
  await review.getByRole("button", { name: "다른 면 촬영" }).click();
  await expect(camera.getByRole("button", { name: "사진 촬영", exact: true })).toBeVisible();
  const choose = page.waitForEvent("filechooser");
  await camera.getByRole("button", { name: "기본 카메라로 촬영" }).click();
  const picker = await choose;
  expect(await picker.element().getAttribute("capture")).toBe("environment");
  expect(await isStopped()).toBe(true);
  await picker.setFiles({ name: "camera.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  await expect.poll(() => sent.length).toBe(2);
  await expect(review.getByRole("button", { name: maker, exact: true })).toBeVisible();
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
});

test("AI scan registration returns an Android camera photo to the edited draft and inspects its original pixels", async ({ page }) => {
  await login(page, PHASE3_TEST_PINS.delivery);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Linux; Android) Chrome Mobile" });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const canvas = document.createElement("canvas"); canvas.width = 640; canvas.height = 480;
      const ctx = canvas.getContext("2d")!;
      const stream = canvas.captureStream(10);
      const timer = setInterval(() => {
        if (stream.getVideoTracks()[0]?.readyState === "ended") clearInterval(timer);
        else ctx.fillRect(0, 0, 640, 480);
      }, 70);
      return stream;
    } });
  });
  const submitted: Buffer[] = [];
  let saves = 0;
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/saveInventoryProduct")) saves++; });
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    submitted.push(Buffer.from(route.request().postDataJSON().data.fileBase64, "base64"));
    await route.fulfill({ json: { result: { kind: "single", name: null, manufacturer: null, origin: null, expiry: null,
      netContent: { value: "150 g", quote: "내용량 150 g" }, innerContents: null, casePack: null } },
      headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await camera.getByRole("button", { name: "닫기", exact: true }).click();
  const editedName = review.getByLabel(/품목명.*필수/);
  await editedName.fill("직원이 먼저 입력한 품목명");
  await review.getByRole("button", { name: "스캔 열기", exact: true }).click();
  await camera.locator("summary").filter({ hasText: "카메라 설정" }).click();
  const track = await camera.locator("video").evaluateHandle(v => ((v as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]!);
  const open = async (name: string) => {
    const next = page.waitForEvent("filechooser");
    await camera.getByRole("button", { name, exact: true }).click();
    return next;
  };
  const source = "촬영 앱·파일 선택";
  const cancelled = await open(source);
  expect(await cancelled.element().getAttribute("accept")).toBeNull();
  expect(await cancelled.element().getAttribute("capture")).toBeNull();
  expect(await track.evaluate(t => t.readyState)).toBe("ended");
  await cancelled.setFiles([]);
  const album = await open("앨범");
  expect(await album.element().getAttribute("accept")).toBe("image/*");
  await album.setFiles([]);
  await (await open(source)).setFiles({ name: "memo.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(camera.getByRole("alert")).toContainText("사진을 선택");
  expect(submitted).toHaveLength(0);
  await camera.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(editedName).toHaveValue("직원이 먼저 입력한 품목명");
  await review.getByRole("button", { name: "스캔 열기", exact: true }).click();
  const photo = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: "#eee9dd" } })
    .composite([{ input: Buffer.from('<svg width="900" height="400"><text x="30" y="200" font-size="36">NET 150 g</text></svg>') }]).jpeg().toBuffer();
  await (await open(source)).setFiles({ name: "package.jpg", mimeType: "image/jpeg", buffer: photo });
  await expect(review.getByLabel("규격 직접입력")).toHaveValue("150 g");
  await expect(editedName).toHaveValue("직원이 먼저 입력한 품목명");
  expect(submitted).toHaveLength(1);
  expect(await sharp(submitted[0]).metadata()).toMatchObject({ width: 1800, height: 2400 });
  await review.locator("summary").filter({ hasText: "촬영 사진 1장" }).click();
  await review.getByRole("button", { name: "1번 사진 확대", exact: true }).click();
  const detail = page.getByRole("dialog", { name: "촬영 사진 1", exact: true });
  const dimensions = (img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight];
  await expect.poll(() => detail.getByAltText("포장 글자 확인").evaluate(dimensions)).toEqual([3000, 4000]);
  await detail.getByRole("button", { name: "원본 크기", exact: true }).click();
  await expect(detail.getByLabel("사진 배율")).toHaveText("100%");
  await detail.getByRole("button", { name: "닫기", exact: true }).click();
  await review.getByRole("button", { name: "사진 글씨 확대 판독" }).click();
  const region = page.getByRole("dialog", { name: "사진 글씨 확대 판독", exact: true });
  await expect.poll(() => region.getByAltText("표시를 선택할 원본 사진").evaluate(dimensions)).toEqual([3000, 4000]);
  await region.getByRole("button", { name: "취소", exact: true }).click();
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  expect(saves).toBe(0);
});

test("AI scan registration reads only the selected live pack when the camera exposes no focus or zoom controls", async ({ page }) => {
  await login(page, PHASE3_TEST_PINS.delivery);
  await page.evaluate(symbols => {
    Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: undefined });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const canvas = document.createElement("canvas"); canvas.width = 960; canvas.height = 720;
      const ctx = canvas.getContext("2d")!;
      function paint() {
        const portrait = document.body.dataset.packPortrait === "yes";
        const width = portrait ? 720 : 960, height = portrait ? 960 : 720;
        if (canvas.width !== width) { canvas.width = width; canvas.height = height; }
        ctx.setTransform(width / 960, 0, 0, height / 720, 0, 0);
        const panStart = Number(document.body.dataset.packPanStart || 0);
        const shift = panStart ? Math.round(168 * Math.min(1, (performance.now() - panStart) / 1450)) : 0;
        document.body.dataset.paintedShift = String(shift);
        ctx.fillStyle = "#3362c0"; ctx.fillRect(0, 0, 960, 720);
        ctx.translate(shift, 0);
        for (const [side, symbol] of symbols.entries()) {
          const x = side * 480;
          ctx.fillStyle = side === 0 ? "#d54b48" : document.body.dataset.neighbourMoved ? "#246abf" : "#3362c0";
          ctx.fillRect(x, 0, 480, 720);
          ctx.fillStyle = "#fff"; ctx.fillRect(x + 45, 387, 390, 122);
          ctx.fillStyle = "#111"; ctx.font = "bold 32px sans-serif";
          for (let y = 190; y < 380; y += 46) ctx.fillText(side ? "오른쪽 파란 포장 222" : "왼쪽 빨간 포장 111", x + 70, y);
          for (const [i, bit] of [...symbol].entries()) if (bit === "1") ctx.fillRect(x + 82 + i * 3, 398, 3, 96);
        }
      }
      paint();
      const media = canvas.captureStream(16), track = media.getVideoTracks()[0]!;
      Object.defineProperty(track, "getCapabilities", { configurable: true, value: () => ({}) });
      const timer = setInterval(() => { if (track.readyState === "ended") clearInterval(timer); else paint(); }, 60);
      return media;
    } });
  }, ["10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101","10100010110100111011001100100110111101001110101010110011011011001000010101110010011101000100101"]);
  const headers = { "access-control-allow-origin": INVENTORY_E2E_ORIGIN };
  const crops: { width: number; height: number; red: number; blue: number }[] = [];
  const codes: string[] = [];
  await page.route("**/lookupInventoryBarcode", route => {
    if (route.request().method() !== "POST") return route.continue();
    codes.push(route.request().postDataJSON().data.code);
    return route.fulfill({ json: { result: { status: "missing" } }, headers });
  });
  await page.route("**/searchInventoryFoodProducts", route => route.request().method() === "POST"
    ? route.fulfill({ json: { result: { status: "empty", items: [], more: false } }, headers }) : route.continue());
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const jpeg = Buffer.from(route.request().postDataJSON().data.fileBase64, "base64");
    const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let red = 0, blue = 0;
    for (let i = 0; i < data.length; i += 3) {
      if (data[i]! - data[i + 2]! > 75) red++;
      if (data[i + 2]! - data[i]! > 75) blue++;
    }
    crops.push({ width: info.width, height: info.height, red, blue });
    const name = red > blue ? "왼쪽 포장" : "오른쪽 포장";
    return route.fulfill({ headers, json: { result: { kind: "single", name: { value: name, quote: name },
      manufacturer: null, netContent: null, origin: null, innerContents: null, casePack: null, expiry: null } } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  await expect(camera.getByRole("button", { name: "선명도를 확인할 글씨 위치 선택" })).toBeVisible();
  await expect(camera.getByRole("group", { name: "카메라 배율" })).toHaveCount(0);
  const read = camera.getByRole("button", { name: "비추며 AI 인식" });
  const next = camera.getByRole("button", { name: "다른 면 읽기" });
  const choose = camera.getByRole("button", { name: "한 제품 선택" });
  const region = camera.getByRole("button", { name: /^읽을 제품 범위,/ });
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  async function selectPack(offset: number) {
    await region.scrollIntoViewIfNeeded();
    const box = (await region.boundingBox())!;
    await page.mouse.move(box.x + box.width * (offset + .045), box.y + box.height * .24);
    await page.mouse.down();
    try {
      await page.mouse.move(box.x + box.width * (offset + .455), box.y + box.height * .82, { steps: 6 });
      await expect(choose).toBeDisabled();
    } finally { await page.mouse.up(); }
    await expect(choose).toBeEnabled();
  }
  await choose.click();
  await selectPack(0);
  const freeze = camera.getByRole("button", { name: "지금 화면 멈춰 보기" });
  const frozen = page.getByRole("dialog", { name: "멈춘 화면 확인" });
  const video = camera.locator("video");
  await page.evaluate(() => { document.body.dataset.packPortrait = "yes"; });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(720);
  await expect(choose).toHaveAttribute("aria-pressed", "true");
  await freeze.click();
  const portrait = await frozen.getByRole("img").locator("canvas").evaluate((c: HTMLCanvasElement) => [c.width, c.height]);
  expect(portrait[0]).toBeGreaterThan(283); expect(portrait[0]).toBeLessThan(307);
  expect(portrait[1]).toBeGreaterThan(543); expect(portrait[1]).toBeLessThan(571);
  await frozen.getByRole("button", { name: "다시 비추기" }).click();
  await page.evaluate(() => { delete document.body.dataset.packPortrait; });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(960);
  await freeze.click();
  const nativeSize = await frozen.getByRole("img").locator("canvas").evaluate((node: HTMLCanvasElement) => [node.width, node.height]);
  expect(nativeSize[0]).toBeGreaterThan(380); expect(nativeSize[0]).toBeLessThan(406);
  expect(nativeSize[1]).toBeGreaterThan(404); expect(nativeSize[1]).toBeLessThan(433);
  await frozen.getByRole("button", { name: "다시 비추기" }).click();
  const borderLeft = () => region.locator("span").evaluate(s => parseFloat(s.style.left) / 100);
  const beforePan = await borderLeft();
  await read.evaluate(button => button.addEventListener("click", () => { document.body.dataset.packPanStart = String(performance.now()); }, { once: true }));
  await read.click();
  await expect(camera.getByRole("status").filter({ hasText: "왼쪽 포장" })).toBeVisible();
  expect(Math.abs(((await borderLeft()) - beforePan) * 960 - 168)).toBeLessThan(12);
  expect(crops).toHaveLength(1);
  expect(crops[0]).toMatchObject({ width: nativeSize[0], height: nativeSize[1], blue: 0 });
  expect(crops[0]!.red).toBeGreaterThan(60000);
  expect(codes).toEqual(["4006381333931"]);
  await next.click();
  await page.evaluate(() => { document.body.dataset.neighbourMoved = "yes"; });
  await expect(camera.getByText(/방금 읽은 화면이에요/)).toBeVisible();
  expect(crops).toHaveLength(1);
  await camera.getByRole("button", { name: "자동 포착 취소" }).click();
  await page.evaluate(() => { delete document.body.dataset.packPanStart; });
  await expect.poll(() => page.evaluate(() => document.body.dataset.paintedShift)).toBe("0");
  await selectPack(.5);
  await next.click();
  await expect(camera.getByRole("button", { name: "이 사진 제외", exact: true })).toBeVisible();
  expect(crops).toHaveLength(2);
  expect(crops[1]!.red).toBe(0); expect(crops[1]!.blue).toBeGreaterThan(60000);
  await camera.getByRole("button", { name: "이 사진 제외", exact: true }).click();
  expect(codes).toEqual(["4006381333931"]);
  await camera.getByRole("button", { name: "등록 초안 확인" }).click();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue("왼쪽 포장");
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  await review.getByRole("button", { name: "다른 면 촬영" }).click();
  await choose.click(); await selectPack(.5);
  await camera.getByRole("button", { name: "사진 촬영", exact: true }).click();
  await expect(review.getByRole("button", { name: "이 사진 제외", exact: true })).toBeVisible();
  expect(crops).toHaveLength(3); expect(crops[2]!.red).toBe(0); expect(crops[2]!.blue).toBeGreaterThan(60000);
  expect(codes).toEqual(["4006381333931"]);
});

test("AI scan registration holds a different visual candidate and frees its photo slot for the same receipt", async ({ page }) => {
  await login(page, PHASE3_TEST_PINS.delivery);
  const printed = (value: string, quote = value) => ({ value, quote });
  const orange = { name: "노란 뚜껑 오렌지 주스 팩", clues: "노란 뚜껑 아래 오렌지 그림이 있어요." };
  const apple = { name: "사과 주스 팩", clues: "초록 사과 그림과 사과 주스 표시가 있어요." };
  const blank = { kind: "single", name: null, manufacturer: null, origin: null, netContent: null, innerContents: null, casePack: null, expiry: null };
  const photos = [
    { label: "ORANGE", reading: { ...blank, visual: orange } },
    { label: "APPLE 2031-02-01", reading: { ...blank, visual: apple, name: printed("사과 주스"), origin: printed("미국", "원산지 미국"), expiry: printed("2031-02-01", "소비기한 2031.02.01") } },
    { label: "ORANGE 1 L", reading: { ...blank, visual: { ...orange, name: "브라보 오렌지 주스" }, name: printed("오렌지 주스"), origin: printed("브라질", "제조국 브라질"), netContent: printed("1 L"),
      faceComparison: { verdict: "same", first: "오렌지 그림", second: "같은 오렌지 그림과 상표" } } },
    { label: "CITRUS MIX", reading: { ...blank, visual: orange, name: printed("오렌지 주스"), origin: printed("미국"), expiry: printed("2031-03-01"),
      faceComparison: { verdict: "different", first: "오렌지 한 종류", second: "자몽과 오렌지 혼합 표시" } } },
    { label: "EXP 2031-08-01", reading: { ...blank, expiry: printed("2031-08-01", "소비기한 2031.08.01"),
      faceComparison: { verdict: "uncertain", first: "오렌지 포장", second: "기한만 보이는 바닥" } } },
  ];
  let reads = 0, saves = 0;
  page.on("request", request => { if (request.method() === "POST" && /\/saveInventoryProduct(?:WithManufacturer)?$/.test(new URL(request.url()).pathname)) saves++; });
  const references: (string | null)[] = [];
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const reference = route.request().postDataJSON().data.referenceJpeg as string | undefined;
    references.push(reference ? createHash("sha256").update(reference).digest("hex") : null);
    if (reference) expect((await sharp(Buffer.from(reference, "base64")).metadata()).width).toBe(800);
    return route.fulfill({ json: { result: photos[reads++]!.reading }, headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  async function readFace(i: number) {
    if (i) await review.getByRole("button", { name: "다른 면 촬영" }).click();
    const jpeg = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="white"/><text x="50" y="300" font-size="72">' + photos[i]!.label + "</text></svg>")).jpeg().toBuffer();
    await camera.locator('input[type=file]:not([capture])').setInputFiles({ name: "face-" + i + ".jpg", mimeType: "image/jpeg", buffer: jpeg });
    await expect(camera).toHaveCount(0);
  }
  const name = review.getByLabel(/품목명.*필수/);
  const origin = review.getByLabel("원산지 직접입력");
  const expiry = review.getByLabel("첫 유통기한 날짜", { exact: true });
  await readFace(0);
  await expect(review.getByText(orange.name, { exact: true })).toBeVisible();
  await readFace(1);
  const discard = review.getByRole("button", { name: "이 사진 제외", exact: true });
  await expect(discard).toBeVisible();
  await expect(name).toHaveValue("");
  await expect(review.getByRole("group", { name: "원산지", exact: true }).locator("input:checked")).toHaveCount(0);
  await expect(expiry).toHaveValue("");
  await discard.click();
  await expect(review.getByText(/촬영 사진 1장/)).toBeVisible();
  await readFace(2);
  await expect(name).toHaveValue("오렌지 주스");
  await expect(origin).toHaveValue("브라질");
  await expect(review.getByLabel("규격 직접입력")).toHaveValue("1 L");
  await expect(expiry).toHaveValue("");
  await readFace(3);
  await expect(review.getByText(/자몽과 오렌지 혼합 표시/)).toBeVisible();
  await expect(expiry).toHaveValue("");
  await discard.click();
  await readFace(4);
  await expect(review.getByText(/기한만 보이는 바닥/)).toBeVisible();
  await expect(expiry).toHaveValue("");
  await review.getByRole("button", { name: "같은 품목 · 후보 확인" }).click();
  await expect(expiry).toHaveValue("2031-08-01");
  await expect(origin).toHaveValue("브라질");
  await expect(review.getByText(/촬영 사진 3장/)).toBeVisible();
  await review.getByText(/촬영 사진 3장/).click();
  await expect(review.getByRole("button", { name: "2번 사진 확대" })).toHaveCount(0);
  await expect(review.getByRole("button", { name: "4번 사진 확대" })).toHaveCount(0);
  await expect(review.getByRole("button", { name: "5번 사진 확대" })).toBeVisible();
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  expect(reads).toBe(5);
  expect(references[0]).toBeNull();
  expect(references[1]).toBeTruthy();
  expect(new Set(references.slice(1)).size).toBe(1);
  expect(saves).toBe(0);
});

test("AI scan registration collects three package faces on one live camera and lets staff choose an inner pack", async ({ page }) => {
  await login(page, PHASE3_TEST_PINS.delivery);
  await page.evaluate(() => {
    const state = document.documentElement.dataset;
    state.packageFace = "1"; state.cameraStarts = "0";
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      state.cameraStarts = String(Number(state.cameraStarts) + 1);
      const canvas = document.createElement("canvas"); canvas.width = 720; canvas.height = 1000;
      const ctx = canvas.getContext("2d")!;
      function paint() {
        const face = Number(state.packageFace);
        ctx.fillStyle = ["", "#f1ece4", "#d0ead1", "#b9cee6"][face]!;
        ctx.fillRect(0, 0, 720, 1000);
        ctx.fillStyle = "#162738"; ctx.font = "bold 35px sans-serif";
        const line = ["", "현장 봉지면 · 소비기한 용기 밑면 표기", "총 내용량 600 g / 120 g × 5봉지", "2030.05.01까지"][face]!;
        for (let y = 245; y < 770; y += 57) ctx.fillText(line, 210 - face * 35, y);
      }
      paint();
      const stream = canvas.captureStream(16);
      const timer = setInterval(() => { if (stream.getVideoTracks()[0]!.readyState === "ended") clearInterval(timer); else paint(); }, 60);
      return stream;
    } });
  });
  const print = (value: string, quote = value) => ({ value, quote });
  const blank = { kind: "single", name: null, manufacturer: null, origin: null, casePack: null, expiry: null, innerContents: null, netContent: null };
  const images: string[] = [];
  let saves = 0;
  page.on("request", request => { if (request.method() === "POST" && /\/saveInventoryProduct(?:WithManufacturer)?$/.test(request.url())) saves++; });
  await page.route("**/analyzeInventoryProductLabel", route => {
    if (route.request().method() !== "POST") return route.continue();
    const data = route.request().postDataJSON().data as { fileBase64: string };
    images.push(createHash("sha256").update(Buffer.from(data.fileBase64, "base64")).digest("hex"));
    const result = images.length === 1 ? { ...blank, name: print("현장 봉지면"), netContent: print("0.6 kg"), expiryMark: { kind: "location", place: "밑면", quote: "소비기한 용기 밑면 표기" } }
      : images.length === 2 ? { ...blank, name: print("현장 봉지라면"), netContent: print("600 g"), innerContents: print("120 g×5봉지"), origin: print("대한민국", "제품 원산지 대한민국") }
      : { ...blank, expiryMark: { kind: "stamp", value: "2030-05-01", quote: "2030.05.01까지" } };
    return route.fulfill({ json: { result }, headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  await camera.getByRole("button", { name: "비추며 AI 인식" }).click();
  await expect(camera.getByText("현장 봉지면 · 0.6 kg", { exact: true })).toBeVisible();
  const track = await camera.locator("video").evaluateHandle(video => ((video as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]!);
  await expect(camera.getByText("같은 제품의 밑면에 찍힌 날짜를 비춰 주세요.", { exact: true }).last()).toBeVisible();
  const next = camera.getByRole("button", { name: "다른 면 읽기" });
  await next.click();
  await expect(camera.getByText(/방금 읽은 화면이에요/)).toBeVisible();
  expect(images).toHaveLength(1);
  await camera.getByRole("button", { name: "자동 포착 취소" }).click();
  await expect(camera.getByText("현장 봉지면 · 0.6 kg", { exact: true })).toBeVisible();
  await next.click();
  await page.evaluate(() => { document.documentElement.dataset.packageFace = "2"; });
  await expect(camera.getByText(/앞서 읽은 값 ‘현장 봉지면’.*새로 읽은 값 ‘현장 봉지라면’/)).toBeVisible();
  await expect(next).toHaveCount(0);
  await camera.getByRole("button", { name: "같은 제품이에요" }).click();
  await expect(camera.getByRole("status").filter({ hasText: "같은 제품으로 확인했어요" })).toBeVisible();
  await next.click();
  await page.evaluate(() => { document.documentElement.dataset.packageFace = "3"; });
  await expect(camera.getByRole("status").filter({ hasText: "2030-05-01" })).toBeVisible();
  await expect(next).toHaveCount(0);
  expect(new Set(images).size).toBe(3); expect(images).toHaveLength(3);
  expect(await page.locator("html").getAttribute("data-camera-starts")).toBe("1");
  expect(await track.evaluate(t => t.readyState)).toBe("live");
  await camera.getByRole("button", { name: "등록 초안 확인" }).click();
  await expect.poll(() => track.evaluate(t => t.readyState)).toBe("ended");
  const draft = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await expect(draft.getByLabel(/품목명.*필수/)).toHaveValue("현장 봉지면");
  const dateField = draft.getByLabel("첫 유통기한 날짜", { exact: true });
  await expect(dateField).toHaveValue("");
  const evidence = draft.getByRole("group", { name: "소비·유통기한 표시 확인" });
  await expect(evidence.getByText("사진 1 · 소비기한 용기 밑면 표기")).toBeVisible();
  await expect(evidence.getByText("사진 3 · 2030.05.01까지")).toBeVisible();
  await evidence.getByRole("button", { name: "이번 입고에 2030-05-01 사용" }).click();
  await expect(dateField).toHaveValue("2030-05-01");
  await expect(draft.getByRole("status").filter({ hasText: "이번 입고 소비·유통기한을 2030-05-01로 입력했어요." })).toBeVisible();
  await expect(draft.getByRole("button", { name: "규격 선택하기", exact: true })).toBeVisible();
  const units = draft.getByRole("group", { name: "규격에 적용할 포장" });
  const single = units.getByRole("button", { name: "한 봉지 120 g" });
  const bundle = units.getByRole("button", { name: "5봉지 묶음 600 g" });
  await expect(single).toHaveAttribute("aria-pressed", "false");
  await expect(bundle).toHaveAttribute("aria-pressed", "false");
  await bundle.click();
  await expect(draft.getByLabel("규격 직접입력")).toHaveValue("600 g · 120 g×5봉지");
  await single.click();
  await expect(draft.getByLabel("규격 직접입력")).toHaveValue("120 g");
  await expect(draft.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  expect(saves).toBe(0);
});

test("AI scan registration keeps a first date stamp unassigned and honors the employee's receipt date", async ({ page }) => {
  await login(page, PHASE3_TEST_PINS.delivery);
  let reads = 0;
  const blank = { kind: "single", name: null, manufacturer: null, netContent: null, expiry: null, casePack: null, innerContents: null, origin: null };
  await page.route("**/analyzeInventoryProductLabel", route => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().postDataJSON().data.includeExpiryMark).toBe(true);
    const expiryMark = ++reads === 1 ? { kind: "stamp", value: "2028-02-16", quote: "2028.02.16까지" }
      : { kind: "location", place: "밑면", quote: "소비기한 용기 밑면에 별도 표기" };
    return route.fulfill({ json: { result: { ...blank, expiryMark } }, headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  const draft = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  const gallery = camera.locator('input[type=file]:not([capture])');
  const confirm = draft.getByRole("button", { name: "이번 입고에 2028-02-16 사용" });
  const date = draft.getByLabel("첫 유통기한 날짜", { exact: true });
  await gallery.setInputFiles({ name: "stamp.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  await expect(draft.getByText(/기한을 어디에 표시하는지/)).toBeVisible();
  await expect(date).toHaveValue("");
  await expect(confirm).toHaveCount(0);
  await date.fill("2028-08-25");
  await draft.getByRole("button", { name: "다른 면 촬영" }).click();
  await gallery.setInputFiles({ name: "panel.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  await expect(draft.getByText("소비·유통기한 표시 위치 · 밑면", { exact: true })).toBeVisible();
  await expect(date).toHaveValue("2028-08-25");
  await expect(confirm).toHaveCount(0);
  await date.fill("");
  await expect(confirm).toBeVisible();
  await draft.locator("summary").filter({ hasText: "촬영 사진 2장" }).click();
  await draft.getByRole("button", { name: "1번 사진 확대" }).click();
  await page.getByRole("button", { name: "이 사진 제외" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(date).toHaveValue("");
  expect(reads).toBe(2);
});

test("AI scan registration reads a steady live frame once and recovers printed fields from the same photograph", async ({ page }) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  const maker = "상세표시 검증제조";
  expect((await call("createInventoryManufacturer", token, { requestId: crypto.randomUUID(), name: maker })).status).toBe(200);
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const canvas = document.createElement("canvas"); canvas.width = 720; canvas.height = 1000;
      const ctx = canvas.getContext("2d")!;
      function paint() {
        ctx.fillStyle = document.documentElement.dataset.darkLabel ? "#101010" : "#a3a3a3";
        ctx.fillRect(0, 0, 720, 1000);
        if (!document.documentElement.dataset.sharpLabel) return;
        ctx.fillStyle = "#fcfbf4"; ctx.fillRect(85, 324, 550, 345);
        ctx.fillStyle = "#142938"; ctx.font = "bold 34px sans-serif";
        for (const y of [416, 470, 524, 578]) ctx.fillText("검증 김치컵면 · 150 g", 156, y);
      }
      paint(); const stream = canvas.captureStream(16);
      const timer = setInterval(() => { if (stream.getVideoTracks()[0]!.readyState === "ended") clearInterval(timer); else paint(); }, 60);
      return stream;
    } });
  });
  const printed = (value: string, quote = value) => ({ value, quote });
  const blank = { kind: "single", name: null, manufacturer: null, origin: null, netContent: null, innerContents: null, casePack: null, expiry: null };
  let reads = 0, saves = 0;
  page.on("request", request => { if (request.method() === "POST" && /\/saveInventoryProduct(?:WithManufacturer)?$/.test(request.url())) saves++; });
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    reads++;
    const result = reads === 1 ? { ...blank, visual: { name: "컵라면", clues: "컵 모양의 포장" } } :
      { ...blank, name: printed(reads === 2 ? "검증 김치컵면" : "옆 상자"), manufacturer: printed(maker, "제조원 " + maker),
        netContent: printed("150 g", "내용량 150 g"), origin: printed("대한민국", "제품 원산지 대한민국"),
        ...(reads > 2 && { expiry: printed("2030-05-01", "소비기한 2030.05.01"), casePack: { count: 12, unit: "컵", quote: "1박스 12컵" } }) };
    await route.fulfill({ json: { result }, headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await camera.getByRole("button", { name: "비추며 AI 인식" }).click();
  await expect(camera.getByRole("button", { name: "자동 포착 취소" })).toBeVisible();
  await camera.getByRole("button", { name: "자동 포착 취소" }).click();
  expect(reads).toBe(0);
  await camera.getByRole("button", { name: "비추며 AI 인식" }).click();
  await page.evaluate(() => { document.documentElement.dataset.darkLabel = "yes"; });
  await expect(camera.locator("[data-aim]")).toHaveAttribute("data-aim", "dark");
  expect(reads).toBe(0);
  await page.evaluate(() => {
    delete document.documentElement.dataset.darkLabel;
    document.documentElement.dataset.sharpLabel = "yes";
  });
  await expect(camera.getByText("AI 후보 컵라면")).toBeVisible();
  const track = await camera.locator("video").evaluateHandle(v => ((v as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]!);
  expect(await track.evaluate(t => t.readyState)).toBe("live");
  expect(reads).toBe(1);
  await camera.getByRole("button", { name: "등록 초안 확인" }).click();
  await expect.poll(() => track.evaluate(t => t.readyState)).toBe("ended");
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue("");
  const cropButton = review.getByRole("button", { name: "사진 글씨 확대 판독" });
  const crop = page.getByRole("dialog", { name: "사진 글씨 확대 판독", exact: true });
  await cropButton.click();
  await expect(crop.getByLabel("읽을 항목")).toHaveValue("all");
  await crop.getByRole("button", { name: "이 영역 읽기" }).click();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue("검증 김치컵면");
  await expect(review.getByRole("button", { name: maker, exact: true })).toBeVisible();
  await expect(review.getByLabel("규격 직접입력")).toHaveValue("150 g");
  await review.getByLabel("원산지 직접입력").fill("직원 확인값");
  await cropButton.click(); await crop.getByLabel("읽을 항목").selectOption("package");
  await crop.getByRole("button", { name: "이 영역 읽기" }).click();
  await expect(review.getByText("1박스 12컵")).toBeVisible();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue("검증 김치컵면");
  await expect(review.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("");
  await expect(review.getByLabel("원산지 직접입력")).toHaveValue("직원 확인값");
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  expect(reads).toBe(3); expect(saves).toBe(0);
});

test("AI scan registration matches a printed size, follows staff corrections and keeps manual catalog search available", async ({ page }) => {
  const name = "규격 검증 감자만두";
  const now = new Date().toISOString();
  const products = ["1.2 kg", "750 g"].map((specification, i) => inventoryProductSchema.parse({
    productId: "scan-size-" + i, companyId: "onnuri", name, manufacturer: "", specification, origin: "", note: "",
    unitLabel: "봉", unitsPerBox: 1, defaultLocationId: "freezer1", urgent: false, status: "active",
    revision: 1, stockRevision: 1, hasHistory: false, quantityByLocation: inventoryLocationMap(0),
    nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null),
    photo: null, createdAt: now, updatedAt: now, createdBy: "e2e", updatedBy: "e2e",
  }));
  const headers = { "access-control-allow-origin": INVENTORY_E2E_ORIGIN };
  await page.route("**/listInventoryProducts", route => route.request().method() === "POST"
    ? route.fulfill({ json: { result: { products, nextCursor: null } }, headers }) : route.continue());
  let reads = 0, saves = 0;
  page.on("request", request => { if (request.method() === "POST" && /\/saveInventoryProduct(?:WithManufacturer)?$/.test(new URL(request.url()).pathname)) saves++; });
  const priorRequests = new Map<string, string>();
  await page.route("**/analyzeInventoryProductLabel", route => {
    if (route.request().method() !== "POST") return route.continue();
    const input = route.request().postDataJSON().data;
    const digest = createHash("sha256").update(input.fileBase64).digest("hex");
    if (input.includeExpiryMark) {
      // The previous callable strictly validates its input before invoking the provider.
      priorRequests.set(input.requestId, digest);
      return route.fulfill({ status: 400, headers, json: { error: { status: "INVALID_ARGUMENT", message: "unsupported input field" } } });
    }
    expect(priorRequests.get(input.requestId)).toBe(digest);
    expect(input.includeVisual).toBe(true);
    reads++;
    return route.fulfill({ headers, json: { result: { kind: "single", name: { value: name, quote: name }, manufacturer: null,
      netContent: { value: "750 g", quote: "내용량 750 g" }, expiry: reads > 1 ? { value: "2030-05-01", quote: "소비기한 2030.05.01" } : null,
      casePack: null, innerContents: null, origin: null } } });
  });
  await login(page, PHASE3_TEST_PINS.delivery);
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await page.getByRole("dialog", { name: "제품 스캔", exact: true }).locator('input[type=file]:not([capture])')
    .setInputFiles({ name: "printed-size.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  const scanResults = review.getByRole("region", { name: "스캔 검토" });
  const small = scanResults.getByRole("button", { name: /750 g · 입고하기/ });
  const large = scanResults.getByRole("button", { name: /1\.2 kg · 입고하기/ });
  await expect(small).toBeVisible();
  await expect(large).toHaveCount(0);
  await review.getByLabel("규격 직접입력").fill("1.2 kg");
  await expect(large).toBeVisible();
  await expect(small).toHaveCount(0);
  await scanResults.getByRole("textbox", { name: "기존 품목명 검색" }).fill("감자만두");
  await expect(small).toBeVisible();
  await expect(large).toBeVisible();
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  expect(reads).toBe(1);
  let lookups = 0;
  await page.route("**/lookupInventoryBarcode", route => {
    if (route.request().method() !== "POST") return route.continue();
    lookups++;
    return route.fulfill({ headers, json: { result: { status: "missing" } } });
  });
  await page.evaluate(() => {
    Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: class {
      static async getSupportedFormats() { return ["ean_13"]; }
      async detect() { return [{ format: "ean_13", rawValue: "4006381333931" }]; }
    } });
  });
  async function scanOtherSize() {
    await review.getByRole("button", { name: "다른 면 촬영" }).click();
    await page.getByRole("dialog", { name: "제품 스캔", exact: true }).locator('input[type=file]:not([capture])')
      .setInputFiles({ name: "other-size.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  }
  await scanOtherSize();
  await expect(review.getByText("내용량이 다르게 읽혔어요")).toBeVisible();
  await expect(review.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("");
  await review.getByRole("button", { name: "이 사진 제외", exact: true }).click();
  await expect(review.getByLabel("규격 직접입력")).toHaveValue("1.2 kg");
  await expect(review.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("");
  expect(reads).toBe(2);
  expect(lookups).toBe(0);
  await scanOtherSize();
  await expect(review.getByText("내용량이 다르게 읽혔어요")).toBeVisible();
  expect(lookups).toBe(0);
  await review.getByRole("button", { name: "같은 품목 · 후보 확인" }).click();
  await expect.poll(() => lookups).toBe(1);
  await expect(review.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("2030-05-01");
  await expect(review.getByLabel("규격 직접입력")).toHaveValue("1.2 kg");
  expect(saves).toBe(0);
});

test("AI scan registration keeps edits, confirms the first receipt and reuses the barcode", async ({ page }, info) => {
  await login(page, PHASE3_TEST_PINS.delivery);
  const printed = (value: string) => ({ value, quote: value });
  const date = expiryAfter(80);
  const name = "스캔 검증 채소만두";
  const finalName = name + " 1봉";
  const barcode = "8801791000192";
  let calls = 0;
  let saves = 0;
  let submittedWidth = 0, regionWidth = 0;
  page.on("request", req => { if (req.method() === "POST" && req.url().endsWith("/saveInventoryProduct")) saves++; });
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    calls++;
    if (calls === 1) submittedWidth = (await sharp(Buffer.from(route.request().postDataJSON().data.fileBase64, "base64")).metadata()).width ?? 0;
    if (calls === 3) regionWidth = (await sharp(Buffer.from(route.request().postDataJSON().data.fileBase64, "base64")).metadata()).width ?? 0;
    const result = { kind: "single", name: calls === 1 ? printed(name) : calls === 3 ? printed("확대 영역에는 품명 없음") : null, manufacturer: null,
      origin: calls === 1 ? { value: "대한민국", quote: "원산지: 대한민국" } : { value: "베트남", quote: "제조국: 베트남" },
      netContent: calls === 1 ? printed("750g") : null, innerContents: calls === 1 ? printed("25g × 30개") : null,
      casePack: calls === 1 ? { count: 8, unit: "봉", quote: "1박스 = 8봉" } : null, expiry: calls >= 2 ? { value: date, quote: "소비기한 " + date } : null };
    await route.fulfill({ json: { result }, headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getSupportedConstraints", { configurable: true, value: () => ({ pointsOfInterest: true, zoom: true }) });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async (request: MediaStreamConstraints) => {
      document.documentElement.dataset.scanVideoRequest = JSON.stringify(request.video);
      const opened = performance.now();
      const frame = document.createElement("canvas"); frame.width = 640; frame.height = 600;
      const ctx = frame.getContext("2d")!;
      function draw() {
        ctx.fillStyle = "#434a47"; ctx.fillRect(0, 0, 640, 600);
        ctx.fillStyle = "#ab8a60"; ctx.fillRect(58, 100, 524, 395);
        ctx.fillStyle = "#c5a579"; ctx.fillRect(64, 104, 512, 376);
        ctx.fillStyle = "#b89a73"; ctx.fillRect(293, 104, 62, 376);
        ctx.fillStyle = "#f7f5ea"; ctx.fillRect(116, 173, 405, 221);
        ctx.fillStyle = "#294836"; ctx.font = "bold 37px sans-serif"; ctx.fillText("스캔 검증 채소만두", 143, 247);
        ctx.font = "22px sans-serif"; ctx.fillText("한 봉 750g  ·  25g × 30개", 144, 309);
        ctx.fillText("1박스 = 8봉", 144, 354);
      }
      draw();
      const stream = frame.captureStream(12);
      const track = stream.getVideoTracks()[0]!;
      const settings = { ...track.getSettings(), deviceId: "fixture-rear", zoom: 1, torch: false };
      Object.defineProperties(track, {
        getSettings: { value: () => ({ ...settings }) },
        getCapabilities: { value: () => performance.now() - opened < 600 ? {} : ({ focusMode: ["continuous", "single-shot"], zoom: (request.video as { zoom?: boolean }).zoom ? { min: 1, max: 3, step: 0.1 } : {}, torch: [true, false] }) },
        applyConstraints: { value: async (input: MediaTrackConstraints) => {
          const change = input.advanced?.[0] as { focusMode?: string; zoom?: number; pointsOfInterest?: { x: number; y: number }[] } | undefined;
          if (change?.zoom !== undefined) delete (settings as { pointsOfInterest?: unknown }).pointsOfInterest;
          Object.assign(settings, change);
          if (document.documentElement.dataset.continuousPreview && change?.focusMode === "single-shot") {
            Object.assign(settings, { focusMode: "continuous" });
          }
          document.documentElement.dataset.scanLens = JSON.stringify(change);
        } },
      });
      Object.defineProperty(window, "ImageCapture", { configurable: true, value: class {
        async takePhoto() {
          const high = document.createElement("canvas"); high.width = 1280; high.height = 1200;
          high.getContext("2d")!.drawImage(frame, 0, 0, high.width, high.height);
          return new Promise<Blob | null>(resolve => high.toBlob(resolve, "image/jpeg"));
        }
      } });
      const timer = window.setInterval(() => {
        if (stream.getTracks().every(track => track.readyState === "ended")) { clearInterval(timer); return; }
        draw();
      }, 84);
      return stream;
    } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await expect(camera.getByRole("button", { name: "사진 촬영", exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-scan-lens", /"focusMode":"continuous"/);
  await expect(camera.getByRole("button", { name: "1배 줌", exact: true })).toHaveAttribute("aria-pressed", "true");
  const cameraSettings = camera.getByText("카메라 설정 · 640 × 600", { exact: true });
  await expect(cameraSettings).toBeVisible();
  const oldTrack = await camera.locator("video").evaluateHandle(video => ((video as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]!);
  await cameraSettings.click();
  await expect(camera.getByRole("button", { name: "렌즈 정보 복사" })).toBeVisible();
  await expect(camera.getByText(/영상 640 × 600/)).toBeVisible();
  await camera.getByLabel("미리보기 화질").selectOption("fhd");
  await expect.poll(async () => JSON.parse((await page.locator("html").getAttribute("data-scan-video-request")) ?? "{}")).toMatchObject({
    deviceId: { exact: "fixture-rear" }, width: { ideal: 1920 }, height: { ideal: 1080 },
  });
  expect(await oldTrack.evaluate(track => track.readyState)).toBe("ended");
  await oldTrack.dispose();
  await expect(cameraSettings).toBeVisible();
  const torch = camera.getByRole("button", { name: "손전등", exact: true });
  await torch.click();
  await expect(torch).toHaveAttribute("aria-pressed", "true");
  await camera.getByRole("button", { name: "2배 줌", exact: true }).click();
  await camera.getByRole("button", { name: "누른 곳에 초점 맞추기" }).press("Enter");
  await expect.poll(async () => JSON.parse((await page.locator("html").getAttribute("data-scan-lens")) ?? "{}")).toMatchObject({ torch: true, zoom: 2, focusMode: "single-shot", pointsOfInterest: [{ x: 0.5, y: 0.5 }] });
  await expect(camera.getByText("자동 초점을 요청했어요.")).toBeVisible();
  await expect.poll(async () => JSON.parse((await page.locator("html").getAttribute("data-scan-lens")) ?? "{}")).toMatchObject({ zoom: 2, torch: true, focusMode: "continuous", pointsOfInterest: [{ x: .5, y: .5 }] });
  // A preview can keep reporting continuous AF after it advertises single-shot capability.
  await page.evaluate(() => { document.documentElement.dataset.continuousPreview = "true"; });
  const focusPad = camera.getByRole("button", { name: "누른 곳에 초점 맞추기" });
  const pad = (await focusPad.boundingBox())!;
  await focusPad.click({ position: { x: pad.width * .67, y: pad.height * .55 } });
  const lastLens = async () => JSON.parse((await page.locator("html").getAttribute("data-scan-lens")) ?? "{}");
  await expect.poll(async () => {
    const request = await lastLens();
    return request.focusMode === "continuous" && request.pointsOfInterest?.[0]?.x > .55;
  }).toBe(true);
  const target = (await lastLens()).pointsOfInterest;
  await camera.getByRole("button", { name: "3배 줌", exact: true }).click();
  await expect.poll(lastLens).toMatchObject({ focusMode: "continuous", pointsOfInterest: target, zoom: 3, torch: true });
  await expect(camera.getByRole("button", { name: "3배 줌", exact: true })).toHaveAttribute("aria-pressed", "true");
  await torch.click();
  await expect(torch).toHaveAttribute("aria-pressed", "false");
  await capture(page, info, "scan-camera-mobile");
  async function photograph(bytes: Buffer) {
    const pickerPromise = page.waitForEvent("filechooser");
    await camera.getByRole("button", { name: "기본 카메라로 촬영" }).click();
    await (await pickerPromise).setFiles({ name: "fixture.jpg", mimeType: "image/jpeg", buffer: bytes });
  }
  const shutter = camera.getByRole("button", { name: "사진 촬영", exact: true });
  const box = (await shutter.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(shutter).toHaveAttribute("data-holding", "true");
  await page.mouse.move(box.x - 8, box.y);
  await page.mouse.up();
  await expect(camera).toBeVisible();
  expect(calls).toBe(0);
  await shutter.hover();
  await page.mouse.down();
  try { await expect(camera).toHaveCount(0); } finally { await page.mouse.up(); }
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue(name);
  await expect(review.getByLabel("초기 수량 (필수) (봉)", { exact: true })).toHaveValue("");
  await expect(review.getByLabel("박스 입수 수량", { exact: true })).toHaveValue("");
  expect(submittedWidth).toBe(1280);
  await expect(review.getByLabel("원산지 직접입력")).toHaveValue("대한민국");
  await review.getByLabel("원산지 직접입력").fill("한국");
  await review.getByLabel(/품목명.*필수/).fill(finalName);
  await review.getByRole("button", { name: "다른 면 촬영" }).click();
  await cameraSettings.click();
  await expect(camera.getByLabel("미리보기 화질")).toHaveValue("fhd");
  // Two real EAN-13 symbols. The initial field selection encloses the centre one with its quiet zones.
  const symbols = [
    [76, "10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101"],
    [302, "10101101110100111001100100100010010111001100101010111001011100101110010110011011101001101100101"],
  ] as const;
  const bars = symbols.flatMap(([y, bits]) => [...bits].map((bit, i) => bit === "1"
    ? `<rect x="${265 + i * 4}" y="${y}" width="4" height="94"/>` : "")).join("");
  const twoCodes = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"><rect width="960" height="720" fill="white"/>${bars}</svg>`)).jpeg().toBuffer();
  await photograph(twoCodes);
  // A previous server can return lot fields without a photo comparison or product name.
  await expect(review.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("");
  await review.getByRole("button", { name: "같은 품목 · 후보 확인", exact: true }).click();
  await expect(review.getByLabel("원산지 직접입력")).toHaveValue("한국");
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue(finalName);
  await expect(review.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue(date);
  await review.getByRole("button", { name: "사진 글씨 확대 판독" }).click();
  const region = page.getByRole("dialog", { name: "사진 글씨 확대 판독" });
  await region.getByLabel("촬영 사진").selectOption({ label: "1번 사진" });
  await expect(region.getByLabel("읽을 항목")).toHaveValue("all");
  await region.getByLabel("읽을 항목").selectOption("lot");
  await region.getByRole("button", { name: "범위 좁히기" }).click();
  const image = region.getByRole("button", { name: "판독 영역 위치, 방향키로 이동" });
  const picture = (await image.boundingBox())!;
  await page.mouse.move(picture.x + picture.width * .2, picture.y + picture.height * .3);
  await page.mouse.down();
  await page.mouse.move(picture.x + picture.width * .65, picture.y + picture.height * .65);
  await page.mouse.up();
  await image.press("ArrowRight");
  await region.getByRole("button", { name: "이 영역 읽기" }).click();
  await expect(review.getByText("선택한 영역에서 읽은 값과 표시 원문을 확인해 주세요.")).toBeVisible();
  expect(regionWidth / submittedWidth).toBeCloseTo(.45, 1);
  await expect(review.getByText(/이번 입고 소비·유통기한.*사진 1 · 선택 영역/)).toBeVisible();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue(finalName);
  await expect(review.getByLabel("원산지 직접입력")).toHaveValue("한국");
  await expect(review.getByText(/촬영 사진 2장/)).toBeVisible();
  await review.getByRole("button", { name: "박스 입수 8 확인" }).click();
  await expect(review.getByLabel("박스 수", { exact: true })).toHaveValue("");
  await review.getByRole("button", { name: "사진에서 바코드 선택" }).click();
  const codeRegion = page.getByRole("dialog", { name: "바코드 영역 선택" });
  await codeRegion.getByRole("button", { name: "선택한 바코드 읽기" }).click();
  await expect(codeRegion).toHaveCount(0);
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue(finalName);
  expect(calls).toBe(3);
  async function enterBarcode() {
    await camera.getByRole("button", { name: "번호 입력" }).click();
    await camera.getByLabel("바코드 아래 숫자").fill(barcode);
    await camera.getByRole("button", { name: "조회", exact: true }).click();
  }
  await review.getByLabel("바코드 포장 단위").selectOption("case");
  await review.getByRole("button", { name: "다른 면 촬영" }).click();
  const [foodResponse] = await Promise.all([waitForMutationResponse(page, "searchInventoryFoodProducts"), enterBarcode()]);
  expect(foodResponse.ok()).toBe(true);
  await expect(review.getByLabel("바코드 포장 단위")).toHaveValue("case");
  await expect(review.getByText(/식품안전나라 조회 설정이 필요/)).toBeVisible();
  await review.getByLabel("박스 수", { exact: true }).fill("2");
  await review.getByRole("spinbutton", { name: "낱개", exact: true }).fill("1");
  expect(saves).toBe(0);
  await review.getByText("촬영한 제품 확인").scrollIntoViewIfNeeded();
  await capture(page, info, "scan-review-mobile");
  await submitScanMutation(review, "품목 등록", "saveInventoryProduct");
  const done = page.getByRole("dialog", { name: "품목 등록 완료", exact: true });
  await expect(done.getByText(finalName)).toBeVisible();
  const stored = (await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", finalName).get()).docs[0]!;
  expect(stored.data()).toMatchObject({ origin: "한국", boxPackSize: 8, unitsPerBox: 1, quantityByLocation: { refrigerated: 17 }, photo: null });
  expect((await stored.ref.collection("lots").get()).docs[0]!.get("expiryDate")).toBe(date);
  expect((await db().doc("companies/onnuri/inventoryBarcodes/0" + barcode).get()).data()).toMatchObject({ level: "case", productId: stored.id });
  await done.getByRole("button", { name: "다음 품목 스캔" }).click();
  await enterBarcode();
  await review.getByRole("button", { name: "이 품목 입고하기" }).click();
  const receiveSheet = page.getByRole("dialog", { name: "입고 기록", exact: true });
  await receiveSheet.getByLabel("이번 입고 보관 장소").selectOption("freezer1");
  await receiveSheet.getByLabel("미확인", { exact: true }).check();
  await receiveSheet.getByLabel("박스 수", { exact: true }).fill("1");
  await submitScanMutation(receiveSheet, "입고 기록", "recordInventoryMovement");
  await expect(page.getByRole("dialog", { name: "입고 기록 완료" })).toBeVisible();
  expect((await stored.ref.get()).get("quantityByLocation")).toMatchObject({ refrigerated: 17, freezer1: 8 });
  expect(calls).toBe(3); expect(saves).toBe(1);
  await expect.poll(async () => {
    const rows = await db().collection("companies/onnuri/inventoryRegistrationMetrics").where("mode", "==", "scan").get();
    return rows.docs.some(row => row.get("outcome") === "registered" && row.get("photos") === 2 && row.get("corrected").includes("name"))
      && rows.docs.some(row => row.get("outcome") === "received" && row.get("photos") === 0);
  }).toBe(true);
});

test("AI scan registration reviews the public candidate, manufacturer and a chosen cover photo", async ({ page }) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  const name = "조회 검증 미니전";
  const maker = "조회 검증 제조원";
  const seeded = await call("createInventoryManufacturer", token, { requestId: crypto.randomUUID(), name: maker });
  expect(seeded.status).toBe(200);
  const reportNo = "101001";
  const attempts: Array<{ requestId: string; retryFailed?: boolean }> = [];
  let uploads = 0;
  page.on("request", req => { if (req.method() === "POST" && req.url().endsWith("/uploadInventoryPhoto")) uploads++; });
  await page.route("**/analyzeInventoryProductLabel", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const { requestId, retryFailed } = route.request().postDataJSON().data;
    attempts.push({ requestId, retryFailed });
    if (attempts.length === 1) {
      return route.fulfill({ status: 503, json: { error: { status: "UNAVAILABLE", message: "provider unavailable" } },
        headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
    }
    await route.fulfill({ json: { result: { kind: "single", name: null, visual: { name, clues: "상자에 초승달 모양 만두 그림이 보여요." }, manufacturer: null, origin: null,
      netContent: null, innerContents: null, casePack: null, expiry: null } }, headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.route("**/searchInventoryFoodProducts", async route => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({ json: { result: { status: "ok", more: false, items: [{ name, manufacturer: maker, category: "즉석조리식품", reportNo }] } },
      headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN } });
  });
  await page.getByRole("button", { name: "AI 스캔 등록", exact: true }).click();
  const camera = page.getByRole("dialog", { name: "제품 스캔", exact: true });
  const review = page.getByRole("dialog", { name: "AI 스캔 등록", exact: true });
  await camera.locator('input[type=file]:not([capture])').setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  await review.getByRole("button", { name: "이 사진 판독하기", exact: true }).click();
  await expect(review.getByText("AI 제품 추정 · 사진 1")).toBeVisible();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue("");
  await review.getByRole("button", { name: "이 이름 사용" }).click();
  await expect(review.getByLabel(/품목명.*필수/)).toHaveValue(name);
  expect(attempts).toEqual([{ requestId: expect.any(String), retryFailed: undefined }, { requestId: attempts[0]!.requestId, retryFailed: true }]);
  await review.getByRole("button", { name: "식품안전나라 제품명 조회" }).click();
  await review.getByRole("button", { name: new RegExp(reportNo) }).click();
  await review.getByRole("button", { name: "제조사 " + maker + " 확인" }).click();
  const picker = page.getByRole("dialog", { name: "제조사 선택", exact: true });
  await expect(picker.getByRole("combobox")).toHaveValue(maker);
  await picker.getByRole("option", { name: maker, exact: true }).click();
  await expect(picker).toHaveCount(0);
  await review.getByText(/촬영 사진 1장 · 대표 사진 선택/).click();
  await review.getByRole("button", { name: "1번 사진 확대" }).click();
  const photo = page.getByRole("dialog", { name: "촬영 사진 1", exact: true });
  await expect(photo.getByRole("img", { name: "포장 글자 확인" })).toBeVisible();
  await photo.getByRole("button", { name: "닫기", exact: true }).click();
  await review.getByRole("button", { name: "1번 대표로 선택" }).click();
  await expect(review.getByRole("button", { name: "대표 사진 해제" })).toBeVisible();
  expect(uploads).toBe(0);
  await review.getByLabel("미확인", { exact: true }).last().check();
  await review.getByRole("spinbutton", { name: "초기 수량 (필수) (봉)", exact: true }).fill("1");
  await submitScanMutation(review, "품목 등록", "saveInventoryProduct");
  await expect(page.getByRole("dialog", { name: "품목 등록 완료" })).toBeVisible();
  expect(uploads).toBe(1);
  const saved = (await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", name).get()).docs[0]!;
  expect(saved.get("manufacturer")).toBe(maker);
  expect(saved.get("manufacturerId")).toBeTruthy();
  expect(saved.get("photo.photoId")).toBeTruthy();
});

for (const output of ["WebP", "Safari PNG", "oversized Safari PNG"] as const) {
test(`HEIC product capture converts before authenticated upload (${output})`, async ({ page }) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  const name = `HEIC 변환 검증 ${output}`;
  // Chromium has no native HEIC decoder. Model only that browser capability;
  // keep the real preparation, canvas encoder, auth, callables and storage.
  await page.evaluate(({ jpeg, output }) => {
    const nativeDecode = window.createImageBitmap.bind(window);
    window.createImageBitmap = (async (source: ImageBitmapSource, options?: ImageBitmapOptions) => {
      if (source instanceof Blob && source.type === "image/heic") {
        const bytes = Uint8Array.from(atob(jpeg), (char) => char.charCodeAt(0));
        return nativeDecode(new Blob([bytes], { type: "image/jpeg" }), options);
      }
      return nativeDecode(source, options);
    }) as typeof createImageBitmap;
    if (output !== "WebP") {
      const nativeEncode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        return nativeEncode.call(this, (blob) => callback(blob && type === "image/webp" && output === "oversized Safari PNG"
          ? new Blob([blob, new Uint8Array(10 * 1024 * 1024)], { type: "image/png" }) : blob), type === "image/webp" ? "image/png" : type, quality);
      };
    }
  }, { jpeg: firstPhoto.toString("base64"), output });
  const uploads: Array<{ contentType: string; fileBase64: string }> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/uploadInventoryPhoto")) uploads.push(request.postDataJSON().data);
  });
  await page.getByRole("button", { name: "직접 입력", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "새 품목 등록", exact: true });
  await editor.getByLabel(/품목명/).fill(name);
  await editor.getByRole("spinbutton", { name: "초기 수량 (필수) (봉)", exact: true }).fill("1");
  await editor.getByLabel("첫 유통기한 날짜", { exact: true }).fill(expiryAfter(30));
  const bytes = Buffer.alloc(20);
  bytes.writeUInt32BE(bytes.length, 0); bytes.write("ftypmif1", 4); bytes.write("heic", 16);
  await editor.getByLabel("제품 사진 직접 촬영").setInputFiles({ name: "camera.heic", mimeType: "image/heic", buffer: bytes });
  const preview = editor.getByRole("img", { name: "저장할 제품 사진 미리보기" });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(uploads).toHaveLength(0);
  await submitMutation(page, editor, "품목 등록", "saveInventoryProduct");
  expect(uploads).toHaveLength(1);
  const contentType = output === "WebP" ? "image/webp" : output === "Safari PNG" ? "image/png" : "image/jpeg";
  expect(uploads[0]!.contentType).toBe(contentType);
  const uploaded = Buffer.from(uploads[0]!.fileBase64, "base64");
  expect((await sharp(uploaded).metadata()).format).toBe(contentType.slice(6) === "jpeg" ? "jpeg" : contentType.slice(6));
  expect(uploaded.length).toBeLessThanOrEqual(10 * 1024 * 1024);
  const saved = await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", name).get();
  expect(saved.size).toBe(1);
  const stored = saved.docs[0]!.data() as InventoryProduct;
  expect(stored.photo?.photoId).toBeTruthy();
  const photo = await call("getInventoryPhoto", token, { productId: stored.productId, photoId: stored.photo!.photoId, variant: "preview" });
  expect(photo.status).toBe(200);
  expect(photo.body.result).toMatchObject({ contentType: "image/webp" });
  await expect(page.getByRole("dialog", { name, exact: true }).getByRole("img", { name: `${name} 제품 사진` })).toBeVisible({ timeout: 30_000 });
});
}

test.describe("registered product and access controls", () => {
test.describe.configure({ mode: "serial" });

test("PIN user registers a photographed product, receives/counts/issues stock, and replaces/removes its private photo", async ({ page }, info) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  let listOptions = await openListOptions(page);
  await expect(listOptions.getByRole("switch", { name: "재고조사 모드", exact: true })).not.toBeChecked();
  await closeListOptions(listOptions);
  let manufacturerListRequests = 0;
  page.on("request", (request) => { if (new URL(request.url()).pathname.endsWith("/listInventoryManufacturers")) manufacturerListRequests += 1; });
  await page.getByRole("button", { name: "직접 입력", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "새 품목 등록", exact: true });
  await editor.getByLabel(/품목명/).fill(productName);
  await editor.getByRole("button", { name: "제조사 선택하기", exact: true }).click();
  let manufacturerPicker = page.getByRole("dialog", { name: "제조사 선택", exact: true });
  const manufacturerSearch = manufacturerPicker.getByRole("combobox", { name: "제조사 검색", exact: true });
  await expect(manufacturerSearch).toBeVisible();
  await expect(manufacturerPicker.getByRole("button", { name: / 관리$/ })).toHaveCount(0);
  await expect(manufacturerSearch).not.toBeFocused();
  await expect.poll(() => manufacturerListRequests).toBe(1);
  await manufacturerSearch.fill("테스트 제조사");
  await expect.poll(() => manufacturerListRequests).toBe(1);
  // Measure the settled touch target, not a fractional translated animation frame.
  await manufacturerPicker.locator(".bottom-sheet").evaluate(async (sheet) => {
    await Promise.all(sheet.getAnimations().map((animation) => animation.finished));
  });
  const pickerGeometry = await manufacturerPicker.evaluate((dialog) => ({ scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth,
    targets: Array.from(dialog.querySelectorAll("button, input"), (element) => element.getBoundingClientRect().height) }));
  expect(pickerGeometry.scrollWidth).toBeLessThanOrEqual(pickerGeometry.clientWidth);
  expect(pickerGeometry.targets.every((height) => height >= 44), `manufacturer targets: ${JSON.stringify(pickerGeometry.targets)}`).toBe(true);
  await manufacturerPicker.getByRole("button", { name: /테스트 제조사.*새 제조사로 추가/ }).click();
  const addManufacturer = page.getByRole("dialog", { name: "새 제조사 추가", exact: true });
  const manufacturerName = addManufacturer.getByLabel("제조사명", { exact: true });
  await expect(manufacturerName).toBeFocused();
  await expect(manufacturerName).toHaveValue("테스트 제조사");
  const createResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/createInventoryManufacturer"));
  await addManufacturer.getByRole("button", { name: "추가 후 선택", exact: true }).click();
  expect((await createResponse).ok()).toBe(true);
  await expect(addManufacturer).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "테스트 제조사", exact: true })).toBeVisible();
  const originChoices = editor.getByRole("group", { name: "원산지", exact: true });
  const unitChoices = editor.getByRole("group", { name: "기준 단위 (필수)", exact: true });
  await expect(originChoices.getByRole("radio")).toHaveCount(4);
  await expect(unitChoices.getByRole("radio")).toHaveCount(5);
  await expect(unitChoices.getByRole("radio", { name: "봉", exact: true })).toBeChecked();
  await expect(unitChoices.getByRole("radio", { name: "낱개", exact: true })).toBeVisible();
  await expect(unitChoices.getByRole("radio", { name: "팩", exact: true })).toBeVisible();
  const bottleUnit = unitChoices.getByRole("radio", { name: "병", exact: true });
  const customUnit = unitChoices.getByRole("radio", { name: "직접입력", exact: true });
  await expect(bottleUnit).toBeVisible();
  await expect(customUnit).toBeVisible();
  const unitLayout = await Promise.all([bottleUnit, customUnit].map((radio) => radio.evaluate((input) => input.closest("label")!.getBoundingClientRect().toJSON())));
  expect(Math.abs(unitLayout[0]!.top - unitLayout[1]!.top)).toBeLessThanOrEqual(1);
  expect(unitLayout[1]!.width).toBeGreaterThanOrEqual(unitLayout[0]!.width * 1.9);
  await originChoices.getByRole("radio", { name: "직접입력", exact: true }).check();
  const customOrigin = editor.getByLabel("원산지 직접입력", { exact: true });
  await expect(customOrigin).toBeFocused();
  await customOrigin.fill("대한민국");
  await originChoices.getByRole("radio", { name: "국내산", exact: true }).check();
  await expect(customOrigin).toHaveCount(0);
  await expect(editor.getByLabel("원산지 직접입력", { exact: true })).toHaveCount(0);
  await unitChoices.getByRole("radio", { name: "낱개", exact: true }).check();
  await unitChoices.getByRole("radio", { name: "봉", exact: true }).check();
  await expect(unitChoices.getByRole("radio", { name: "봉", exact: true })).toBeFocused();
  await editor.getByRole("button", { name: "규격 선택하기", exact: true }).click();
  const specificationPicker = page.getByRole("dialog", { name: "규격 선택", exact: true });
  await expect(specificationPicker.getByRole("textbox")).toHaveCount(0);
  await expect(specificationPicker.getByRole("radio")).toHaveCount(11);
  const pickerTargets = await specificationPicker.getByRole("radio").evaluateAll((radios) => radios.map((radio) => radio.closest("label")!.getBoundingClientRect().height));
  expect(pickerTargets.every((height) => height >= 44)).toBe(true);
  await specificationPicker.getByRole("radio", { name: "1000g", exact: true }).click();
  await expect(specificationPicker).toHaveCount(0);
  const specificationTrigger = editor.getByRole("button", { name: "규격 · 1000g", exact: true });
  await specificationTrigger.click(); await page.goBack();
  await expect(specificationPicker).toHaveCount(0); await expect(specificationTrigger).toBeVisible();
  const choiceGeometry = await editor.getByRole("radio").evaluateAll((radios) => radios.map((radio) => {
    const box = radio.closest("label")!.getBoundingClientRect(); return { height: box.height, left: box.left, right: box.right };
  }));
  expect(choiceGeometry.every(({ height, left, right }) => height >= 44 && left >= 0 && right <= 360)).toBe(true);
  expect(await editor.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  await expect(editor.getByLabel(/한 박스에 몇/)).toHaveCount(0);
  await editor.getByRole("spinbutton", { name: "초기 수량 (필수) (봉)", exact: true }).fill("1");
  const firstExpiry = expiryAfter(100);
  await editor.getByLabel("첫 유통기한 날짜", { exact: true }).fill("20280229");
  await expect(editor.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("2028-02-29");
  await editor.getByRole("button", { name: /^첫 유통기한 날짜 달력 열기/ }).click();
  const calendar = page.getByRole("dialog", { name: "첫 유통기한 날짜 선택", exact: true });
  await expect(calendar.getByRole("grid")).toBeVisible();
  await calendar.getByRole("button", { name: "2028년 2월 28일", exact: true }).click();
  await expect(calendar).toHaveCount(0);
  await expect(editor.getByLabel("첫 유통기한 날짜", { exact: true })).toHaveValue("2028-02-28");
  await editor.getByRole("button", { name: /^첫 유통기한 날짜 달력 열기/ }).click();
  await page.goBack(); await expect(calendar).toHaveCount(0); await expect(editor).toBeVisible();
  await editor.getByLabel("첫 유통기한 날짜", { exact: true }).fill(firstExpiry);
  await expect(editor.getByLabel("제품 사진 직접 촬영")).toHaveAttribute("capture", "environment");
  await expect(editor.locator('input[type="file"]')).toHaveCount(1);
  await expect(editor.getByRole("button", { name: /앨범|파일에서 선택/ })).toHaveCount(0);
  await editor.getByLabel("제품 사진 직접 촬영").setInputFiles({ name: "inventory-demo.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  await expect(editor.getByRole("img", { name: "저장할 제품 사진 미리보기" })).toBeVisible();
  await capture(page, info, "new-product-360");
  await page.setViewportSize({ width: 768, height: 900 });
  await capture(page, info, "new-product-768");
  await page.setViewportSize({ width: 360, height: 800 });
  await submitMutation(page, editor, "품목 등록", "saveInventoryProduct");
  let detail = page.getByRole("dialog", { name: productName, exact: true });
  await expect(detail.getByRole("img", { name: `${productName} 제품 사진` })).toBeVisible({ timeout: 30_000 });
  const photoButton = detail.getByRole("button", { name: `${productName} 제품 사진 크게 보기`, exact: true });
  const photoHint = photoButton.locator("span");
  await expect(photoHint).toBeVisible();
  const hintGeometry = await photoButton.evaluate((button) => {
    const hint = button.querySelector("span")!;
    return { button: button.getBoundingClientRect().toJSON(), hint: hint.getBoundingClientRect().toJSON(), position: getComputedStyle(hint).position };
  });
  expect(hintGeometry.position).toBe("absolute");
  expect(hintGeometry.hint.right).toBeLessThanOrEqual(hintGeometry.button.right);
  expect(hintGeometry.hint.bottom).toBeLessThanOrEqual(hintGeometry.button.bottom);
  expect(hintGeometry.hint.left).toBeGreaterThan(hintGeometry.button.left + hintGeometry.button.width / 2);
  expect(hintGeometry.hint.top).toBeGreaterThan(hintGeometry.button.top + hintGeometry.button.height / 2);
  await verifyDetailActions(detail);
  await expect(detail.getByRole("button", { name: "수량 일치 확인", exact: true })).toBeDisabled();
  await expect(detail.getByText("실사 모드에서 사용", { exact: true })).toBeVisible();
  await expect(detail.getByRole("group", { name: "상세 보관 장소", exact: true })).toHaveCount(0);
  await expect(detail.getByRole("combobox", { name: "상세 보관 장소", exact: true })).toHaveCount(0);
  await photoButton.click();
  const photoViewer = page.getByRole("dialog", { name: `${productName} 제품 사진`, exact: true });
  await expect(photoViewer.getByRole("region", { name: "제품 사진 보기", exact: true })).toBeVisible();
  await photoViewer.getByRole("button", { name: "원본 크기", exact: true }).click();
  await expect(photoViewer.getByLabel("사진 배율", { exact: true })).toHaveText("100%");
  await expect(photoViewer.getByRole("button", { name: "화면 맞춤", exact: true })).toBeEnabled();
  await capture(page, info, "inventory-photo-viewer-360");
  await page.goBack(); await expect(photoViewer).toHaveCount(0); await expect(detail).toBeVisible();
  const products = await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", productName).get();
  expect(products.size).toBe(1); productId = products.docs[0]!.id;
  firstPhotoId = (await storedProduct()).photo!.photoId;
  expect((await storedProduct()).quantityByLocation.refrigerated).toBe(1);
  expect(await storedProduct()).toMatchObject({ manufacturer: "테스트 제조사", manufacturerId: expect.any(String) });
  await expect(detail.getByText("D-100", { exact: true })).toHaveAttribute("data-urgent", "true");
  await capture(page, info, "product-detail-360");
  await page.setViewportSize({ width: 768, height: 900 });
  await capture(page, info, "product-detail-768");
  await page.setViewportSize({ width: 360, height: 800 });
  expect((await call("getInventoryPhoto", token, { productId, photoId: firstPhotoId, variant: "preview" })).cache).toContain("no-store");
  await detail.getByRole("button", { name: "닫기", exact: true }).click();
  listOptions = await openListOptions(page);
  const urgentToggle = listOptions.getByRole("checkbox", { name: /임박 상품만/ });
  await expect(urgentToggle).toHaveAccessibleName("임박 상품만 보기 100일 이내 · 기한 지난 품목 포함");
  await urgentToggle.check();
  await closeListOptions(listOptions);
  await expect(page.getByText("임박·기한 경과만 표시", { exact: true })).toBeVisible();
  const registeredCard = page.getByRole("button", { name: new RegExp(`${productName}, .*상세 보기`) });
  await expect(registeredCard).toBeVisible();
  await expect(registeredCard.getByText(/유통기한별 수량/)).toHaveCount(0);
  await expect(registeredCard.locator('img, [data-inventory-photo]')).toHaveCount(0);
  await captureInventoryList(page, info, "inventory-d100-filter-360");
  listOptions = await openListOptions(page);
  await listOptions.getByRole("checkbox", { name: /임박 상품만/ }).uncheck();
  await closeListOptions(listOptions);
  detail = await openProduct(page);

  await detail.getByRole("button", { name: "입고", exact: true }).click();
  const receiving = page.getByRole("dialog", { name: "입고 기록", exact: true });
  await receiving.locator("summary").filter({ hasText: "추가 구분명 (선택)" }).click();
  await receiving.getByLabel("재고 구분명", { exact: true }).fill("첫 입고");
  const expiry = expiryAfter(5);
  await receiving.getByLabel("유통기한 날짜", { exact: true }).fill(expiry);
  await receiving.getByRole("spinbutton", { name: "입고 수량 (봉)", exact: true }).fill("18");
  await expect(receiving.getByLabel("박스", { exact: true })).toHaveCount(0);
  await capture(page, info, "receive-360");
  await submitMutation(page, receiving, "입고 기록", "recordInventoryMovement");
  await expect.poll(async () => (await storedProduct()).quantityByLocation.refrigerated).toBe(19);
  await detail.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(registeredCard.getByText(/유통기한별 수량/)).toHaveText("유통기한별 수량 2");
  listOptions = await openListOptions(page);
  await listOptions.getByRole("switch", { name: "재고조사 모드", exact: true }).check();
  await closeListOptions(listOptions);
  detail = await openProduct(page);
  await detail.getByRole("button", { name: "수량 일치 확인", exact: true }).click();
  const count = page.getByRole("dialog", { name: "실물 수량 확인", exact: true });
  await expectReadOnlyCount(count, 2);
  await capture(page, info, "count-360");
  await page.setViewportSize({ width: 768, height: 900 });
  await capture(page, info, "count-768");
  await page.setViewportSize({ width: 360, height: 800 });
  await submitMutation(page, count, "수량 일치 · 실사 완료", "recordInventoryCount");
  // Successful count continues or returns to the list; reopen for the remaining
  // independent stock/lot/history assertions in this broad scenario.
  if (await page.getByRole("dialog").count()) await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();
  detail = await openProduct(page);
  await expect(detail.getByText("이번 주 확인", { exact: true })).toBeVisible();
  await expect.poll(async () => (await storedProduct()).lastCountByLocation.refrigerated?.changed).toBe(false);
  await expect(page.locator('article[data-count-state="done"]').filter({ hasText: productName })).toHaveAttribute("data-count-indicator", "done");

  await detail.getByRole("button", { name: "출고", exact: true }).click();
  const issue = page.getByRole("dialog", { name: "출고 기록", exact: true });
  await issue.getByRole("combobox", { name: "유통기한 선택", exact: true }).selectOption({ label: `${expiry.replaceAll("-", ".")} · 18 봉 · 첫 입고` });
  await issue.getByRole("spinbutton", { name: "출고 수량 (봉)", exact: true }).fill("4");
  await submitMutation(page, issue, "출고 기록", "recordInventoryMovement");
  await expect.poll(async () => (await storedProduct()).quantityByLocation.refrigerated).toBe(15);
  await expect(detail.getByText("이번 주 확인", { exact: true })).toBeVisible();
  const lotsAfterIssue = await db().collection(`${INVENTORY_PRODUCT_PATH}/${productId}/lots`).get();
  expect(lotsAfterIssue.docs.find((lot) => lot.get("expiryDate") === firstExpiry)?.get("quantity")).toBe(1);
  expect(lotsAfterIssue.docs.find((lot) => lot.get("expiryDate") === expiry)?.get("quantity")).toBe(14);

  await expect(detail.getByRole("button", { name: "보관 장소 이동", exact: true })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "계산기", exact: true })).toHaveCount(0);
  await detail.getByRole("button", { name: "조정", exact: true }).click();
  const adjustment = page.getByRole("dialog", { name: "수량 조정", exact: true });
  await adjustment.getByRole("combobox", { name: "유통기한 선택", exact: true }).selectOption({ label: `${expiry.replaceAll("-", ".")} · 14 봉 · 첫 입고` });
  await adjustment.getByRole("spinbutton", { name: "조정 후 최종 수량 (봉)", exact: true }).fill("11");
  await expect(adjustment.getByRole("textbox", { name: /사유|메모/ })).toHaveCount(0);
  await capture(page, info, "adjustment-360");
  const adjusted = await submitMutation(page, adjustment, "수량 조정", "recordInventoryMovement");
  expect(adjusted.input.reason).toBe("");
  await expect.poll(async () => (await storedProduct()).quantityByLocation).toMatchObject({ refrigerated: 12, sample: 0 });

  await detail.getByRole("button", { name: `${firstExpiry.replaceAll("-", ".")} 유통기한 수정`, exact: true }).click();
  const lotEditor = page.getByRole("dialog", { name: "유통기한 수정", exact: true });
  await expect(lotEditor.getByRole("radio")).toHaveCount(2);
  await expect(lotEditor.getByRole("radio", { name: "날짜 입력", exact: true })).toBeChecked();
  await expect(lotEditor.getByRole("radio", { name: "미확인", exact: true })).not.toBeChecked();
  await expect(lotEditor.getByRole("combobox", { name: "유통기한 상태", exact: true })).toHaveCount(0);
  await expect(lotEditor.getByRole("textbox", { name: /수정 사유/ })).toHaveCount(0);
  const changedExpiry = expiryAfter(101);
  await lotEditor.getByLabel("유통기한 날짜", { exact: true }).fill(changedExpiry);
  for (const name of ["출고", "입고", "조정"]) await expect(lotEditor.getByRole("button", { name, exact: true })).toBeDisabled();
  await submitMutation(page, lotEditor, "변경 저장", "updateInventoryLot");
  await expect.poll(async () => (await storedProduct()).quantityByLocation.refrigerated).toBe(12);
  const dateAudit = await db().collection("auditLogs").where("targetId", "==", productId).where("eventType", "==", "INVENTORY_LOT_UPDATE").get();
  expect(dateAudit.size).toBe(1);
  expect(dateAudit.docs[0]!.get("changeReason")).toBeNull();
  expect(dateAudit.docs[0]!.get("inventoryLotChange.after.expiryDate")).toBe(changedExpiry);

  // A saved date is reused by all three lot-specific actions, never silently
  // switched to the first/earliest lot. Back keeps the detail underneath.
  for (const [button, title] of [["출고", "출고 기록"], ["입고", "입고 기록"], ["조정", "수량 조정"]] as const) {
    await detail.getByRole("button", { name: `${changedExpiry.replaceAll("-", ".")} 유통기한 수정`, exact: true }).click();
    await lotEditor.getByRole("button", { name: button, exact: true }).click();
    const movement = page.getByRole("dialog", { name: title, exact: true });
    await expect(movement.getByRole("combobox", { name: "유통기한 선택", exact: true })).toHaveCount(0);
    await expect(movement.getByText(changedExpiry.replaceAll("-", "."), { exact: true })).toBeVisible();
    if (button === "조정") await expect(movement.getByRole("spinbutton", { name: "조정 후 최종 수량 (봉)", exact: true })).toHaveValue("1");
    await page.goBack(); await expect(movement).toHaveCount(0); await expect(detail).toBeVisible();
  }
  await (await openMore(page, detail)).getByRole("button", { name: "입출고·실사 이력", exact: true }).click();
  const historyDialog = page.getByRole("dialog", { name: "입출고·실사 기록", exact: true });
  await expect(historyDialog.getByText("실사 · 수량 일치", { exact: true })).toBeVisible();
  await capture(page, info, "inventory-history-360");
  await page.goBack();
  await expect(historyDialog).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "입고", exact: true })).toBeVisible();

  await detail.getByRole("button", { name: "품목 정보 수정", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "품목 정보 수정", exact: true });
  const lockedUnits = edit.getByRole("group", { name: "기준 단위 (필수)", exact: true }).getByRole("radio");
  await expect(lockedUnits).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) await expect(lockedUnits.nth(index)).toBeDisabled();
  await expect(edit.locator('input[type="file"]')).toHaveCount(1);
  await edit.getByLabel("제품 사진 직접 촬영").setInputFiles({ name: "inventory-demo-replacement.jpg", mimeType: "image/jpeg", buffer: replacementPhoto });
  await expect(edit.getByRole("img", { name: "저장할 제품 사진 미리보기" })).toBeVisible();
  await submitMutation(page, edit, "변경 저장", "saveInventoryProduct");
  await expect.poll(async () => (await storedProduct()).photo?.photoId).not.toBe(firstPhotoId);
  expect(await storedProduct()).toMatchObject({ manufacturer: "테스트 제조사", manufacturerId: expect.any(String) });
  await expect(detail.getByRole("img", { name: `${productName} 제품 사진` })).toBeVisible();
  expect((await call("getInventoryPhoto", token, { productId, photoId: firstPhotoId, variant: "preview" })).body.error?.status).toBe("NOT_FOUND");
  expect((await db().doc(`inventoryPhotoUploads/${firstPhotoId}`).get()).get("state")).toBe("retired");
  await capture(page, info, "product-replaced-photo-360");
  await detail.getByRole("button", { name: "품목 정보 수정", exact: true }).click();
  await edit.getByRole("button", { name: "사진 제거", exact: true }).click();
  await edit.getByRole("button", { name: "테스트 제조사", exact: true }).click();
  manufacturerPicker = page.getByRole("dialog", { name: "제조사 선택", exact: true });
  await expect(manufacturerPicker.getByText("최근 사용", { exact: true })).toBeVisible();
  await manufacturerPicker.getByRole("option", { name: "제조사 없음", exact: true }).click();
  await submitMutation(page, edit, "변경 저장", "saveInventoryProduct");
  await expect.poll(async () => (await storedProduct()).photo).toBeNull();
  await expect.poll(async () => (await storedProduct()).manufacturer).toBe("");
  expect(await storedProduct()).not.toHaveProperty("manufacturerId");
  await expect(detail.getByRole("img")).toHaveCount(0);
  await detail.getByRole("button", { name: "닫기", exact: true }).click();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await captureInventoryList(page, info, `inventory-list-${width}`);
  }
  const events = await db().collection(`${INVENTORY_PRODUCT_PATH}/${productId}/events`).get();
  expect(events.docs.map((entry) => entry.get("kind")).sort()).toEqual(["adjust", "count_match", "issue", "lot_update", "receive", "receive"]);
  const persisted = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, state: history.state, url: location.href }));
  expect(persisted).not.toContain(productName);
  expect(persisted).not.toContain(firstPhotoId);
});

test("viewer uses the same PIN UI but all stock/photo/admin writes are denied by real callables", async ({ page }, info) => {
  const token = await login(page, PHASE3_TEST_PINS.salesB);
  await expect(page.getByText(/개 품목 · 읽기 전용/)).toBeVisible();
  await expect(page.getByRole("button", { name: "직접 입력", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "AI 스캔 등록", exact: true })).toHaveCount(0);
  const options = await openListOptions(page);
  await expect(options.getByRole("button", { name: /앱 설정/ })).toBeVisible();
  await expect(options.getByRole("switch", { name: "재고조사 모드" })).toHaveCount(0);
  await options.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(options).toHaveCount(0);
  await page.getByRole("button", { name: new RegExp(`${productName}, .*상세 보기`) }).click();
  const detail = page.getByRole("dialog", { name: productName, exact: true });
  await expect(detail.getByRole("button", { name: "더보기", exact: true })).toBeVisible();
  for (const name of ["입고", "출고", "품목 정보 수정", "수량 일치 확인", "품목 삭제"]) await expect(detail.getByRole("button", { name, exact: true })).toHaveCount(0);
  await capture(page, info, "viewer-detail-360");
  const more = await openMore(page, detail);
  for (const name of ["비활성화", "품목 삭제"]) await expect(more.getByRole("button", { name, exact: true })).toHaveCount(0);
  await more.getByRole("button", { name: "입출고·실사 이력", exact: true }).click();
  const history = page.getByRole("dialog", { name: "입출고·실사 기록", exact: true });
  await expect(history).toBeVisible(); await page.goBack(); await expect(history).toHaveCount(0); await expect(detail).toBeVisible();
  const before = await storedProduct();
  for (const name of ["analyzeInventoryProductLabel", "lookupInventoryBarcode", "bindInventoryProductBarcode", "searchInventoryFoodProducts", "recordInventoryRegistrationOutcome", "saveInventoryProduct", "recordInventoryMovement", "recordInventoryCount", "updateInventoryLot", "uploadInventoryPhoto", "setInventoryProductStatus", "deleteInventoryProduct", "updateInventorySettings"]) {
    expect((await call(name, token, {})).body.error?.status, name).toBe("PERMISSION_DENIED");
  }
  expect(await storedProduct()).toEqual(before);
  expect((await call("getInventoryProduct", null, { productId })).body.error?.status).toBe("UNAUTHENTICATED");
});

test("staff cannot change admin settings and revoked PIN sessions cannot read private inventory", async ({ page }) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  expect((await call("updateInventorySettings", token, {})).body.error?.status).toBe("PERMISSION_DENIED");
  await openProduct(page);
  await db().doc("authz/uid-delivery").update({ sessionVersion: 2 });
  try {
    await expect(page.getByRole("heading", { name: /다시 로그인이 필요합니다/ })).toBeVisible();
    expect((await call("getInventoryProduct", token, { productId })).body.error?.status).toBe("FAILED_PRECONDITION");
    await expect(page.getByRole("dialog", { name: productName })).toHaveCount(0);
  } finally {
    await db().doc("authz/uid-delivery").update({ sessionVersion: 1 });
  }
  // Merely assigning an admin role to a PIN/custom token does not satisfy the
  // production Google-identity requirement. This is an emulator auth token.
  const auth = getAuth(control());
  const unsigned = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const customToken = `${unsigned({ alg: "none", typ: "JWT" })}.${unsigned({ iss: "owner", sub: "owner", aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit", iat: now, exp: now + 3600, uid: "uid-admin", claims: (await auth.getUser("uid-admin")).customClaims })}.`;
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo-api-key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: customToken, returnSecureToken: true }) });
  const payload = await response.json() as { idToken: string };
  expect((await call("updateInventorySettings", `Bearer ${payload.idToken}`, { requestId: randomUUID(), expectedRevision: 0, weekday: 5, urgentDays: 7 })).body.error?.status).toBe("PERMISSION_DENIED");
});
});

test("a staff member deactivates, reactivates and deletes stock with history while preserving an administrator audit trail", async ({ page }, info) => {
  const token = await login(page, PHASE3_TEST_PINS.delivery);
  const name = "직원 상태변경 검증 품목";
  await page.getByRole("button", { name: "직접 입력", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "새 품목 등록", exact: true });
  await editor.getByLabel(/품목명/).fill(name);
  await editor.getByRole("spinbutton", { name: "초기 수량 (필수) (봉)", exact: true }).fill("20");
  await editor.getByLabel("첫 유통기한 날짜", { exact: true }).fill(expiryAfter(30));
  await submitMutation(page, editor, "품목 등록", "saveInventoryProduct");
  const detail = page.getByRole("dialog", { name, exact: true });
  const more = await openMore(page, detail);
  await expect(more.getByRole("button", { name: "비활성화", exact: true })).toBeEnabled();
  await expect(more.getByRole("button", { name: "품목 삭제", exact: true })).toBeEnabled();
  const records = await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", name).get();
  expect(records.size).toBe(1);
  const ref = records.docs[0]!.ref;
  await more.getByRole("button", { name: "비활성화", exact: true }).click();
  const status = page.getByRole("dialog", { name: "품목 비활성화", exact: true });
  await status.getByRole("textbox", { name: "처리 사유", exact: true }).fill("잠시 보관");
  await submitMutation(page, status, "품목 비활성화", "setInventoryProductStatus");
  await expect((await openMore(page, detail)).getByRole("button", { name: "다시 활성화", exact: true })).toBeEnabled();
  await page.goBack(); await expect(more).toHaveCount(0);
  expect((await ref.get()).get("quantityByLocation.refrigerated")).toBe(20);
  await detail.getByRole("button", { name: "닫기", exact: true }).click();
  const card = page.getByRole("button", { name: new RegExp(`${name}, .*상세 보기`) });
  await expect(card).toHaveCount(0);
  const listOptions = await openListOptions(page);
  await listOptions.getByRole("checkbox", { name: "비활성 품목 보기", exact: true }).check();
  await closeListOptions(listOptions);
  await expect(card).toBeVisible(); await card.click();
  await (await openMore(page, detail)).getByRole("button", { name: "다시 활성화", exact: true }).click();
  const reactivate = page.getByRole("dialog", { name: "품목 다시 활성화", exact: true });
  await submitMutation(page, reactivate, "품목 다시 활성화", "setInventoryProductStatus");
  await expect(detail.getByRole("button", { name: "입고", exact: true })).toBeEnabled();
  await (await openMore(page, detail)).getByRole("button", { name: "품목 삭제", exact: true }).click();
  const deletion = page.getByRole("dialog", { name: "품목 삭제", exact: true });
  await deletion.getByRole("textbox", { name: "처리 사유 (필수)", exact: true }).fill("중복 품목 정리");
  await capture(page, info, "staff-delete-confirmation-360");
  await submitMutation(page, deletion, "품목 삭제", "deleteInventoryProduct");
  await expect(detail).toHaveCount(0); await expect(card).toHaveCount(0);
  const saved = (await ref.get()).data()!;
  expect(saved.status).toBe("deleted"); expect(saved.hasHistory).toBe(true); expect(saved.quantityByLocation.refrigerated).toBe(20);
  expect((await ref.collection("lots").get()).docs[0]!.get("quantity")).toBe(20);
  expect((await ref.collection("events").get()).size).toBe(1);
  const audits = await db().collection("auditLogs").where("targetId", "==", ref.id).get();
  const deleted = audits.docs.filter((log) => log.get("eventType") === "INVENTORY_PRODUCT_DELETED");
  expect(deleted).toHaveLength(1);
  expect(deleted[0]!.get("actorEmployeeId")).toBe("EMP-DELIVERY");
  expect(deleted[0]!.get("inventoryStatusChange.productName")).toBe(name);
  expect(deleted[0]!.get("inventoryStatusChange.before.quantityByLocation.refrigerated")).toBe(20);
  expect(deleted[0]!.get("inventoryStatusChange.after.status")).toBe("deleted");
  expect((await call("getInventoryProduct", token, { productId: ref.id })).body.error?.status).toBe("NOT_FOUND");
  await expect(page.getByRole("status").filter({ hasText: "재고 정보를 저장했어요." })).toHaveCount(0, { timeout: 6_000 });
});

test("an offline registration draft stays in memory and saves only after an explicit retry online", async ({ page, context }, info) => {
  await login(page, PHASE3_TEST_PINS.salesA);
  const draftName = "연결 복구 검증 두부";
  const note = "연결이 끊겨도 유지할 입력";
  let saveRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/saveInventoryProduct")) saveRequests += 1;
  });
  await page.getByRole("button", { name: "직접 입력", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "새 품목 등록", exact: true });
  await editor.getByLabel(/품목명/).fill(draftName);
  await editor.getByRole("spinbutton", { name: "초기 수량 (필수) (봉)", exact: true }).fill("1");
  const expiryChoices = editor.getByRole("group", { name: "유통기한 상태", exact: true });
  await expiryChoices.getByRole("radio", { name: "미확인", exact: true }).check();
  await expect(expiryChoices.getByRole("radio")).toHaveCount(2);
  await editor.locator("summary").filter({ hasText: "참고 메모 (선택)" }).click();
  const memo = editor.getByRole("textbox", { name: "메모", exact: true });
  await memo.fill(note);
  await editor.getByLabel("제품 사진 직접 촬영").setInputFiles({ name: "offline-draft.jpg", mimeType: "image/jpeg", buffer: firstPhoto });
  await expect(editor.getByRole("img", { name: "저장할 제품 사진 미리보기" })).toBeVisible();
  await captureOfflineAccessibility(page, info, "before-offline-accessibility");
  try {
    await context.setOffline(true);
    await expect(editor.getByRole("alert")).toContainText("이 창의 입력은 유지되며");
    await expect(editor.getByRole("button", { name: "품목 등록", exact: true })).toBeDisabled();
    await expect(editor.getByLabel(/품목명/)).toHaveValue(draftName);
    await expect(editor).toHaveAccessibleName("새 품목 등록");
    await expect(memo).toHaveAccessibleName("메모");
    await captureOfflineAccessibility(page, info, "during-offline-accessibility");
    // React mirrors a controlled textarea value into its text content. A raw
    // wrapping-label text match includes that content; its accessible name does not.
    try { await memo.fill(`${note} · 추가 메모`); }
    catch (error) { await captureOfflineAccessibility(page, info, "failed-offline-accessibility"); throw error; }
    await expect(editor.getByRole("img", { name: "저장할 제품 사진 미리보기" })).toBeVisible();
    await capture(page, info, "offline-draft-360");
    expect(saveRequests).toBe(0);
    expect((await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", draftName).get()).empty).toBe(true);

    // Reconnection refreshes live inventory, but must neither dismiss the draft
    // nor submit an offline command automatically behind the employee's back.
    const refreshed = page.waitForResponse((response) => response.request().method() === "POST"
      && new URL(response.url()).pathname.endsWith("/listInventoryProducts"), { timeout: 60_000 });
    await context.setOffline(false);
    expect((await refreshed).ok()).toBe(true);
    await expect(editor.getByRole("button", { name: "품목 등록", exact: true })).toBeEnabled();
    await expect(editor.getByLabel(/품목명/)).toHaveValue(draftName);
    await expect(memo).toHaveValue(`${note} · 추가 메모`);
    await expect(editor.getByRole("img", { name: "저장할 제품 사진 미리보기" })).toBeVisible();
    expect(saveRequests).toBe(0);
    expect((await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", draftName).get()).empty).toBe(true);
    await submitMutation(page, editor, "품목 등록", "saveInventoryProduct");
    await expect(page.getByRole("dialog", { name: draftName, exact: true })).toBeVisible();
    expect(saveRequests).toBe(1);
    const saved = await db().collection(INVENTORY_PRODUCT_PATH).where("name", "==", draftName).get();
    expect(saved.size).toBe(1);
    expect(saved.docs[0]!.get("note")).toBe(`${note} · 추가 메모`);
    expect(saved.docs[0]!.get("photo.photoId")).toBeTruthy();
    const persisted = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    expect(persisted).not.toContain(draftName);
    expect(persisted).not.toContain(note);
  } finally {
    await context.setOffline(false);
  }
});

test("all locations sum one product and require each location's count, with progress only on the configured count day", async ({ page }, info) => {
  assertInventoryE2EEnvironment();
  const settingsRef = db().doc(INVENTORY_SETTINGS_PATH);
  const originalSettings = await settingsRef.get();
  const today = expiryAfter(0);
  const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay();
  const settings = inventorySettingsSchema.parse({ weekday, urgentDays: 100, revision: 0,
    pendingWeekday: null, effectiveDate: null, pendingCycleStartDate: null, updatedAt: null, updatedBy: null });
  const fixtureId = "inventory-multi-location-e2e";
  const fixtureName = "여러 구역 합산 검증 상품";
  const densityProducts = [
    { id: "inventory-row-density-e2e", name: "재고 조사 보조 품목", quantity: 8 },
    { id: "inventory-row-long-e2e", name: "초장문 한국어 품명 줄바꿈 검증 식재료 냉장 보관 제품", quantity: 98765 },
  ];
  const now = new Date().toISOString();
  const fixture = inventoryProductSchema.parse({
    productId: fixtureId, companyId: "onnuri", name: fixtureName, manufacturer: "합산 검증", specification: "1kg", origin: "대한민국", note: "",
    unitLabel: "봉", unitsPerBox: 12, defaultLocationId: "refrigerated", urgent: false,
    status: "active", revision: 1, stockRevision: 1, hasHistory: true,
    quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 5, freezer1: 7 },
    nearestExpiryByLocation: { ...inventoryLocationMap(null), refrigerated: expiryAfter(20), freezer1: expiryAfter(4) },
    lastCountByLocation: inventoryLocationMap(null), photo: null,
    createdAt: now, updatedAt: now, createdBy: "EMP-SALES-A", updatedBy: "EMP-SALES-A",
  });
  const productRef = db().doc(`${INVENTORY_PRODUCT_PATH}/${fixtureId}`);
  const batch = db().batch();
  batch.set(settingsRef, settings);
  batch.create(productRef, fixture);
  for (const locationId of ["refrigerated", "freezer1"] as const) {
    const lotId = `multi-${locationId}`;
    batch.create(productRef.collection("lots").doc(lotId), inventoryLotSchema.parse({
      lotId, originLotId: lotId, productId: fixtureId, locationId, label: "",
      expiryState: "dated", expiryDate: fixture.nearestExpiryByLocation[locationId],
      quantity: fixture.quantityByLocation[locationId], revision: 1, createdAt: now, updatedAt: now,
    }));
  }
  for (const item of densityProducts) {
    const extra = inventoryProductSchema.parse({ ...fixture, productId: item.id, name: item.name,
      quantityByLocation: { ...inventoryLocationMap(0), refrigerated: item.quantity },
      nearestExpiryByLocation: { ...inventoryLocationMap(null), refrigerated: expiryAfter(12) },
      lastCountByLocation: inventoryLocationMap(null), photo: null });
    batch.create(db().doc(`${INVENTORY_PRODUCT_PATH}/${item.id}`), extra);
    batch.create(db().doc(`${INVENTORY_PRODUCT_PATH}/${item.id}/lots/${item.id}-lot`), inventoryLotSchema.parse({
      lotId: `${item.id}-lot`, originLotId: `${item.id}-lot`, productId: item.id, locationId: "refrigerated", label: "",
      expiryState: "dated", expiryDate: expiryAfter(12), quantity: item.quantity, revision: 1, createdAt: now, updatedAt: now,
    }));
  }
  await batch.commit();
  try {
    await login(page, PHASE3_TEST_PINS.salesA);
    const locations = page.getByRole("group", { name: "보관 장소", exact: true });
    await expect(locations.getByRole("button", { name: "전체", exact: true })).toHaveAttribute("aria-pressed", "true");
    const card = page.getByRole("button", { name: `${fixtureName}, 12 봉, 상세 보기`, exact: true });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("냉장/냉동1");
    await expect(card).toContainText("D-4");
    const article = page.locator("article").filter({ has: card });
    await expect(article).toHaveAttribute("data-count-state", "pending");
    await expect(article).toHaveAttribute("data-count-indicator", "pending");
    const progress = page.getByRole("progressbar");
    await expect(page.getByText("오늘은 재고조사일", { exact: true })).toBeVisible();
    const initialComplete = await progress.evaluate((element) => (element as HTMLProgressElement).value);
    const density = await page.evaluate(() => {
      const navTop = document.querySelector("nav")!.getBoundingClientRect().top;
      const rows = [...document.querySelectorAll('section[aria-label="재고 관리"] ul li article')].map((row) => row.getBoundingClientRect());
      return { navTop, firstRowTop: rows[0]?.top, visibleRows: rows.filter((row) => row.top >= 0 && row.bottom <= navTop).length,
        rowHeights: rows.map((row) => Math.round(row.height)), horizontalOverflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(density.visibleRows, "four inventory rows should fit above mobile navigation").toBeGreaterThanOrEqual(4);
    expect(density.horizontalOverflow).toBe(false);
    await info.attach("inventory-row-density-360", { body: JSON.stringify(density), contentType: "application/json" });
    await capture(page, info, "all-locations-before-count-360");
    for (const width of [320, 390, 412]) {
      await page.setViewportSize({ width, height: 800 });
      await captureInventoryList(page, info, `survey-day-rows-${width}`);
    }
    // Use actual page zoom: CSS zoom does not change viewport media queries,
    // and deviceScaleFactor alone only changes pixel density.
    const zoomExtension = info.outputPath("zoom-extension");
    await mkdir(zoomExtension, { recursive: true });
    await writeFile(`${zoomExtension}/manifest.json`, JSON.stringify({ manifest_version: 3, name: "Inventory zoom test", version: "1.0", permissions: ["tabs"], background: { service_worker: "worker.js" } }));
    await writeFile(`${zoomExtension}/worker.js`, "chrome.runtime.onInstalled.addListener(() => {});");
    const zoomContext = await chromium.launchPersistentContext(info.outputPath(`zoom-profile-${randomUUID()}`), {
      channel: "chromium", headless: true, baseURL: INVENTORY_E2E_ORIGIN, viewport: { width: 768, height: 900 },
      args: [`--disable-extensions-except=${zoomExtension}`, `--load-extension=${zoomExtension}`],
    });
    try {
      await zoomContext.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (allowedOrigins.has(url.origin) || ["blob:", "data:"].includes(url.protocol)) await route.continue();
        else await route.abort("blockedbyclient");
      });
      const zoomWorker = zoomContext.serviceWorkers()[0] ?? await zoomContext.waitForEvent("serviceworker");
      const zoomPage = await zoomContext.newPage();
      await login(zoomPage, PHASE3_TEST_PINS.salesA);
      await zoomPage.setViewportSize({ width: 768, height: 900 });
      const beforeZoom = await zoomPage.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
      expect(beforeZoom).toEqual({ width: 768, height: 900, dpr: 1 });
      const actualZoom = await zoomWorker.evaluate(async (origin) => {
        const { tabs } = (globalThis as unknown as { chrome: { tabs: {
          query: (query: object) => Promise<Array<{ id?: number; url?: string }>>;
          setZoom: (id: number, factor: number) => Promise<void>;
          getZoom: (id: number) => Promise<number>;
        } } }).chrome;
        const target = (await tabs.query({})).find((tab) => tab.url && new URL(tab.url).origin === origin);
        if (target?.id === undefined) throw new Error("Missing isolated inventory zoom tab");
        await tabs.setZoom(target.id, 2);
        return tabs.getZoom(target.id);
      }, INVENTORY_E2E_ORIGIN);
      expect(actualZoom).toBe(2);
      await expect.poll(() => zoomPage.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))).toEqual({ width: 384, height: 450, dpr: 2 });
      await expect.poll(() => zoomPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const zoomRowsFit = await zoomPage.locator('section[aria-label="재고 관리"] ul li article button').evaluateAll((buttons) => buttons.length > 0 && buttons.every((button) => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth + 1;
      }));
      expect(zoomRowsFit).toBe(true);
      await info.attach("inventory-real-page-zoom", { body: JSON.stringify({ beforeZoom, actualZoom, afterZoom: await zoomPage.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, mobileLayout: matchMedia("(max-width: 760px)").matches })) }), contentType: "application/json" });
      // Chromium full-page screenshots crop at native page zoom. Capture the
      // physical viewport, then scroll the real list into a second viewport.
      await zoomPage.screenshot({ path: info.outputPath("survey-day-header-zoom-200.png"), fullPage: false });
      const firstZoomRow = zoomPage.locator('section[aria-label="재고 관리"] ul li article button').first();
      await firstZoomRow.scrollIntoViewIfNeeded();
      await expect(firstZoomRow).toBeInViewport();
      await zoomPage.screenshot({ path: info.outputPath("survey-day-rows-zoom-200.png"), fullPage: false });
    } finally { await zoomContext.close(); }
    await page.setViewportSize({ width: 360, height: 800 });
    const searchForLongName = page.getByRole("searchbox", { name: "품목 검색", exact: true });
    await searchForLongName.fill("초장문 한국어");
    await expect(page.getByRole("button", { name: new RegExp(`^${densityProducts[1]!.name},`) })).toBeVisible();
    await captureInventoryList(page, info, "survey-day-long-name-360");
    await searchForLongName.fill("");
    let listOptions = await openListOptions(page);
    await expect(listOptions.getByRole("switch", { name: "재고조사 모드", exact: true })).not.toBeChecked();
    await listOptions.getByRole("switch", { name: "재고조사 모드", exact: true }).check();
    await closeListOptions(listOptions);
    await card.click();
    let detail = page.getByRole("dialog", { name: fixtureName, exact: true });
    await expect(detail.getByRole("combobox", { name: "상세 보관 장소", exact: true })).toHaveValue("refrigerated");
    await expect(detail.getByRole("combobox", { name: "상세 보관 장소", exact: true }).getByRole("option")).toHaveCount(2);
    await detail.getByRole("button", { name: "수량 일치 확인", exact: true }).click();
    const firstCount = page.getByRole("dialog", { name: "실물 수량 확인", exact: true });
    await expectReadOnlyCount(firstCount, 1);
    await capture(page, info, "single-lot-match-only-360");
    await submitMutation(page, firstCount, "일치 확인", "recordInventoryCount");
    await expect(detail.getByRole("combobox", { name: "상세 보관 장소", exact: true })).toHaveValue("freezer1");
    await expect(detail.getByRole("button", { name: "수량 일치 확인", exact: true })).toBeEnabled();
    // Firestore stores Timestamp objects; callable wire timestamps are already
    // schema-validated in submitMutation. Inspect the stored stock/count fields.
    let stored = (await productRef.get()).data() as InventoryProduct;
    expect(stored.lastCountByLocation.refrigerated?.cycleId).toBe(`week-${today}`);
    expect(stored.lastCountByLocation.freezer1).toBeNull();
    expect(stored.quantityByLocation).toEqual(fixture.quantityByLocation);
    await detail.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(card).toHaveCount(1);
    await expect(article).toHaveAttribute("data-count-state", "pending");
    await expect(progress).toHaveJSProperty("value", initialComplete);
    await locations.getByRole("button", { name: "냉장", exact: true }).click();
    const refrigerated = page.getByRole("button", { name: `${fixtureName}, 5 봉, 상세 보기`, exact: true });
    await expect(page.locator("article").filter({ has: refrigerated })).toHaveAttribute("data-count-state", "done");
    await locations.getByRole("button", { name: "전체", exact: true }).click();
    await card.click();
    detail = page.getByRole("dialog", { name: fixtureName, exact: true });
    await detail.getByRole("combobox", { name: "상세 보관 장소", exact: true }).selectOption("freezer1");
    await detail.getByRole("button", { name: "수량 일치 확인", exact: true }).click();
    const secondCount = page.getByRole("dialog", { name: "실물 수량 확인", exact: true });
    await expectReadOnlyCount(secondCount, 1);
    await submitMutation(page, secondCount, "일치 확인", "recordInventoryCount");
    stored = (await productRef.get()).data() as InventoryProduct;
    expect(stored.lastCountByLocation.freezer1?.cycleId).toBe(`week-${today}`);
    expect(stored.quantityByLocation).toEqual(fixture.quantityByLocation);
    await expect(detail).toHaveCount(0);
    if (await page.getByRole("dialog").count()) {
      await page.goBack();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("region", { name: "재고 관리", exact: true })).toBeVisible();
    }
    await expect(article).toHaveAttribute("data-count-state", "done");
    await expect(article).toHaveAttribute("data-count-indicator", "done");
    await expect(progress).toHaveJSProperty("value", initialComplete + 1);
    await capture(page, info, "all-locations-completed-360");
    const events = await productRef.collection("events").get();
    expect(events.docs.map((doc) => doc.data().kind)).toEqual(["count_match", "count_match"]);

    // A warm remount must show the snapshot without a context/list request.
    // Then simulate a real reconnect to force the changed demo configuration.
    await settingsRef.set({ ...settings, weekday: (weekday + 1) % 7, revision: 1 });
    listOptions = await openListOptions(page);
    await listOptions.getByRole("switch", { name: "재고조사 모드", exact: true }).uncheck();
    await closeListOptions(listOptions);
    await chooseMode(page, "sales");
    let warmContextRequests = 0;
    const countWarmContext = (request: Request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/getInventoryContext")) warmContextRequests += 1;
    };
    page.on("request", countWarmContext);
    await chooseMode(page, "inventory");
    await expect(card).toHaveCount(1);
    await page.waitForTimeout(150);
    expect(warmContextRequests).toBe(0);
    page.off("request", countWarmContext);

    const refreshed = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/getInventoryContext"));
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
      window.dispatchEvent(new Event("offline"));
      Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
      window.dispatchEvent(new Event("online"));
    });
    expect((await refreshed).ok()).toBe(true);
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(page.getByText("오늘은 재고조사일", { exact: true })).toHaveCount(0);
    await expect(article).not.toHaveAttribute("data-count-indicator", /.+/);
    await capture(page, info, "all-locations-non-count-day-360");
  } finally {
    for (const item of densityProducts) {
      await db().doc(`${INVENTORY_PRODUCT_PATH}/${item.id}/lots/${item.id}-lot`).delete();
      await db().doc(`${INVENTORY_PRODUCT_PATH}/${item.id}`).delete();
    }
    if (originalSettings.exists) await settingsRef.set(originalSettings.data()!);
    else await settingsRef.delete();
  }
});

for (const scenario of [
  { key: "scheduled-auto", scheduled: true, manual: false },
  { key: "weekday-off", scheduled: false, manual: false },
  { key: "weekday-on", scheduled: false, manual: true },
]) test(`lot-level movement confirmation: ${scenario.key}`, async ({ page }, info) => {
  assertInventoryE2EEnvironment();
  const settingsRef = db().doc(INVENTORY_SETTINGS_PATH);
  const previousSettings = await settingsRef.get();
  const today = expiryAfter(0);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  // Exercise the same branch as the default Friday without changing a live
  // server clock or requiring this test suite to run on a particular weekday.
  const settings = inventorySettingsSchema.parse({ weekday: scenario.scheduled ? weekday : (weekday + 6) % 7, urgentDays: 100, revision: 0,
    pendingWeekday: null, effectiveDate: null, pendingCycleStartDate: null, updatedAt: null, updatedBy: null });
  const fixtureId = `inventory-inspection-${scenario.key}`;
  const name = `날짜별 실사 검증 ${scenario.key}`;
  const oldDate = `${expiryAfter(-10)}T00:00:00.000Z`;
  const fixture = inventoryProductSchema.parse({
    productId: fixtureId, companyId: "onnuri", name, manufacturer: "실사 검증", specification: "1kg", origin: "대한민국", note: "",
    unitLabel: "봉", unitsPerBox: 1, defaultLocationId: "refrigerated", urgent: false, status: "active", revision: 1, stockRevision: 1, hasHistory: true,
    quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 12 }, nearestExpiryByLocation: { ...inventoryLocationMap(null), refrigerated: expiryAfter(10) },
    lastCountByLocation: inventoryLocationMap(null), photo: null,
    lotSummary: { all: { lotCount: 2, expiryCount: 2 }, byLocation: { ...inventoryLocationMap({ lotCount: 0, expiryCount: 0 }), refrigerated: { lotCount: 2, expiryCount: 2 } } },
    createdAt: oldDate, updatedAt: oldDate, createdBy: "EMP-SALES-A", updatedBy: "EMP-SALES-A",
  });
  const ref = db().doc(`${INVENTORY_PRODUCT_PATH}/${fixtureId}`);
  const batch = db().batch(); batch.set(settingsRef, settings); batch.create(ref, fixture);
  for (const [index, quantity] of [5, 7].entries()) {
    const lotId = `${fixtureId}-${index}`;
    batch.create(ref.collection("lots").doc(lotId), inventoryLotSchema.parse({ lotId, originLotId: lotId, productId: fixtureId, locationId: "refrigerated", label: "",
      expiryState: "dated", expiryDate: expiryAfter(index === 0 ? 10 : 20), quantity, revision: 1, createdAt: oldDate, updatedAt: oldDate }));
  }
  const newName = `조사일 이후 신상품 ${scenario.key}`;
  if (!scenario.scheduled) batch.create(db().doc(`${INVENTORY_PRODUCT_PATH}/${fixtureId}-new`), { ...fixture,
    productId: `${fixtureId}-new`, name: newName, createdAt: new Date().toISOString(), quantityByLocation: inventoryLocationMap(0),
    nearestExpiryByLocation: inventoryLocationMap(null), lotSummary: { all: { lotCount: 0, expiryCount: 0 }, byLocation: inventoryLocationMap({ lotCount: 0, expiryCount: 0 }) } });
  await batch.commit();
  try {
    await login(page, PHASE3_TEST_PINS.salesA);
    const listOptions = await openListOptions(page);
    const mode = listOptions.getByRole("switch", { name: "재고조사 모드", exact: true });
    await expect(mode).not.toBeChecked();
    if (scenario.manual) await mode.check();
    await closeListOptions(listOptions);
    expect((await settingsRef.get()).data(), "personal inspection mode must not alter the team's scheduled count day").toEqual(settings);
    const card = page.getByRole("button", { name: new RegExp(`^${name}, .*상세 보기$`) });
    const article = page.locator("article").filter({ has: card });
    await expect(card.getByText(/유통기한별 수량/)).toHaveText("유통기한별 수량 2");
    if (scenario.scheduled || scenario.manual) await expect(article).toHaveAttribute("data-count-indicator", "pending");
    else await expect(article).not.toHaveAttribute("data-count-indicator", /.+/);
    if (!scenario.scheduled) {
      const fresh = page.getByRole("button", { name: `${newName}, 0 봉, 상세 보기`, exact: true });
      await expect(fresh).toBeVisible();
      await expect(fresh.getByText("미확인", { exact: true })).toHaveCount(0);
      await expect(page.locator("article").filter({ has: fresh })).not.toHaveAttribute("data-count-indicator", /.+/);
    }
    await card.click();
    const detail = page.getByRole("dialog", { name, exact: true });
    if (!scenario.manual) await expect(detail.getByRole("button", { name: "수량 일치 확인", exact: true })).toBeDisabled();
    await detail.getByRole("button", { name: `${expiryAfter(10).replaceAll("-", ".")} 유통기한 수정`, exact: true }).click();
    const lotEditor = page.getByRole("dialog", { name: "유통기한 수정", exact: true });
    await lotEditor.getByRole("button", { name: "조정", exact: true }).click();
    const adjust = page.getByRole("dialog", { name: "수량 조정", exact: true });
    await expect(adjust.getByRole("combobox")).toHaveCount(0);
    await expect(adjust.getByRole("textbox", { name: /사유|메모/ })).toHaveCount(0);
    await adjust.getByRole("spinbutton", { name: "조정 후 최종 수량 (봉)", exact: true }).fill("4");
    const first = await submitMutation(page, adjust, "수량 조정", "recordInventoryMovement");
    expect(first.input.lotId).toBe(`${fixtureId}-0`); expect(first.input.reason).toBe("");
    expect(first.input.inspectionCycleId).toBe(scenario.manual ? `week-${expiryAfter(-1)}` : undefined);
    let saved = (await ref.get()).data()!;
    expect(saved.quantityByLocation.refrigerated).toBe(11);
    expect(saved.lastCountByLocation.refrigerated, "one changed date must not confirm the other date").toBeNull();
    if (scenario.scheduled || scenario.manual) expect(saved.inspectionByLot[`${fixtureId}-0`].quantity).toBe(4);
    else expect(saved.inspectionByLot?.[`${fixtureId}-0`]).toBeUndefined();
    await detail.getByRole("button", { name: `${expiryAfter(20).replaceAll("-", ".")} 유통기한 수정`, exact: true }).click();
    await lotEditor.getByRole("button", { name: "입고", exact: true }).click();
    const receive = page.getByRole("dialog", { name: "입고 기록", exact: true });
    await expect(receive.getByRole("combobox")).toHaveCount(0);
    await receive.getByRole("spinbutton", { name: "입고 수량 (봉)", exact: true }).fill("1");
    const second = await submitMutation(page, receive, "입고 기록", "recordInventoryMovement");
    expect(second.input.lotId).toBe(`${fixtureId}-1`); expect(second.input.newLot).toBeUndefined();
    saved = (await ref.get()).data()!; expect(saved.quantityByLocation.refrigerated).toBe(12);
    if (scenario.scheduled || scenario.manual) {
      expect(saved.lastCountByLocation.refrigerated.cycleId).toBe(`week-${scenario.scheduled ? today : expiryAfter(-1)}`);
      expect(saved.lastCountByLocation.refrigerated.stockChangedSinceCount).toBe(false);
      await expect(detail.getByText("이번 주 확인", { exact: true })).toBeVisible();
    } else {
      expect(saved.lastCountByLocation.refrigerated).toBeNull();
      await expect(detail.getByText("이번 주 확인", { exact: true })).toHaveCount(0);
    }
    await detail.getByRole("button", { name: "닫기", exact: true }).click();
    if (scenario.scheduled || scenario.manual) await expect(article).toHaveAttribute("data-count-indicator", "done");
    else await expect(article).not.toHaveAttribute("data-count-indicator", /.+/);
    await capture(page, info, `inspection-${scenario.key}-360`);
    const events = await ref.collection("events").get();
    expect(events.docs.map((event) => event.get("kind")).sort()).toEqual(["adjust", "receive"]);
  } finally {
    if (previousSettings.exists) await settingsRef.set(previousSettings.data()!);
    else await settingsRef.delete();
  }
});

for (const scenario of [{ key: "scheduled", scheduled: true }, { key: "personal", scheduled: false }]) {
test(`confirmed counts continue to the next product without stale writes or extra history: ${scenario.key}`, async ({ page }, info) => {
  assertInventoryE2EEnvironment();
  const settingsRef = db().doc(INVENTORY_SETTINGS_PATH);
  const previousSettings = await settingsRef.get();
  const today = expiryAfter(0);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const settings = inventorySettingsSchema.parse({ weekday: scenario.scheduled ? weekday : (weekday + 6) % 7,
    urgentDays: 100, revision: 0, pendingWeekday: null, effectiveDate: null, pendingCycleStartDate: null, updatedAt: null, updatedBy: null });
  const prefix = `연속 실사 검증 ${scenario.key} ${randomUUID().slice(0, 8)}`;
  const oldDate = `${expiryAfter(-10)}T00:00:00.000Z`;
  const fixtures = [5, 7].map((quantity, index) => inventoryProductSchema.parse({
    productId: `inventory-continuation-${randomUUID()}`, companyId: "onnuri", name: `${prefix} ${index + 1}`,
    manufacturer: "연속 실사 검증", specification: "", origin: "", note: "", unitLabel: "봉", unitsPerBox: 1,
    defaultLocationId: "refrigerated", urgent: false, status: "active", revision: 1, stockRevision: 1, hasHistory: true,
    quantityByLocation: { ...inventoryLocationMap(0), refrigerated: quantity },
    nearestExpiryByLocation: { ...inventoryLocationMap(null), refrigerated: expiryAfter(40) },
    lastCountByLocation: inventoryLocationMap(null), photo: null,
    lotSummary: { all: { lotCount: 1, expiryCount: 1 }, byLocation: {
      ...inventoryLocationMap({ lotCount: 0, expiryCount: 0 }), refrigerated: { lotCount: 1, expiryCount: 1 } } },
    createdAt: oldDate, updatedAt: oldDate, createdBy: "EMP-SALES-A", updatedBy: "EMP-SALES-A",
  }));
  const refs = fixtures.map((fixture) => db().doc(`${INVENTORY_PRODUCT_PATH}/${fixture.productId}`));
  const batch = db().batch(); batch.set(settingsRef, settings);
  for (const [index, fixture] of fixtures.entries()) {
    batch.create(refs[index]!, fixture);
    batch.create(refs[index]!.collection("lots").doc(`${fixture.productId}-lot`), inventoryLotSchema.parse({
      lotId: `${fixture.productId}-lot`, originLotId: `${fixture.productId}-lot`, productId: fixture.productId,
      locationId: "refrigerated", label: "", expiryState: "dated", expiryDate: expiryAfter(40),
      quantity: fixture.quantityByLocation.refrigerated, revision: 1, createdAt: oldDate, updatedAt: oldDate,
    }));
  }
  await batch.commit();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let nextRequested = false;
  let failedRequestId = "";
  const failFirstCount = async (route: Route) => {
    const request = route.request();
    if (request.method() === "POST" && !failedRequestId && request.postDataJSON()?.data?.productId === fixtures[0]!.productId) {
      failedRequestId = request.postDataJSON().data.requestId;
      // A loopback-only transport failure before reaching the real service.
      // The retry below passes through the actual authorized transaction.
      await route.fulfill({ status: 503, contentType: "application/json", headers: { "access-control-allow-origin": INVENTORY_E2E_ORIGIN },
        body: JSON.stringify({ error: { status: "UNAVAILABLE", message: "Local count retry fixture" } }) });
    } else await route.continue();
  };
  const holdNextDetail = async (route: Route) => {
    if (route.request().method() === "POST" && route.request().postDataJSON()?.data?.productId === fixtures[1]!.productId) {
      nextRequested = true; await held;
    }
    await route.continue();
  };
  await page.route("**/recordInventoryCount", failFirstCount);
  await page.route("**/getInventoryProduct", holdNextDetail);
  try {
    await login(page, PHASE3_TEST_PINS.salesA);
    const options = await openListOptions(page);
    await options.getByRole("switch", { name: "재고조사 모드", exact: true }).check();
    await closeListOptions(options);
    expect((await settingsRef.get()).data(), "personal mode preserves the team's scheduled day").toEqual(settings);
    const search = page.getByRole("searchbox", { name: "품목 검색", exact: true });
    await search.fill(prefix);
    const cards = page.getByRole("button", { name: new RegExp(`^${prefix} [12], .*상세 보기$`) });
    await expect(cards).toHaveCount(2);
    const first = page.getByRole("dialog", { name: fixtures[0]!.name, exact: true });
    const second = page.getByRole("dialog", { name: fixtures[1]!.name, exact: true });
    await cards.first().click();
    await expect(first.getByRole("button", { name: "수량 일치 확인", exact: true })).toBeEnabled();
    const parentHistory = await page.evaluate(() => history.state?.onnuriwaySheet);
    expect(typeof parentHistory).toBe("string");
    await first.getByRole("button", { name: "수량 일치 확인", exact: true }).click();
    const count = page.getByRole("dialog", { name: "실물 수량 확인", exact: true });
    const rejected = page.waitForResponse((response) => response.request().method() === "POST"
      && new URL(response.url()).pathname.endsWith("/recordInventoryCount"));
    await count.getByRole("button", { name: "일치 확인", exact: true }).click();
    expect((await rejected).status()).toBe(503);
    await expect(count.getByRole("alert")).toBeVisible();
    await expect(count.getByRole("button", { name: "일치 확인", exact: true })).toBeEnabled();
    await expect(second).toHaveCount(0);
    expect((await refs[0]!.collection("events").get()).size).toBe(0);
    expect((await refs[0]!.get()).get("lastCountByLocation.refrigerated")).toBeNull();

    const firstResult = await submitMutation(page, count, "일치 확인", "recordInventoryCount");
    expect(firstResult.input.requestId, "unchanged retry keeps its command identity").toBe(failedRequestId);
    await expect(first).toHaveCount(0);
    await expect(second).toBeVisible();
    await expect.poll(() => nextRequested).toBe(true);
    await expect(second.getByText("최신 재고를 확인하고 있어요.", { exact: true })).toBeVisible();
    for (const action of ["입고", "출고", "조정", "품목 정보 수정", "수량 일치 확인"])
      await expect(second.getByRole("button", { name: action, exact: true })).toBeDisabled();
    await expect.poll(() => page.evaluate(() => history.state?.onnuriwaySheet)).toBe(parentHistory);
    release();
    await expect(second.getByRole("button", { name: "수량 일치 확인", exact: true })).toBeEnabled();
    await second.getByRole("button", { name: "수량 일치 확인", exact: true }).click();
    const secondResult = await submitMutation(page, count, "일치 확인", "recordInventoryCount");
    expect(secondResult.input.productId).toBe(fixtures[1]!.productId);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => history.state?.onnuriwaySheet ?? null)).toBeNull();
    await expect(search).toHaveValue(prefix);
    for (const [index, fixture] of fixtures.entries()) {
      const stored = (await refs[index]!.get()).data()!;
      expect(stored.quantityByLocation).toEqual(fixture.quantityByLocation);
      expect(stored.stockRevision).toBe(fixture.stockRevision);
      expect(stored.lastCountByLocation.refrigerated.changed).toBe(false);
      expect(stored.lastCountByLocation.refrigerated.stockChangedSinceCount).toBe(false);
      const events = await refs[index]!.collection("events").get();
      expect(events.size).toBe(1);
      expect(events.docs[0]!.get("kind")).toBe("count_match");
      expect((await refs[index]!.collection("lots").get()).docs[0]!.get("quantity")).toBe(fixture.quantityByLocation.refrigerated);
    }
    // Reopening then one native Back must reveal the list directly. No retired
    // first-product/count sheet may reappear from the continuation sequence.
    await cards.last().click(); await expect(second).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(search).toBeVisible();
    await expect(page.locator("main.workspace-shell")).toHaveAttribute("data-mode", "inventory");
    await capture(page, info, `count-continuation-${scenario.key}-360`);
  } finally {
    release();
    await page.unroute("**/recordInventoryCount", failFirstCount);
    await page.unroute("**/getInventoryProduct", holdNextDetail);
    // Delete only this test's two guarded demo products and their own records.
    for (const ref of refs) {
      const [lots, events] = await Promise.all([ref.collection("lots").get(), ref.collection("events").get()]);
      const cleanup = db().batch();
      for (const lot of lots.docs) cleanup.delete(lot.ref);
      for (const event of events.docs) {
        cleanup.delete(event.ref);
        cleanup.delete(db().doc(`companies/onnuri/inventoryRequests/${event.id}`));
        cleanup.delete(db().doc(`auditLogs/inventory-${event.id}`));
      }
      cleanup.delete(ref); await cleanup.commit();
    }
    if (previousSettings.exists) await settingsRef.set(previousSettings.data()!);
    else await settingsRef.delete();
  }
});
}

test("a list snapshot paints immediately while authoritative detail gates stock changes", async ({ page }) => {
  const fixtureId = "inventory-immediate-shell-e2e";
  const name = "즉시 상세 최신성 검증";
  const now = new Date().toISOString();
  const fixture = inventoryProductSchema.parse({ productId: fixtureId, companyId: "onnuri", name, manufacturer: "검증 제조사", specification: "1kg", origin: "대한민국", note: "",
    unitLabel: "봉", unitsPerBox: 1, defaultLocationId: "refrigerated", urgent: false, status: "active", revision: 1, stockRevision: 1, hasHistory: true,
    quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 12 }, nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null), photo: null,
    createdAt: now, updatedAt: now, createdBy: "EMP-DELIVERY", updatedBy: "EMP-DELIVERY" });
  const ref = db().doc(`${INVENTORY_PRODUCT_PATH}/${fixtureId}`);
  const lotRef = ref.collection("lots").doc("shell-lot");
  await ref.set(fixture);
  await lotRef.set(inventoryLotSchema.parse({ lotId: "shell-lot", originLotId: "shell-lot", productId: fixtureId, locationId: "refrigerated", label: "", expiryState: "unknown", expiryDate: null, quantity: 12, revision: 1, createdAt: now, updatedAt: now }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let requested = false;
  await page.route("**/getInventoryProduct", async (route) => {
    if (route.request().method() === "POST" && route.request().postDataJSON()?.data?.productId === fixtureId) { requested = true; await held; }
    await route.continue();
  });
  try {
    await login(page, PHASE3_TEST_PINS.delivery);
    await page.getByRole("searchbox", { name: "품목 검색", exact: true }).fill(name);
    await page.getByRole("button", { name: `${name}, 12 봉, 상세 보기`, exact: true }).click();
    const detail = page.getByRole("dialog", { name, exact: true });
    await expect(detail).toBeVisible();
    await expect(detail.locator("strong").filter({ hasText: /^12봉$/ })).toBeVisible();
    await expect(detail.getByText("최신 재고를 확인하고 있어요.", { exact: true })).toBeVisible();
    for (const action of ["입고", "출고", "조정", "품목 정보 수정", "수량 일치 확인"]) await expect(detail.getByRole("button", { name: action, exact: true })).toBeDisabled();
    await expect.poll(() => requested).toBe(true);
    const batch = db().batch();
    batch.update(ref, { "quantityByLocation.refrigerated": 15, stockRevision: 2 });
    batch.update(lotRef, { quantity: 15, revision: 2 });
    await batch.commit(); release();
    await expect(detail.getByRole("button", { name: "입고", exact: true })).toBeEnabled();
    await expect(detail.locator("strong").filter({ hasText: /^15봉$/ })).toBeVisible();
    await expect(detail.getByText("최신 재고를 확인하고 있어요.", { exact: true })).toHaveCount(0);
  } finally { release(); await page.unroute("**/getInventoryProduct"); await lotRef.delete(); await ref.delete(); }
});

test("a 1,000-product catalog fetches every server page while rendering 60 rows at a time", async ({ page }, info) => {
  assertInventoryE2EEnvironment();
  const prefix = "inventory-catalog-e2e-";
  const catalog = Array.from({ length: 1_000 }, (_, index) => {
    const number = String(index + 1).padStart(4, "0");
    return inventoryProductSchema.parse({
      productId: `${prefix}${number}`, companyId: "onnuri", name: `카탈로그 검증 제품 ${number}`,
      manufacturer: "대량 목록 검증 제조사", specification: "1kg", origin: "대한민국", note: "",
      unitLabel: "봉", unitsPerBox: 8, defaultLocationId: "freezer2", urgent: false,
      status: "active", revision: 1, stockRevision: 0, hasHistory: false,
      quantityByLocation: inventoryLocationMap(0), nearestExpiryByLocation: inventoryLocationMap(null),
      lastCountByLocation: inventoryLocationMap(null), photo: null,
      createdAt: "2026-09-10T00:00:00.000Z", updatedAt: "2026-09-10T00:00:00.000Z",
      createdBy: "EMP-SALES-C", updatedBy: "EMP-SALES-C",
    });
  });
  // Populate only the dedicated demo emulator. Actual app reads still pass
  // through authenticated production callables and their real page cursors.
  for (let offset = 0; offset < catalog.length; offset += 400) {
    const batch = db().batch();
    for (const product of catalog.slice(offset, offset + 400)) batch.create(db().doc(`${INVENTORY_PRODUCT_PATH}/${product.productId}`), product);
    await batch.commit();
  }
  const pageDelayMs = 150;
  await page.route("**/listInventoryProducts", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, pageDelayMs));
    await route.fulfill({ response });
  });
  const responses: Array<Promise<{ order: number; afterId: string | null; nextCursor: string | null; page: ReturnType<typeof inventoryListPageSchema.parse> }>> = [];
  const requestOrder = new Map<Request, number>();
  let roots = 0;
  let terminalPages = 0;
  let firstCatalogRequestAt = 0;
  page.on("request", (request) => {
    if (request.method() !== "POST" || !new URL(request.url()).pathname.endsWith("/listInventoryProducts")) return;
    if (!firstCatalogRequestAt) firstCatalogRequestAt = Date.now();
    requestOrder.set(request, requestOrder.size);
    const input = request.postDataJSON() as { data: { afterId: string | null } };
    if (input.data.afterId === null) roots += 1;
  });
  page.on("response", (response) => {
    if (response.request().method() !== "POST" || !new URL(response.url()).pathname.endsWith("/listInventoryProducts")) return;
    responses.push((async () => {
      expect(response.ok()).toBe(true);
      const body = await response.json() as { result?: unknown; data?: unknown };
      const input = response.request().postDataJSON() as { data: { afterId: string | null } };
      expect(response.request().postDataJSON().data.includeSummary).toBe(true);
      const result = inventoryListPageSchema.parse(body.result ?? body.data);
      if (result.nextCursor === null) terminalPages += 1;
      return { order: requestOrder.get(response.request())!, afterId: input.data.afterId, nextCursor: result.nextCursor, page: result };
    })());
  });
  await login(page, PHASE3_TEST_PINS.salesC);
  await page.getByRole("group", { name: "보관 장소", exact: true }).getByRole("button", { name: "냉동2", exact: true }).click();
  const cards = page.getByRole("button", { name: /^카탈로그 검증 제품 \d{4}, .*상세 보기$/ });
  await expect(cards).toHaveCount(60);
  const firstPageUsableMs = Date.now() - firstCatalogRequestAt;
  expect(terminalPages).toBe(0);
  const progressiveSearch = page.getByRole("searchbox", { name: "품목 검색", exact: true });
  await progressiveSearch.fill("카탈로그 검증 제품 0001");
  await expect(cards).toHaveCount(1);
  await progressiveSearch.fill("");
  await info.attach("catalog-1000-progressive-timing", { body: JSON.stringify({ pageDelayMs, firstPageUsableMs }), contentType: "application/json" });
  await expect(page.getByText("1,000개 품목", { exact: true })).toBeVisible();
  // Development StrictMode starts two overlapping effects. Verify every
  // independent list to completion instead of assuming one global response order.
  await expect.poll(() => terminalPages, { timeout: 30_000 }).toBe(roots);
  const pages = (await Promise.all(responses)).sort((a, b) => a.order - b.order);
  const sequences = groupInventoryE2EPageSequences(pages);
  expect(sequences).toHaveLength(roots);
  for (const sequence of sequences) {
    expect(sequence.length).toBeGreaterThanOrEqual(10);
    const ids = sequence.flatMap((response) => response.page.products.map((product) => product.productId)).filter((id) => id.startsWith(prefix));
    expect(ids).toHaveLength(1_000);
    expect(new Set(ids).size).toBe(1_000);
    expect(ids).toEqual(catalog.map((product) => product.productId));
  }

  await expect(cards).toHaveCount(60);
  await checkGlassPreference(page);
  await captureInventoryList(page, info, "catalog-1000-initial-360");
  await verifyFloatingAction(page, cards, info, "catalog-1000-floating-360");
  const requestCount = responses.length;
  await page.getByRole("button", { name: "품목 더 보기", exact: true }).click();
  await expect(cards).toHaveCount(120);
  // Retained offscreen groups keep focus, modal return and native text search.
  await cards.nth(19).focus();
  await page.keyboard.press("Tab");
  await expect(cards.nth(20)).toBeFocused();
  await expect(cards.nth(20)).toBeInViewport();
  await cards.last().focus();
  await expect(cards.last()).toBeInViewport();
  const focusedTop = (await cards.last().boundingBox())!.y;
  await page.keyboard.press("Enter");
  const offscreenDetail = page.getByRole("dialog", { name: "카탈로그 검증 제품 0120", exact: true });
  await expect(offscreenDetail).toBeVisible();
  await offscreenDetail.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(cards.last()).toBeFocused();
  // Browser anchoring may adjust scrollTop when an offscreen group's estimated
  // height becomes measured. Preserve the visible row position, not that offset.
  await expect.poll(async () => (await cards.last().boundingBox())!.y).toBeCloseTo(focusedTop, 0);
  expect(await page.evaluate(() => (window as unknown as { find: (text: string, matchCase: boolean, backwards: boolean, wrap: boolean) => boolean }).find("카탈로그 검증 제품 0001", false, false, true))).toBe(true);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("카탈로그 검증 제품 0001");
  await cards.first().scrollIntoViewIfNeeded();
  await expect(cards.first()).toBeInViewport();
  // The final product is searchable even when its card has never been rendered.
  await page.getByRole("searchbox", { name: "품목 검색", exact: true }).fill("카탈로그 검증 제품 1000");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAccessibleName("카탈로그 검증 제품 1000, 0 봉, 상세 보기");
  await expect(page.getByRole("button", { name: "품목 더 보기", exact: true })).toHaveCount(0);
  await verifyFloatingAction(page, cards, info, "catalog-filtered-floating-360");
  await cards.first().click();
  const detail = page.getByRole("dialog", { name: "카탈로그 검증 제품 1000", exact: true });
  for (const value of ["대량 목록 검증 제조사", "1kg", "대한민국"]) await expect(detail.locator("dd").filter({ hasText: value })).toBeVisible();
  await detail.getByRole("button", { name: "닫기", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "품목 검색", exact: true });
  await search.fill("카탈로그");
  await expect(cards).toHaveCount(60);
  await page.getByRole("button", { name: "품목 더 보기", exact: true }).click();
  await expect(cards).toHaveCount(120);
  const savedScrollTop = await page.locator(".workspace-content").evaluate((element) => {
    element.scrollTop = 600; element.dispatchEvent(new Event("scroll")); return element.scrollTop;
  });
  expect(savedScrollTop).toBeGreaterThan(0);
  const warmRequestCount = responses.length;
  await chooseMode(page, "sales");
  await chooseMode(page, "inventory");
  await expect(search).toHaveValue("카탈로그");
  await expect(page.getByRole("group", { name: "보관 장소", exact: true }).getByRole("button", { name: "냉동2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(120);
  await expect.poll(() => page.locator(".workspace-content").evaluate((element) => element.scrollTop)).toBe(savedScrollTop);
  await page.waitForTimeout(150);
  expect(responses).toHaveLength(warmRequestCount);
  expect(responses).toHaveLength(requestCount);
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await captureInventoryList(page, info, `catalog-1000-${width}`);
    await verifyFloatingAction(page, cards, info, `catalog-1000-floating-${width}`);
  }
});
