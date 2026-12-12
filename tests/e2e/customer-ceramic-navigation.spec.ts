import { openDeliveryPhotoTool } from "../helpers/open-delivery-photo-tool";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { buildCustomerCeramicFixture } from "../helpers/build-customer-ceramic-fixture";

let fixture: Awaited<ReturnType<typeof buildCustomerCeramicFixture>>;
let disabledFixture: typeof fixture;
test.beforeAll(async () => { [fixture, disabledFixture] = await Promise.all([buildCustomerCeramicFixture(true, true), buildCustomerCeramicFixture(false)]); });
async function open(page: Page, query = "", photos = true) {
  const source = photos ? fixture : disabledFixture;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("http://ceramic.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/ui/") || path.startsWith("/brand/")) return route.fulfill({ contentType: path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".webp") ? "image/webp" : "image/png", body: readFileSync(new URL(`../../public${path}`, import.meta.url)) });
    if (path !== "/") return route.abort();
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>세라믹 화면 검증</title><style>${source.css}</style><div id="root"></div><script>${source.script.replaceAll("</script>", "<\\/script>")}</script></html>` });
  });
  await page.goto(`http://ceramic.test/${query}`);
  if (photos) await expect(page.locator("[data-delivery-photo-workspace]")).toBeVisible();
  else await expect(page.getByRole("group", { name: "거래처 빠른 메뉴" })).toBeVisible();
}

test("photo-disabled customer icons retain display dimensions before styles arrive", async ({ page }) => {
  await open(page, "", false);
  await page.locator("[data-customer-home] img").evaluateAll(async images => {
    await Promise.all(images.map(image => (image as HTMLImageElement).decode()));
    for (const sheet of Array.from(document.styleSheets)) sheet.disabled = true;
  });
  for (const icon of await page.locator("[data-customer-home] img").all()) {
    const size = (await icon.boundingBox())!;
    expect(size.width).toBe(48);
    expect(size.height).toBe(48);
  }
});

test("photo-first customer home fits mobile and desktop without a navigation rail or reserved gap", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  await open(page);
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".workspace-navigation")).toHaveCount(0);
    await expect(page.locator(".workspace-content")).toHaveCSS("margin-left", "0px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true);
    await expect(page.getByRole("group", { name: "거래처 빠른 메뉴" })).toHaveCount(0);
    const root = page.locator("[data-delivery-photo-workspace]");
    await expect(root.getByRole("heading", { name: "납품사진", exact: true })).toBeVisible();
    for (const [index, name] of ["최근 거래처", "오늘 납품처", "전체"].entries()) {
      const tab = root.getByRole("button", { name, exact: true });
      await expect(tab).toHaveAttribute("aria-pressed", String(index === 0));
      expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    const camera = root.getByRole("button", { name: /카메라 촬영$/ }).first();
    await expect(camera).toBeEnabled();
    await expect(camera).toBeInViewport();
    const box = (await camera.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);
    const icon = (await camera.locator("svg").boundingBox())!;
    expect(Math.abs(icon.x + icon.width / 2 - box.x - box.width / 2)).toBeLessThan(1);
    await expect(root.getByRole("button", { name: "갤러리", exact: true })).toBeInViewport();
    await page.screenshot({ path: `output/qa/customer-photo-home-${width}-${info.project.name}.png` });
  }
  expect((await new AxeBuilder({ page }).include("main").analyze()).violations).toEqual([]);
  expect(errors).toEqual([]);
});

test("search, directory and registration still open their real UI", async ({ page }) => {
  await open(page);
  const input = page.getByRole("searchbox", { name: "납품사진 거래처 검색" });
  await input.focus(); await input.fill("ㅇㅅ");
  await expect(page.locator("[data-photo-list=search] li")).toHaveCount(12);
  await expect(page.getByRole("button", { name: "거래처 등록", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "검색어 지우기" }).click(); await expect(input).toBeFocused();
  await page.getByRole("button", { name: "전체", exact: true }).click();
  await expect(page.locator("[data-photo-list=all] li")).toHaveCount(12);
  await expect(page.getByRole("button", { name: "등록", exact: true })).toBeEnabled();
  await openDeliveryPhotoTool(page, "전체보기");
  await expect(page.getByRole("dialog", { name: "거래처 전체보기", exact: true })).toBeVisible();
  await expect(page.locator("[data-customer-directory] [data-customer-card]")).toHaveCount(12);
  await page.keyboard.press("Escape");
  await openDeliveryPhotoTool(page, "거래처 등록");
  await expect(page.getByRole("dialog", { name: "거래처 등록", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("home caps twelve remembered customers at ten and scrolls to the last row", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const list = page.locator("[data-photo-list=recent]");
  const rows = list.getByRole("button", { name: /사진 기록$/ });
  await expect(rows).toHaveCount(10);
  await expect(rows.last()).toHaveAccessibleName("예시 거래처 차 사진 기록");
  const gallery = page.getByRole("button", { name: "갤러리", exact: true });
  const before = await gallery.boundingBox();
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await gallery.boundingBox()).toEqual(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(list).not.toHaveCSS("scrollbar-width", "none");
});

test("photo-disabled home scrollbar hides at rest without changing the panel width or reserved gutter", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "", false);
  const scroller = page.locator(".workspace-content");
  const panel = page.getByRole("group", { name: "거래처 빠른 메뉴" });
  const before = (await panel.boundingBox())!;
  await expect(scroller).toHaveCSS("scrollbar-color", "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)");
  await scroller.evaluate(el => { el.scrollTop = 100; });
  await expect(scroller).toHaveCSS("scrollbar-color", "rgb(144, 150, 158) rgba(0, 0, 0, 0)");
  await expect(scroller).toHaveCSS("scrollbar-color", "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)");
  const after = (await panel.boundingBox())!;
  expect(after.width).toBe(before.width);
  expect(after.x).toBe(before.x);
  await expect(scroller).toHaveCSS("scrollbar-gutter", "stable");
});

test("delivery photo search keeps the camera, history and customer actions within reach", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("requestfailed", request => errors.push(request.url()));
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole("searchbox", { name: "납품사진 거래처 검색" }).fill("예시");
  const results = page.getByRole("region", { name: "거래처 검색 결과" });
  await expect(results.getByRole("listitem")).toHaveCount(12);
  const first = results.getByRole("listitem").first();
  await expect(first.getByRole("button", { name: /카메라 촬영$/ })).toBeEnabled();
  await expect(page.getByRole("status").filter({ hasText: "검색 결과 12곳" })).toBeVisible();
  await page.screenshot({ path: `output/qa/customer-search-${info.project.name}.png`, scale: "css" });
  await first.getByRole("button", { name: /사진 기록$/ }).click();
  const history = page.getByRole("dialog", { name: "예시 거래처 가 납품사진", exact: true });
  await expect(history).toBeVisible();
  for (const name of ["앨범에서 사진 추가", "오늘 목록에 추가", "거래처 상세정보"]) {
    await expect(history.getByRole("button", { name, exact: true })).toBeEnabled();
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("searchbox", { name: "납품사진 거래처 검색" }).fill("일치하지않는이름");
  await expect(results).toContainText("일치하는 거래처가 없습니다.");
  expect(errors).toEqual([]);
});

test("management stays beside search, gallery stays below the scrolling list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("requestfailed", request => errors.push(request.url()));
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page);
    const workspace = page.locator("[data-delivery-photo-workspace]");
    const management = workspace.getByRole("button", { name: "납품처 관리", exact: true });
    const gallery = workspace.getByRole("button", { name: "갤러리", exact: true });
    await expect(management).toBeVisible();
    await expect(management).toHaveCount(1);
    await expect(gallery).toBeInViewport();
    await expect(workspace.getByRole("button", { name: "인공지능 경로 추천", exact: true })).toHaveCount(0);
    const managementBox = (await management.boundingBox())!;
    const searchBox = (await workspace.getByRole("searchbox").boundingBox())!;
    const galleryBox = (await gallery.boundingBox())!;
    const listBox = (await workspace.locator("[data-photo-list=recent]").boundingBox())!;
    expect(managementBox.height).toBeGreaterThanOrEqual(44);
    expect(managementBox.x).toBeGreaterThan(searchBox.x + searchBox.width);
    expect(Math.abs(managementBox.y + managementBox.height / 2 - searchBox.y - searchBox.height / 2)).toBeLessThan(2);
    expect(galleryBox.height).toBeGreaterThanOrEqual(44);
    expect(galleryBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height - 1);
    expect(await workspace.evaluate(el => Number.parseFloat(getComputedStyle(el).paddingTop))).toBeLessThanOrEqual(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const back = page.getByRole("group", { name: "업무 모드" }).getByRole("button", { name: "거래처", exact: true });
    await expect(back).toHaveAttribute("aria-pressed", "true");
    await back.focus();
    await page.keyboard.press("Enter");
    await expect(workspace).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("management opens all four tools and remains usable on narrow and enlarged screens", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "?photoSamples");
  const workspace = page.locator("[data-delivery-photo-workspace]");
  await workspace.getByRole("button", { name: "오늘 납품처", exact: true }).click();
  await expect(workspace.getByText("남음 6곳 · 기록완료 2곳", { exact: true })).toBeVisible();
  const management = workspace.getByRole("button", { name: "납품처 관리", exact: true });
  const tools = page.getByRole("dialog", { name: "납품처 관리", exact: true });
  const actions = [["오늘 납품처", "오늘 순서 편집"], ["내 납품처", "내 납품처 편집"],
    ["송장 사진으로 등록", "사진으로 납품 준비"], ["인공지능 경로 추천", "인공지능 경로 추천"]] as const;
  const output = "output/qa/";
  await expect(workspace.getByRole("link", { name: /길안내$/ }).first()).toBeVisible();
  await workspace.locator("ul img:visible").evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
  await page.screenshot({ path: output + "workspace-" + info.project.name + ".png", scale: "css", animations: "disabled" });
  await management.focus();
  await page.keyboard.press("Enter");
  await expect(tools.getByRole("button", { name: "오늘 납품처", exact: true })).toBeVisible();
  await expect(management).toHaveAttribute("aria-expanded", "true");
  for (const [name] of actions) await expect(tools.getByRole("button", { name, exact: true })).toBeVisible();
  await tools.locator("img").evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
  await page.screenshot({ path: output + "management-" + info.project.name + ".png", scale: "css", animations: "disabled" });
  await page.goBack();
  await expect(tools).toBeHidden();
  await expect(management).toBeFocused();
  for (const [name, title] of actions) {
    await openDeliveryPhotoTool(page, name);
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(management).toBeFocused();
  }
  expect((await new AxeBuilder({ page }).include("[data-delivery-photo-workspace]").analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 320, height: 760 });
  await page.addStyleTag({ content: "html{font-size:200%}" });
  await page.emulateMedia({ forcedColors: "active" });
  for (const button of [management, workspace.getByRole("button", { name: "갤러리", exact: true })]) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await management.focus();
  await page.keyboard.press("Enter");
  await expect(tools).toBeVisible();
  for (const [name] of actions) {
    const button = tools.getByRole("button", { name, exact: true });
    const size = (await button.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(44);
    expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(tools).toBeHidden();
  await expect(management).toBeFocused();
});

test("gallery loads only visible thumbnails and the chosen evidence", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "?photoSamples");
  const shelf = page.getByRole("region", { name: "오늘 갤러리" });
  await expect(page.getByRole("button", { name: "예시 거래처 다 사진 기록", exact: true })).toContainText("5장 · 10:32");
  await expect(page.getByRole("button", { name: "예시 거래처 다 카메라 촬영", exact: true })).toHaveAttribute("data-recorded", "true");
  await expect(shelf).toContainText("오늘 9장");
  const thumbs = shelf.getByRole("button", { name: /사진 크게 보기$/ });
  await expect(thumbs).toHaveCount(9);
  await expect(shelf.locator("img")).toHaveCount(5);
  await shelf.locator("img").evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
  const reads = () => page.evaluate(() => window.__customerPhotoEntryFixture.reads);
  expect((await reads()).map(row => row.id).sort()).toEqual(["sample-0", "sample-1", "sample-2", "sample-3", "sample-4"]);
  expect((await reads()).every(row => row.variant === "thumbnail")).toBe(true);
  await page.screenshot({ path: `output/qa/home-390-${info.project.name}.png`, scale: "css", animations: "disabled" });
  await thumbs.nth(1).click();
  await expect.poll(async () => (await reads()).filter(row => row.variant === "evidence")).toEqual([{ id: "sample-1", variant: "evidence" }]);
  await page.keyboard.press("Escape");
  await expect(thumbs.nth(1)).toBeFocused();
  await page.getByRole("searchbox").fill("예시");
  await expect(thumbs).toHaveCount(0);
  await expect(shelf.getByRole("button", { name: "갤러리", exact: true })).toBeInViewport();
});

test("gallery can narrow the team list to the signed-in employee and restore it", async ({ page }) => {
  await open(page, "?photoSamples");
  await page.getByRole("button", { name: "갤러리", exact: true }).click();
  const filter = page.getByRole("group", { name: "촬영자", exact: true });
  const other = page.getByRole("heading", { name: "동료 직원", exact: true });
  await expect(other).toBeVisible();
  await filter.getByRole("button", { name: "내 사진" }).click();
  await expect(other).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "예시 직원", exact: true })).toBeVisible();
  await filter.getByRole("button", { name: "전체", exact: true }).click();
  await expect(other).toBeVisible();
});

test("clearing recent customers requires confirmation and leaves photos and today's stops untouched", async ({ page }) => {
  await open(page, "?photoSamples");
  const recent = page.locator("[data-photo-list=recent]");
  await expect(recent.getByRole("listitem")).toHaveCount(10);
  page.once("dialog", dialog => dialog.dismiss());
  await openDeliveryPhotoTool(page, "기록 지우기");
  await expect(recent.getByRole("listitem")).toHaveCount(10);
  page.once("dialog", dialog => dialog.accept());
  await openDeliveryPhotoTool(page, "기록 지우기");
  await page.getByRole("button", { name: "최근 거래처", exact: true }).click();
  await expect(recent).toContainText("최근 본 거래처가 없어요.");
  await page.getByRole("button", { name: "오늘 납품처", exact: true }).click();
  await expect(page.locator("[data-photo-list=today] li")).toHaveCount(8);
  await expect(page.getByText("남음 6곳 · 기록완료 2곳", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "오늘 갤러리" })).toContainText("오늘 9장");
  expect(await page.evaluate(() => window.__customerPhotoEntryFixture.writes)).toEqual([]);
});

test("gallery supports return, browser back, forward and restored home", async ({ page }) => {
  await open(page);
  const gallery = page.getByRole("button", { name: "갤러리", exact: true });
  const title = page.getByRole("heading", { name: "납품사진 갤러리", exact: true });
  await gallery.click();
  await expect(title).toBeVisible();
  await page.getByRole("button", { name: "납품사진으로 돌아가기", exact: true }).click();
  await expect(gallery).toBeFocused();
  await gallery.click(); await expect(title).toBeVisible();
  await page.goBack();
  await expect(gallery).toBeFocused();
  await page.goForward(); await expect(title).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "납품사진", exact: true })).toBeVisible();
  await expect(page.locator(".workspace-navigation")).toHaveCount(0);
});

test("settings remain reachable through school mode and a restored customer settings page returns home", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: "앱 설정", exact: true })).toHaveCount(0);
  const modes = page.getByRole("group", { name: "업무 모드" });
  await modes.getByRole("button", { name: "학교", exact: true }).click();
  await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.getByRole("heading", { name: "설정", exact: true })).toBeVisible();
  await modes.getByRole("button", { name: "거래처", exact: true }).click();
  await expect(page.locator(".workspace-navigation")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "설정", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "거래처로 돌아가기" }).click();
  await expect(page.locator("[data-delivery-photo-workspace]")).toBeVisible();
});

test("loading and failed catalogs do not block photos; disabled feature stays hidden", async ({ page }) => {
  for (const query of ["?loading", "?error"]) {
    await open(page, query);
    await expect(page.getByRole("button", { name: "갤러리", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "납품처 관리", exact: true }).click();
    await expect(page.getByRole("button", { name: "거래처 등록", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "전체보기", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "촬영 사진과 저장 상태", exact: true })).toBeEnabled();
  }
  await open(page, "", false);
  await expect(page.getByRole("button", { name: "납품사진", exact: true })).toHaveCount(0);
  await page.getByRole("group", { name: "업무 모드" }).getByRole("button", { name: "학교", exact: true }).click();
  await expect(page.locator(".workspace-navigation")).toBeVisible();
});
