import { openDeliveryPhotoTool } from "../helpers/open-delivery-photo-tool";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { devices, expect, test, type Locator, type Page } from "@playwright/test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import sharp from "sharp";

import { PHASE3_TEST_PINS } from "../../scripts/fixtures/phase3-auth";
import { customerSchema, getCustomerChoseong, normalizeCustomerName } from "../../src/domain/customer";
import { DeliveryPhotoService, deliveryDateKeyInSeoul } from "../../functions/src/delivery-photo/delivery-photo-service";
import { GoogleDeliveryPhotoStorage } from "../../functions/src/delivery-photo/delivery-photo-store";

const project = "demo-onnuriway";
const customerPath = "companies/onnuri/customers";
const routePath = "companies/onnuri/deliveryPhotoRoutes/EMP-DELIVERY";
let initialPhotoId: string;
const names = ["한빛유통", "대전식품", "푸른상회 아주 긴 거래처 이름 현장 확인용", "새봄마트",
  ...Array.from({ length: 16 }, (_, index) => `테스트거래처${index + 1}`)];
const ids = names.map((_, index) => `DP-FIELD-${String(index + 1).padStart(2, "0")}`);
const appName = "delivery-photo-field-e2e";
const db = () => getFirestore(getApps().find((app) => app.name === appName) ?? initializeApp({ projectId: project }, appName));
const now = new Date();
const dateKey = deliveryDateKeyInSeoul(now);

test.setTimeout(120_000);
test.beforeAll(async () => {
  if (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== project
    || !/^(127\.0\.0\.1|localhost):/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")
    || !/^(127\.0\.0\.1|localhost):/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "")) {
    throw new Error("Delivery photo E2E may run only on the demo emulators.");
  }
  const batch = db().batch();
  for (const [index, id] of ids.entries()) {
    const name = names[index]!;
    const registeredPassword = index === 0 ? "00123*" : index === 1 ? "012345678901234567890123456789" : index === 3 ? "7788#" : "";
    const customer = customerSchema.parse({
      customerId: id, companyId: "onnuri", name, normalizedName: normalizeCustomerName(name),
      choseongName: getCustomerChoseong(name), district: "서구", administrativeDong: index === 3 || index === 4 ? "" : "탄방동",
      officialAddress: "", deliveryAddress: index === 2 ? "예시로 12" : "", deliveryPoint: null,
      accessPassword: registeredPassword, accessPasswordState: registeredPassword ? "registered" : index === 4 ? "unknown" : "none", deliveryLocationDescription: "",
      contacts: [], status: "active", noticeType: "none", changeNote: "", revision: 1,
      createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z",
      createdBy: "EMP-ADMIN", updatedBy: "EMP-ADMIN",
    });
    batch.set(db().doc(`${customerPath}/${id}`), { ...customer,
      createdAt: Timestamp.fromDate(new Date(customer.createdAt)),
      updatedAt: Timestamp.fromDate(new Date(customer.updatedAt)) });
  }
  batch.set(db().doc(routePath), { employeeId: "EMP-DELIVERY", customerIds: ids.slice(0, 3),
    revision: 1, updatedAt: Timestamp.fromDate(now), updatedByEmployeeId: "EMP-DELIVERY" });
  await batch.commit();
  // The landing shelf fetches visible thumbnails. Give the seeded record a real
  // image in the demo Storage emulator, including when a worker is restarted.
  await removePilotPhotos([ids[0]!]);
  const sample = await saveGallerySample(ids[0]!, "EMP-DELIVERY", Timestamp.fromDate(now),
    readFileSync("tests/e2e-auth/fixtures/gallery-delivery-cart.jpg"));
  initialPhotoId = sample.photoId;
});

async function openPhotoWorkspace(page: Page) {
  const workspace = page.locator("[data-delivery-photo-workspace]");
  await expect(workspace).toBeVisible();
  await expect(workspace.getByRole("heading", { name: "납품사진", exact: true })).toBeVisible();
  await expect(workspace.getByRole("button", { name: "납품처 관리", exact: true })).toBeVisible();
  // The header is usable while the catalog version and data callables cold
  // start. Wait for the actual list, then for the initial route to settle.
  await expect(workspace.locator("[data-photo-list]")).toBeVisible({ timeout: 30_000 });
  await expect(workspace.getByText("오늘 납품처 불러오는 중", { exact: true })).toBeHidden({ timeout: 30_000 });
}

async function showToday(page: Page) {
  await page.getByRole("button", { name: "오늘 납품처", exact: true }).click();
  await expect(page.locator('[data-photo-list="today"]')).toBeVisible();
}

async function switchWorkspace(page: Page, mode: "customer" | "delivery") {
  await page.getByRole("group", { name: "업무 모드" }).locator(`button[data-mode="${mode}"]`).click();
  if (mode === "customer") await openPhotoWorkspace(page);
  else await expect(page.locator("[data-delivery-photo-workspace]")).toHaveCount(0);
}

const transfers = (page: Page) => page.getByRole("region", { name: "촬영 사진과 저장 상태", exact: true });
async function openTransfers(page: Page) {
  await openDeliveryPhotoTool(page, "촬영 사진과 저장 상태");
  await expect(transfers(page)).toBeVisible();
  return transfers(page);
}

async function closeTransfers(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function expectSaved(page: Page) {
  const panel = await openTransfers(page);
  await expect(panel.getByText("✓ 저장 완료", { exact: true })).toBeVisible({ timeout: 30_000 });
}

async function login(page: Page) {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await page.getByLabel("직원 PIN", { exact: true }).fill(PHASE3_TEST_PINS.delivery);
  await page.getByRole("button", { name: "급식길 시작하기" }).click();
  const trigger = page.getByRole("button", { name: /^업무 모드 변경, 현재 / });
  await expect(trigger.or(page.getByRole("group", { name: "업무 모드" }))).toBeVisible({ timeout: 30_000 });
  if (await trigger.isVisible()) {
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "업무 모드 선택", exact: true });
    await picker.locator('button[data-mode="customer"]').click();
  } else {
    await page.getByRole("group", { name: "업무 모드" }).locator('button[data-mode="customer"]').click();
  }
  await openPhotoWorkspace(page);
}

async function removePilotPhotos(customerIds: readonly string[]) {
  for (const customerId of customerIds) {
    const photos = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", customerId).get();
    if (photos.empty) continue;
    const batch = db().batch(); for (const photo of photos.docs) batch.delete(photo.ref); await batch.commit();
  }
}

async function chooseRowPhoto(page: Page, customerName: string, source: "카메라 촬영" | "앨범 선택", buffer: Buffer, name = "delivery.jpg") {
  if (source === "앨범 선택") {
    await page.getByRole("button", { name: `${customerName} 사진 기록`, exact: true }).click();
    await expect(page.getByRole("dialog", { name: `${customerName} 납품사진`, exact: true })).toBeVisible();
  }
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: source === "앨범 선택" ? "앨범에서 사진 추가" : `${customerName} 카메라 촬영` }).click();
  await (await chooser).setFiles({ name, mimeType: "image/jpeg", buffer });
  if (source === "앨범 선택") await expect(page.getByRole("dialog", { name: `${customerName} 납품사진`, exact: true })).toBeHidden();
}

async function expectImageReady(image: Locator) {
  await expect.poll(() => image.evaluate((element) => element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0)).toBe(true);
}

// Windows WebKit needs a persistent profile for the real IndexedDB/File outbox.
const galleryTest = test.extend({
  serviceWorkers: "block",
  context: async ({ browserName, context, playwright, baseURL }, provide, info) => {
    if (browserName !== "webkit") return provide(context);
    const persistent = await playwright.webkit.launchPersistentContext(info.outputPath("profile"), {
      ...devices["iPhone 13"], serviceWorkers: "block", ...(baseURL && { baseURL }),
    });
    try { await provide(persistent); } finally { await persistent.close(); }
  },
});

async function saveGallerySample(customerId: string, employeeId: string, date: Timestamp, image: Buffer) {
  const bucketName = "demo-onnuriway-delivery-photos.appspot.com";
  if (!/^(?:http:\/\/)?(?:127\.0\.0\.1|localhost):\d+$/.test(process.env.STORAGE_EMULATOR_HOST ?? "")
    || process.env.DELIVERY_PHOTO_BUCKET !== bucketName) throw new Error("Gallery test requires the demo Storage emulator.");
  const staff = await db().doc(`employees/${employeeId}`).get();
  const uid = String(staff.get("firebaseUid"));
  const actor = await db().doc(`authz/${uid}`).get();
  const bucket = getStorage(getApps().find((app) => app.name === appName)!).bucket(bucketName);
  return new DeliveryPhotoService(db(), new GoogleDeliveryPhotoStorage(bucket), () => date).create({
    requestId: randomUUID(), customerId, source: "album", contentType: "image/jpeg", fileBase64: image.toString("base64"),
  }, { uid, employeeId, roleScopes: staff.get("roleScopes"), sessionVersion: actor.get("sessionVersion"),
    permissionsVersion: actor.get("permissionsVersion"), isAdmin: false }, date);
}

galleryTest("the landing shelf resolves only a thumbnail until staff select the photo and restores focus on close", async ({ page }) => {
  const downloads: Array<{ photoId: string; variant: string }> = [];
  const lists: string[] = [];
  page.on("request", request => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/getDeliveryPhoto")) downloads.push(request.postDataJSON().data);
    if (request.url().endsWith("/listDeliveryPhotos")) lists.push(request.postDataJSON().data.scope);
  });
  await login(page);
  const shelf = page.getByRole("region", { name: "오늘 갤러리", exact: true });
  const preview = shelf.getByRole("button", { name: new RegExp(`^${names[0]} .*사진 크게 보기$`) });
  await expectImageReady(preview.locator("img"));
  expect(downloads).toContainEqual(expect.objectContaining({ photoId: initialPhotoId, variant: "thumbnail" }));
  expect(downloads.every(({ variant }) => variant === "thumbnail")).toBe(true);
  await preview.click();
  const viewer = page.getByRole("dialog", { name: `${names[0]} 납품사진 보기`, exact: true });
  await expectImageReady(viewer.getByRole("img"));
  expect(downloads.filter(({ variant }) => variant === "evidence").map(({ photoId }) => photoId)).toEqual([initialPhotoId]);
  expect(lists).toContain("today");
  expect(lists).not.toContain("gallery");
  await expect(viewer.getByRole("button", { name: "사진 삭제" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(preview).toBeFocused();
});

for (const width of [320, 390]) {
  galleryTest(`two-day gallery keeps the inspected photo centered after a confirmed save at ${width}px`, async ({ page }, info) => {
    const company = ids[1]!;
    await removePilotPhotos([company]);
    const portrait = readFileSync("tests/e2e-auth/fixtures/gallery-doorstep.jpg");
    const landscape = readFileSync("tests/e2e-auth/fixtures/gallery-delivery-cart.jpg");
    const yesterday = Timestamp.fromMillis(Date.now() - 86_400_000);
    const seed = (employeeId: string, date: Timestamp, image = landscape) => saveGallerySample(company, employeeId, date, image);
    const old = await seed("EMP-DELIVERY", yesterday, portrait);
    const other = await seed("EMP-SALES-A", Timestamp.now());
    const manifest = JSON.parse(readFileSync(".next/react-loadable-manifest.json", "utf8")) as Record<string, { files: string[] }>;
    const entryAssets = Object.entries(manifest).find(([key]) => key.endsWith("/gallery/delivery-photo-gallery"))![1].files;
    const galleryFiles = entryAssets.filter((file) => Object.values(manifest).filter((entry) => entry.files.includes(file)).length === 1);
    const requests = { galleryAssets: 0, galleryLists: 0, privateImages: [] as Array<{ photoId: string; variant: string }> };
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (galleryFiles.some((file) => path.endsWith("/" + file))) requests.galleryAssets++;
      if (request.method() !== "POST") return;
      if (path.endsWith("/listDeliveryPhotos") && request.postDataJSON()?.data?.scope === "gallery") requests.galleryLists++;
      if (path.endsWith("/getDeliveryPhoto")) requests.privateImages.push(request.postDataJSON().data);
    });
    await login(page);
    await page.setViewportSize({ width, height: 844 });
    await page.getByLabel("납품사진 거래처 검색").fill(names[1]!);
    const gallery = page.getByRole("button", { name: "갤러리", exact: true });
    const management = page.getByRole("button", { name: "납품처 관리", exact: true });
    const entry = await management.evaluate((button) => {
      const field = button.closest("[data-delivery-photo-workspace]")!.querySelector('input[type="search"]')!.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return { gap: box.left - field.right, heightDifference: Math.abs(box.y + box.height / 2 - field.y - field.height / 2) };
    });
    expect(entry.gap).toBeGreaterThan(0);
    expect(entry.heightDifference).toBeLessThan(2);
    const capture = info.project.use.browserName === "chromium" && width === 390;
    const previews = "output/delivery-photo-gallery-local";
    if (capture) {
      mkdirSync(previews, { recursive: true });
      await expect(page.getByRole("button", { name: "납품처 관리", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: `${names[1]} 카메라 촬영` })).toBeEnabled();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await management.locator("..").screenshot({ path: `${previews}/search-entry.png`, animations: "disabled" });
    }
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/createDeliveryPhoto", async (route) => { await pending; await route.continue(); });
    try {
      const started = page.waitForRequest((req) => req.method() === "POST" && req.url().endsWith("/createDeliveryPhoto"));
      await chooseRowPhoto(page, names[1]!, "카메라 촬영", landscape);
      await started;
      await page.getByLabel("납품사진 거래처 검색").fill(names[1]!);
      expect(requests.galleryAssets).toBe(0);
      expect(requests.galleryLists).toBe(0);
      // The shelf may have loaded today's thumbnails before search compacted it.
      expect(requests.privateImages.every(({ photoId, variant }) => variant === "thumbnail"
        && (photoId === other.photoId || photoId === initialPhotoId))).toBe(true);
      requests.privateImages.length = 0;
      await gallery.click();
      const row = page.locator("[data-gallery-row]").filter({ has: page.locator(`[data-photo-id="${old.photoId}"]`) });
      const oldCard = row.locator(`[data-photo-id="${old.photoId}"]`);
      const otherRow = page.locator("[data-gallery-row]").filter({ has: page.locator(`[data-photo-id="${other.photoId}"]`) });
      await expect(row.getByRole("button", { name: /^어제/ })).toBeEnabled({ timeout: 12_000 });
      await row.getByRole("button", { name: /^어제/ }).click();
      await expect(oldCard).toHaveAttribute("data-current", "true");
      await expectImageReady(oldCard.locator("img"));
      await expect(page.locator(".workspace-header")).toHaveCount(0);
      expect(await oldCard.locator("img").evaluate((img: HTMLImageElement) => img.naturalHeight > img.naturalWidth)).toBe(true);
      expect(requests.galleryAssets).toBeGreaterThan(0);
      expect(requests.galleryLists).toBeGreaterThan(0);
      expect(requests.privateImages).toContainEqual(expect.objectContaining({ photoId: old.photoId, variant: "thumbnail" }));
      const geometry = (card: Locator) => card.evaluate((item) => {
        const track = item.parentElement!;
        const a = item.getBoundingClientRect(), b = track.getBoundingClientRect();
        return { error: Math.abs(a.x + a.width / 2 - b.x - b.width / 2), x: a.x, y: a.y, scroll: track.scrollLeft };
      });
      const otherCard = otherRow.locator(`[data-photo-id="${other.photoId}"]`);
      await expectImageReady(otherCard.locator("img"));
      expect(await otherCard.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth > img.naturalHeight)).toBe(true);
      const before = await geometry(oldCard);
      const neighborBefore = await geometry(otherCard);
      expect(before.error).toBeLessThan(1);
      const count = await row.locator("[data-photo-id]").count();
      await oldCard.evaluate((card, previousCount) => {
        const track = card.parentElement!;
        let frames = 0, worst = 0;
        const sample = () => {
          if (!card.isConnected) return;
          if (track.children.length > previousCount) {
            const a = card.getBoundingClientRect(), b = track.getBoundingClientRect();
            worst = Math.max(worst, Math.abs(a.x + a.width / 2 - b.x - b.width / 2));
            if (++frames === 20) { card.setAttribute("data-measured-drift", String(worst)); return; }
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, count);
      const saved = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/createDeliveryPhoto") && res.ok());
      release();
      const registered = (await (await saved).json()).result;
      await expect(row.locator("[data-photo-id]")).toHaveCount(count + 1);
      await expect(oldCard).toHaveAttribute("data-current", "true");
      await expect(row.getByRole("button", { name: /^어제/ })).toHaveAttribute("aria-pressed", "true");
      const after = await geometry(oldCard);
      await expect(oldCard).toHaveAttribute("data-measured-drift", /.+/);
      const worst = Number(await oldCard.getAttribute("data-measured-drift"));
      expect(worst).toBeLessThan(1);
      expect(after.error).toBeLessThan(1);
      expect(Math.abs(after.x - before.x)).toBeLessThan(1);
      expect(Math.abs(after.y - before.y)).toBeLessThan(1);
      expect(after.scroll).toBeGreaterThan(before.scroll + 100);
      expect(await geometry(otherCard)).toEqual(neighborBefore);
      console.info(`${info.project.use.browserName} ${width}px: center error ${before.error} -> ${after.error}px, 20-frame max ${worst}px, neighboring track shift 0px`);
      await info.attach("gallery-centering", { contentType: "application/json", body: JSON.stringify({ width, before, after, neighborBefore }) });
      if (capture) await page.screenshot({ path: `${previews}/staff-gallery.png` });
      await page.getByRole("button", { name: "업체 찾기" }).click();
      await page.getByRole("dialog").getByLabel("업체 찾기").fill("ㄷㅈㅅㅍ");
      await page.getByRole("dialog").getByRole("button", { name: new RegExp(names[1]!) }).click();
      const compare = page.getByRole("dialog", { name: names[1]!, exact: true });
      await expect(compare.getByRole("region", { name: /^오늘/ }).locator("[data-photo-id]")).toHaveCount(2);
      await expect(compare.getByRole("region", { name: /^어제/ }).locator(`[data-photo-id="${old.photoId}"]`)).toBeVisible();
      if (capture) {
        const todayTrack = compare.getByRole("region", { name: /^오늘/ });
        await todayTrack.getByRole("button", { name: "다음 사진" }).click();
        await expect(todayTrack.locator(`[data-photo-id="${other.photoId}"]`)).toHaveAttribute("data-current", "true");
        await expectImageReady(todayTrack.locator("[data-current=true] img"));
        await expectImageReady(compare.getByRole("region", { name: /^어제/ }).locator("[data-current=true] img"));
        await page.screenshot({ path: `${previews}/customer-comparison.png` });
      }
      await compare.locator(`[data-photo-id="${old.photoId}"]`).click();
      const enlarged = page.getByRole("dialog", { name: `${names[1]} 납품사진 보기` });
      await expectImageReady(enlarged.locator("img").first());
      const inspectedUrl = await enlarged.locator("img").first().getAttribute("src");
      const additional = await seed("EMP-SALES-A", Timestamp.now());
      await page.evaluate(() => document.dispatchEvent(new Event("resume")));
      await expect(compare.locator(`[data-photo-id="${additional.photoId}"]`)).toBeAttached();
      await expect(enlarged.locator("img").first()).toHaveAttribute("src", inspectedUrl!);
      await page.goBack();
      await expect(compare).toBeVisible();
      await page.goBack();
      await expect(oldCard).toHaveAttribute("data-current", "true");
      const slides = row.locator("[data-photo-id]");
      const photoIds = await slides.evaluateAll((items) => items.map((item) => item.getAttribute("data-photo-id")));
      const oldest = photoIds.indexOf(old.photoId);
      const newest = photoIds.indexOf(registered.photoId);
      expect(newest).toBe(0);
      expect(oldest).toBeGreaterThan(newest);
      for (let index = oldest - 1; index >= newest; index--) {
        await row.getByRole("button", { name: "이전 사진" }).click();
        await expect(slides.nth(index)).toHaveAttribute("data-current", "true");
      }
      await expect(row.getByRole("button", { name: /^오늘/ })).toHaveAttribute("aria-pressed", "true");
      await slides.first().getByRole("button", { name: /크게 보기/ }).press("ArrowRight");
      await expect(slides.nth(1)).toHaveAttribute("data-current", "true");
      await row.getByRole("button", { name: /^어제/ }).click();
      await expect(oldCard).toHaveAttribute("data-current", "true");
      await page.goBack();
      await expect(gallery).toBeFocused();
      await expect(page.getByLabel("납품사진 거래처 검색")).toHaveValue(names[1]!);
    } finally { release(); await removePilotPhotos([company]); }
  });
}

galleryTest("two-day gallery keeps yesterday in place when a company's first photo today arrives during comparison", async ({ page }, info) => {
  const company = ids[3]!;
  await removePilotPhotos([company]);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const yesterday = Timestamp.fromMillis(Date.now() - 86_400_000);
  const previous = await saveGallerySample(company, "EMP-DELIVERY", yesterday, readFileSync("tests/e2e-auth/fixtures/gallery-doorstep.jpg"));
  await page.route("**/listDeliveryPhotos", async (route) => {
    const query = route.request().postDataJSON()?.data;
    if (query?.scope === "gallery" && !query.customerId && query.deliveryDateKey === previous.deliveryDateKey) await hold;
    await route.continue();
  });
  try {
    await login(page);
    await page.getByRole("button", { name: "갤러리", exact: true }).click();
    await page.getByRole("button", { name: "업체 찾기" }).click();
    await page.getByRole("dialog").getByLabel("업체 찾기").fill(names[3]!);
    await page.getByRole("dialog").getByRole("button", { name: new RegExp(names[3]!) }).click();
    const comparison = page.getByRole("dialog", { name: names[3]!, exact: true });
    await expect(comparison.getByText("등록된 사진이 없습니다.")).toBeVisible();
    const yesterdayCard = comparison.locator(`[data-photo-id="${previous.photoId}"]`);
    await expectImageReady(yesterdayCard.locator("img"));
    const before = await yesterdayCard.boundingBox();
    const saved = await saveGallerySample(company, "EMP-SALES-A", Timestamp.now(), readFileSync("tests/e2e-auth/fixtures/gallery-delivery-cart.jpg"));
    await page.evaluate(() => document.dispatchEvent(new Event("resume")));
    await expect(comparison.locator(`[data-photo-id="${saved.photoId}"]`)).toBeVisible();
    await expect(yesterdayCard).toHaveAttribute("data-current", "true");
    const after = await yesterdayCard.boundingBox();
    expect(Math.abs(after!.x - before!.x)).toBeLessThan(1);
    expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
    console.info(`${info.project.use.browserName}: yesterday's company photo moved ${after!.x - before!.x}px horizontally and ${after!.y - before!.y}px vertically`);
    await comparison.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(comparison).toBeHidden();
    await page.getByRole("button", { name: "업체 찾기" }).click();
    await page.getByRole("dialog").getByLabel("업체 찾기").fill(names[3]!);
    await page.getByRole("dialog").getByRole("button", { name: new RegExp(names[3]!) }).click();
    await expect(comparison.getByRole("region").first()).toHaveAccessibleName(/^오늘/);
  } finally { release(); await removePilotPhotos([company]); }
});

galleryTest("two-day gallery discards a late list across Seoul midnight and separates empty, failed and single-photo days", async ({ page }) => {
  const start = deliveryDateKeyInSeoul(new Date());
  const offset = (days: number) => new Date(Date.parse(start + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
  const yesterday = offset(-1), tomorrow = offset(1);
  const weekday = new Intl.DateTimeFormat("ko-KR", { weekday: "short", timeZone: "UTC" });
  const shortDate = (date: string) => `${date.slice(5, 7)}월 ${date.slice(8)}일 (${weekday.format(new Date(date))})`;
  let day = start;
  let fail = true;
  let removed = false;
  const record = (date: string, name: string) => ({
    photoId: randomUUID(), customerId: ids[1]!, deliveryDateKey: date, source: "camera", createdByName: name, createdByEmployeeId: "SYNTHETIC",
    createdAt: new Date(date + "T10:00:00+09:00").toISOString(), expiresAt: offset(6) + "T12:00:00.000Z", thumbnail: { width: 320, height: 240 },
  });
  const retained = record(start, "테스트 등록자");
  const expired = record(yesterday, "범위 밖 등록자");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  let requested = false;
  await page.route("**/getDeliveryPhotoDay", (route) => route.fulfill({ json: { result: { deliveryDateKey: day, customerIds: [], revision: null, isOverride: false } } }));
  await page.route("**/listDeliveryPhotos", async (route) => {
    const input = route.request().postDataJSON()?.data;
    if (!input) return route.continue();
    if (input.scope === "today") return route.fulfill({ json: { result: { scope: "today", deliveryDateKey: day,
      photos: day === start ? [retained] : [], customers: [], truncated: false } } });
    if (input.deliveryDateKey === yesterday) { requested = true; await wait; }
    else if (fail) return route.fulfill({ status: 503, json: { error: { status: "UNAVAILABLE", message: "Temporary test error" } } });
    return route.fulfill({ json: { result: { scope: "gallery", deliveryDateKey: input.deliveryDateKey, customerId: null,
      nextCursor: null, photos: input.deliveryDateKey === yesterday ? [expired] : input.deliveryDateKey === start && !removed ? [retained] : [] } } });
  });
  try {
    await login(page);
    await page.clock.install({ time: new Date(start + "T23:59:00+09:00") });
    await page.getByRole("button", { name: "갤러리", exact: true }).click();
    await expect.poll(() => requested).toBe(true);
    const row = page.getByRole("region", { name: retained.createdByName, exact: true });
    await expect(row.locator(`[data-photo-id="${retained.photoId}"]`)).toBeVisible();
    await expect(row.getByRole("button", { name: "다음 사진" })).toHaveCount(0);
    day = tomorrow;
    await page.clock.fastForward(61_000);
    await expect(page.getByRole("alert").filter({ hasText: "어제" })).toBeVisible();
    const stale = page.waitForResponse((response) => response.url().endsWith("/listDeliveryPhotos")
      && response.request().method() === "POST" && response.request().postDataJSON()?.data?.deliveryDateKey === yesterday);
    release();
    await stale;
    await page.clock.runFor(32);
    await expect(page.getByText(expired.createdByName)).toHaveCount(0);
    await expect(page.getByText("어제와 오늘 등록된 납품사진이 없습니다.")).toHaveCount(0);
    fail = false;
    await page.getByRole("alert").filter({ hasText: "어제" }).getByRole("button", { name: "다시 시도", exact: true }).click();
    const dates = row.getByRole("group", { name: "등록일 선택" });
    await expect(dates.getByRole("button", { name: `어제 ${shortDate(start)}` })).toHaveAttribute("aria-pressed", "true");
    await expect(dates.getByRole("button", { name: `오늘 ${shortDate(tomorrow)}` })).toBeDisabled();
    await expect(row.locator("[data-photo-id]")).toHaveCount(1);
    await expect(page.getByText(/서울\s*기준\s*등록일/)).toHaveCount(0);
    removed = true;
    await page.clock.fastForward(60_000);
    await expect(page.getByText("어제와 오늘 등록된 납품사진이 없습니다.")).toBeVisible();
  } finally { release(); }
});


async function auditEditorActions(page: Page, trigger: string, title: string, output: string, name: string) {
  await page.setViewportSize({ width: 360, height: 840 });
  await openDeliveryPhotoTool(page, trigger);
  const editor = page.getByRole("dialog", { name: title, exact: true });
  const cancel = editor.getByRole("button", { name: "취소", exact: true });
  const save = editor.getByRole("button", { name: "저장", exact: true });
  await expect(save).toBeDisabled();
  await expect(cancel).toBeEnabled();
  const disabledAppearance = await save.evaluate((button) => ({ opacity: Number(getComputedStyle(button).opacity), shadow: getComputedStyle(button).boxShadow }));
  expect(disabledAppearance.opacity).toBeLessThan(1);
  expect(disabledAppearance.shadow).toBe("none");
  await editor.getByRole("button", { name: / 위로 이동$/u }).nth(1).click();
  await expect(save).toBeEnabled();
  const appearances = await Promise.all([cancel, save].map((button) => button.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, shadow: style.boxShadow, opacity: Number(style.opacity) };
  })));
  expect(appearances[0]!.background).toBe("rgb(255, 255, 255)");
  expect(appearances[1]!.background).not.toBe(appearances[0]!.background);
  expect(appearances.every((style) => style.shadow !== "none" && style.opacity === 1)).toBe(true);
  await cancel.focus();
  await page.keyboard.press("Tab");
  await expect(save).toBeFocused();
  expect(await save.evaluate((button) => button.matches(":focus-visible") && Number.parseFloat(getComputedStyle(button).outlineWidth) >= 2)).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(cancel).toBeFocused();
  expect(await cancel.evaluate((button) => button.matches(":focus-visible") && Number.parseFloat(getComputedStyle(button).outlineWidth) >= 2)).toBe(true);
  const saveBox = await save.boundingBox();
  expect(saveBox).not.toBeNull();
  await page.mouse.move(saveBox!.x + saveBox!.width / 2, saveBox!.y + saveBox!.height / 2);
  await page.mouse.down();
  try {
    expect(await save.evaluate((button) => getComputedStyle(button).boxShadow)).not.toBe(appearances[1]!.shadow);
  } finally {
    await page.mouse.move(1, 1);
    await page.mouse.up();
  }
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(editor).toBeVisible();
  for (const width of [320, 360, 390, 412]) {
    await page.setViewportSize({ width, height: 840 });
    for (const textSize of [100, 200]) {
      await page.evaluate((value) => { document.documentElement.style.fontSize = String(value) + "%"; }, textSize);
      const metrics = await editor.evaluate((dialog) => {
        const buttons = Array.from(dialog.querySelectorAll("button")).filter((button) => ["취소", "저장"].includes(button.textContent?.trim() ?? ""));
        const outer = dialog.getBoundingClientRect();
        const boxes = buttons.map((button) => {
          const box = button.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return { left: box.left, right: box.right, width: box.width, height: box.height,
            hit: hit === button || button.contains(hit), textFits: button.scrollWidth <= button.clientWidth + 1 };
        });
        return { boxes, centered: Math.abs((boxes[0]!.left + boxes[1]!.right) / 2 - (outer.left + outer.width / 2)),
          gap: boxes[1]!.left - boxes[0]!.right, dialogFits: dialog.scrollWidth <= dialog.clientWidth + 1,
          pageFits: document.documentElement.scrollWidth <= innerWidth };
      });
      const context = JSON.stringify({ title, width, textSize, metrics });
      expect(metrics.boxes, context).toHaveLength(2);
      expect(metrics.centered, context).toBeLessThan(1);
      expect(metrics.gap, context).toBeGreaterThanOrEqual(8);
      expect(metrics.dialogFits, context).toBe(true);
      expect(metrics.pageFits, context).toBe(true);
      for (const box of metrics.boxes) {
        expect(Math.abs(box.width - 128), context).toBeLessThan(.5);
        expect(box.height, context).toBeGreaterThanOrEqual(48);
        expect(box.hit, context).toBe(true);
        expect(box.textFits, context).toBe(true);
      }
      await page.screenshot({ path: output + "/" + name + "-" + width + "-text-" + textSize + ".png" });
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
  await page.setViewportSize({ width: 390, height: 840 });
  await editor.getByRole("button", { name: / 아래로 이동$/u }).first().click();
  await expect(save).toBeDisabled();
  await cancel.click();
  await expect(editor).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.history.state?.onnuriwaySheet ?? null)).toBeNull();
}

async function saveEditorWithBusyAudit(page: Page, editor: Locator, endpoint: string) {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const pattern = "**/" + endpoint;
  await page.route(pattern, async (route) => { await pending; await route.continue(); });
  try {
    await editor.getByRole("button", { name: "저장", exact: true }).click();
    await expect(editor.getByRole("button", { name: "저장 중", exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "취소", exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "닫기", exact: true })).toBeDisabled();
    expect(await editor.getByRole("button", { name: "저장 중", exact: true }).evaluate((button) => button.closest("[aria-busy]")?.getAttribute("aria-busy"))).toBe("true");
    release();
    await expect(editor).toHaveCount(0);
  } finally {
    release();
    await page.unroute(pattern);
  }
}

test("field action layout audit and customer detail history use one customer scope", async ({ page }) => {
  await login(page);
  const output = "output/playwright/ui-renewal/customer-photo-field";
  mkdirSync(output, { recursive: true });
  const name = names[2]!;
  const info = page.getByRole("button", { name: `${name} 사진 기록` });
  const camera = page.getByRole("button", { name: `${name} 카메라 촬영` });
  const directions = page.getByRole("link", { name: `${name} 납품지 길안내`, exact: true });
  await expect(camera).toBeVisible();
  await expect(camera.locator("svg")).toBeVisible();
  await expect(directions).toBeVisible();
  await expect(info).not.toContainText("예시로 12");
  expect((await camera.boundingBox())!.x).toBeLessThan((await directions.boundingBox())!.x);
  const cameraAlignment = await camera.evaluate((button) => {
    const icon = button.querySelector("svg")!;
    const outer = button.getBoundingClientRect();
    const inner = icon.getBoundingClientRect();
    return { x: Math.abs(inner.left + inner.width / 2 - (outer.left + outer.width / 2)),
      y: Math.abs(inner.top + inner.height / 2 - (outer.top + outer.height / 2)) };
  });
  expect(cameraAlignment.x).toBeLessThan(1);
  expect(cameraAlignment.y).toBeLessThan(1);
  const manage = page.getByRole("button", { name: "납품처 관리", exact: true });
  await expect(manage).toHaveAttribute("aria-haspopup", "dialog");
  expect((await manage.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  for (const width of [320, 360, 390, 412]) {
    await page.setViewportSize({ width, height: 840 });
    for (const zoom of [100, 200]) {
      await page.evaluate((value) => { document.documentElement.style.fontSize = `${value}%`; }, zoom);
      await info.scrollIntoViewIfNeeded();
      const metrics = await info.evaluate((button) => {
        const row = button.closest("li")!;
        const controls = Array.from(row.querySelectorAll("button, a[href]"));
        const boxes = controls.slice(0, 3).map((item) => {
          const rect = item.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return { width: rect.width, height: rect.height, hit: hit === item || item.contains(hit) };
        });
        return { boxes, rowFits: row.scrollWidth <= row.clientWidth, pageFits: document.documentElement.scrollWidth <= innerWidth };
      });
      expect(metrics.rowFits, JSON.stringify({ width, zoom, metrics })).toBe(true);
      expect(metrics.pageFits).toBe(true);
      expect(metrics.boxes).toHaveLength(3);
      for (const box of metrics.boxes) {
        expect(box.width).toBeGreaterThanOrEqual(48);
        expect(box.height).toBeGreaterThanOrEqual(48);
        expect(box.hit).toBe(true);
      }
      await page.screenshot({ path: `${output}/delivery-photo-${width}-${zoom}.png` });
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
  await page.setViewportSize({ width: 390, height: 840 });
  await auditEditorActions(page, "내 납품처", "내 납품처 편집", output, "route-editor");
  await auditEditorActions(page, "오늘 납품처", "오늘 순서 편집", output, "day-editor");
  const customerLists: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/listDeliveryPhotos")
      && request.postDataJSON()?.data?.scope === "customer") customerLists.push(request.postDataJSON().data);
  });
  await info.click();
  const menu = page.getByRole("dialog", { name: `${name} 납품사진`, exact: true });
  await expect(menu.getByRole("group", { name: "사진 기록 날짜" })).toBeVisible();
  expect(customerLists).toEqual([{ scope: "customer", customerId: ids[2], limit: 30 }]);
  customerLists.length = 0;
  await expect(menu.getByRole("button", { name: "앨범에서 사진 추가" })).toBeVisible();
  await menu.getByRole("button", { name: "거래처 상세정보" }).click();
  const detail = page.getByRole("dialog", { name, exact: true });
  await expect(detail).toBeVisible();
  const summary = detail.getByRole("button", { name: /납품사진 기록,/u });
  await expect(detail.getByRole("button", { name: `${name} 납품사진 기록하기`, exact: true })).toBeEnabled();
  await expect(summary).toContainText("최근 7일");
  await page.screenshot({ path: `${output}/customer-detail-history-390.png` });
  await summary.click();
  const history = page.getByRole("dialog", { name: `${name} 납품사진` });
  await expect(history).toBeVisible();
  const dates = history.getByRole("group", { name: "사진 기록 날짜" }).getByRole("button");
  await expect(dates.first()).toBeVisible();
  expect(await dates.evaluateAll((buttons) => buttons.every((button) => {
    const style = getComputedStyle(button);
    return button.getBoundingClientRect().height >= 44 && button.getBoundingClientRect().width >= 44
      && Number.parseFloat(style.borderRadius) <= 12;
  }))).toBe(true);
  expect(customerLists).toEqual([{ scope: "customer", customerId: ids[2], limit: 30 }]);
  await page.screenshot({ path: `${output}/customer-history-390.png` });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  expect(await history.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: `${output}/customer-history-390-200.png` });
});

test("camera and album uploads stay non-blocking and merge only server-confirmed metadata", async ({ page }) => {
  await removePilotPhotos([ids[1]!, ids[2]!, ids[3]!]);
  const errors: string[] = []; const warnings: string[] = []; const directWrites: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") warnings.push(message.text()); });
  await login(page);
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes(":9199") || /documents:commit/u.test(url)) directWrites.push(url);
  });
  const oriented = await sharp({ create: { width: 1_200, height: 800, channels: 3, background: "#a7c5b1" } })
    .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: "private-exif-marker" } } }).jpeg().toBuffer();
  const regular = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#7da6be" } }).jpeg().toBuffer();
  const requests: Array<{ requestId: string; customerId: string; source: string; contentType: string; fileBase64: string }> = [];
  let releaseFirst!: () => void; const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let callIndex = 0;
  await page.route("**/createDeliveryPhoto", async (route) => {
    const body = route.request().postDataJSON() as { data: typeof requests[number] };
    requests.push(body.data); const current = callIndex; callIndex += 1;
    if (current === 0) await firstGate;
    await route.continue().catch((error: unknown) => { if (!/already handled|closed/i.test(String(error))) throw error; });
  });
  try {
    const search = page.getByRole("searchbox", { name: "납품사진 거래처 검색" });
    await search.fill("새봄");
    await page.getByRole("button", { name: "새봄마트 사진 기록" }).click();
    const unsupportedChooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "앨범에서 사진 추가" }).click();
    await (await unsupportedChooser).setFiles({ name: "unsupported.heic", mimeType: "image/heic", buffer: Buffer.from("unsupported") });
    await expect((await openTransfers(page)).getByText(/사진 파일 형식이 실제 내용과 맞지 않아요/u)).toBeVisible();
    await closeTransfers(page);
    await search.fill("");

    const cancelledChooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "대전식품 카메라 촬영" }).click();
    await cancelledChooser;
    await page.getByLabel("납품사진 카메라 촬영").dispatchEvent("cancel");
    const firstChooser = page.waitForEvent("filechooser");
    const cameraButton = page.getByRole("button", { name: "대전식품 카메라 촬영" });
    let rapidChooserCount = 0; const countRapidChooser = () => { rapidChooserCount += 1; };
    page.on("filechooser", countRapidChooser);
    await cameraButton.click(); await cameraButton.click();
    await (await firstChooser).setFiles({ name: "oriented.jpg", mimeType: "image/jpeg", buffer: oriented });
    await expect.poll(() => rapidChooserCount).toBe(1); page.off("filechooser", countRapidChooser);
    await expect.poll(() => requests.length).toBe(1);
    await expect((await openTransfers(page)).getByText("사진 등록 중", { exact: true })).toBeVisible();
    await closeTransfers(page);
    await search.fill("새봄"); await expect(page.getByRole("button", { name: "새봄마트 사진 기록" })).toBeVisible(); await search.fill("");

    await chooseRowPhoto(page, names[2]!, "앨범 선택", regular, "album.jpg");
    await expect(page.getByText("남음 1곳 · 기록완료 2곳")).toBeVisible({ timeout: 30_000 });
    releaseFirst();
    await expect(page.getByText("남음 0곳 · 기록완료 3곳")).toBeVisible({ timeout: 30_000 });
    expect(requests.slice(0, 2).map((request) => request.source)).toEqual(["camera", "album"]);
    expect(requests[0]).toMatchObject({ customerId: ids[1], contentType: "image/webp" });
    expect(requests[0]).not.toHaveProperty("thumbnail");
    const transportMetadata = await sharp(Buffer.from(requests[0]!.fileBase64, "base64")).metadata();
    expect(transportMetadata).toMatchObject({ format: "webp", width: 800, height: 1_200 });
    expect(transportMetadata.exif).toBeUndefined(); expect(transportMetadata.orientation).toBeUndefined();

    await search.fill("");
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", regular, "additional.jpg");
    await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toContainText("2장", { timeout: 30_000 });
    await page.reload();
    await openPhotoWorkspace(page);
    await showToday(page);
    await expect(page.getByText("남음 0곳 · 기록완료 3곳")).toBeVisible();
    await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toContainText("2장");
    const persisted = await page.evaluate(async () => ({
      local: Object.values(localStorage).join("\n"), session: Object.values(sessionStorage).join("\n"),
      databases: typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((item) => item.name ?? "") : [],
      caches: "caches" in window ? await caches.keys() : [],
    }));
    expect(`${persisted.local}\n${persisted.session}`).not.toMatch(/fileBase64|delivery-photo.*(?:job|requestId)|data:image/iu);
    expect(persisted.databases).toContain("onnuriway:private:delivery-photo-outbox:v1");
    expect(persisted.caches.some((name) => /delivery-photo.*upload/iu.test(name))).toBe(false);
    expect(directWrites).toEqual([]); expect(errors).toEqual([]); expect(warnings).toEqual([]);
  } finally {
    releaseFirst(); await page.unroute("**/createDeliveryPhoto"); await removePilotPhotos([ids[1]!, ids[2]!, ids[3]!]);
  }
});

test("P0: unreadable native files keep capture available without sending empty photos", async ({ page }) => {
  await removePilotPhotos([ids[1]!]); await login(page);
  let requests = 0;
  page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/createDeliveryPhoto")) requests++; });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await chooseRowPhoto(page, "대전식품", "카메라 촬영", Buffer.alloc(0), `empty-${attempt}.jpg`);
      await expect(page.getByRole("button", { name: "대전식품 카메라 촬영" })).toBeEnabled();
    }
    expect(requests).toBe(0);
    const buffer = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#82a4b2" } }).jpeg().toBuffer();
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer);
    await expectSaved(page);
    expect(requests).toBe(1);
  } finally { await removePilotPhotos([ids[1]!]); }
});

test("P0: three user-triggered angles preview locally while two uploads wait for server confirmation", async ({ page }) => {
  await removePilotPhotos([ids[1]!]); await login(page);
  const buffer = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#82a4b2" } }).jpeg().toBuffer();
  const requests: Array<{ requestId: string; fileBase64: string }> = [];
  const downloads: { photoId: string; variant: string }[] = [];
  let choosers = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/getDeliveryPhoto")) downloads.push(request.postDataJSON().data);
  });
  const expectLocalOnly = () => expect(downloads.every(({ photoId, variant }) =>
    photoId === initialPhotoId && variant === "thumbnail")).toBe(true);
  page.on("filechooser", () => { choosers++; });
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/createDeliveryPhoto", async (route) => { requests.push(route.request().postDataJSON().data); await gate; await route.continue().catch(() => undefined); });
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer);
    const panel = await openTransfers(page);
    await expect(panel.locator("img")).toHaveCount(1); await expectImageReady(panel.locator("img").first());
    expect(await panel.locator("img").first().getAttribute("src")).toMatch(/^blob:/);
    await panel.getByRole("button", { name: "촬영 사진 1 크게 보기" }).click();
    const viewer = page.getByRole("dialog", { name: "촬영 사진 확인", exact: true });
    await expectImageReady(viewer.getByRole("img"));
    expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
    await viewer.getByRole("button", { name: "확인", exact: true }).click();
    expectLocalOnly(); expect(choosers).toBe(1);
    await closeTransfers(page);
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer, "angle-two.jpg");
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer, "angle-three.jpg");
    await expect(page.getByRole("button", { name: "대전식품 카메라 촬영" })).toBeDisabled();
    await openTransfers(page);
    await expect(panel.locator("img")).toHaveCount(3);
    await expect.poll(() => requests.length).toBe(2);
    await expect(panel.getByText("✓ 저장 완료", { exact: true })).toHaveCount(0);
    expect(choosers).toBe(3); expectLocalOnly();
    release(); await expect(panel.getByText("✓ 저장 완료", { exact: true })).toHaveCount(3, { timeout: 30_000 });
    expect(new Set(requests.map((request) => request.requestId)).size).toBe(3);
    await closeTransfers(page);
    await expect(page.getByRole("button", { name: "대전식품 카메라 촬영" })).toBeEnabled();
    const confirmed = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[1]).get();
    expect(confirmed.size).toBe(3);
    const allowed = new Set([initialPhotoId, ...confirmed.docs.map((photo) => photo.id)]);
    expect(downloads.every(({ photoId, variant }) => variant === "thumbnail" && allowed.has(photoId))).toBe(true);
    await page.setViewportSize({ width: 320, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(accessibility.violations).toEqual([]);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.screenshot({ path: "output/playwright/delivery-photo-p0-angles.png", fullPage: true });
  } finally { release(); await page.unroute("**/createDeliveryPhoto"); await removePilotPhotos([ids[1]!]); }
});

test("P0: a reload recovers the same photo and request without waiting for the closed tab's lease", async ({ page }) => {
  await removePilotPhotos([ids[1]!]); await login(page);
  const buffer = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#b6caaa" } }).jpeg().toBuffer();
  const requests: Array<{ requestId: string; fileBase64: string }> = [];
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/createDeliveryPhoto", async (route) => {
    requests.push(route.request().postDataJSON().data);
    if (requests.length === 1) await gate;
    await route.continue().catch(() => undefined);
  });
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer);
    await expect.poll(() => requests.length).toBe(1);
    await page.reload();
    await openPhotoWorkspace(page);
    await expectSaved(page);
    expect(requests[1]).toEqual(requests[0]);
    const photos = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[1]).get();
    expect(photos.size).toBe(1);
  } finally { release(); await page.unroute("**/createDeliveryPhoto"); await removePilotPhotos([ids[1]!]); }
});

test("P0: retry after a committed response is lost retains the request and never duplicates the photo", async ({ page }) => {
  await removePilotPhotos([ids[1]!]); await login(page);
  const buffer = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#adc4d3" } }).jpeg().toBuffer();
  const requests: Array<{ requestId: string; fileBase64: string }> = [];
  await page.route("**/createDeliveryPhoto", async (route) => {
    requests.push(route.request().postDataJSON().data);
    if (requests.length === 1) { await route.fetch(); await route.abort("failed"); }
    else await route.continue();
  });
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer);
    await expectSaved(page);
    expect(requests.length).toBeGreaterThanOrEqual(2); expect(requests[1]).toEqual(requests[0]);
    const photos = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[1]).get();
    expect(photos.size).toBe(1);
  } finally { await page.unroute("**/createDeliveryPhoto"); await removePilotPhotos([ids[1]!]); }
});

test("P0: switching workspace during native file copying preserves the photo", async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "slow-copy.jpg") await new Promise((resolve) => setTimeout(resolve, 1_000));
      return original.call(this);
    };
  });
  await removePilotPhotos([ids[1]!]); await login(page);
  const buffer = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#82a4b2" } }).jpeg().toBuffer();
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", buffer, "slow-copy.jpg");
    await switchWorkspace(page, "delivery");
    await expect.poll(async () => (await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[1]).get()).size, { timeout: 30_000 }).toBe(1);
    await switchWorkspace(page, "customer");
    await expectSaved(page);
  } finally { await removePilotPhotos([ids[1]!]); }
});

test("Safari-style PNG fallback and late picker change save camera and album photos through the server", async ({ page }) => {
  await removePilotPhotos([ids[3]!]);
  const requests: Array<{ contentType: string; source: string; customerId: string }> = [];
  try {
    await login(page);
    await page.evaluate(() => {
      const native = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        if (type === "image/webp") return native.call(this, callback, "image/png");
        return native.call(this, callback, type, quality);
      };
    });
    page.on("request", (request) => {
      if (request.url().endsWith("/createDeliveryPhoto")) {
        requests.push((request.postDataJSON() as { data: typeof requests[number] }).data);
      }
    });
    const regular = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#7da6be" } }).jpeg().toBuffer();
    const search = page.getByRole("searchbox", { name: "납품사진 거래처 검색" });
    await search.fill("새봄");
    for (const source of ["camera", "album"] as const) {
      if (source === "album") await page.getByRole("button", { name: "새봄마트 사진 기록" }).click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: source === "camera" ? "새봄마트 카메라 촬영" : "앨범에서 사진 추가" }).click();
      const picker = await chooser;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForTimeout(850);
      await picker.setFiles({ name: `${source}.jpg`, mimeType: "image/jpeg", buffer: regular });
      await expect.poll(() => requests.length).toBe(source === "camera" ? 1 : 2);
      await expect(page.getByRole("button", { name: "새봄마트 사진 기록" })).toContainText(`${source === "camera" ? 1 : 2}장`, { timeout: 30_000 });
    }
    expect(requests.map(({ customerId, source, contentType }) => ({ customerId, source, contentType }))).toEqual([
      { customerId: ids[3], source: "camera", contentType: "image/jpeg" },
      { customerId: ids[3], source: "album", contentType: "image/jpeg" },
    ]);
    const stored = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[3]).get();
    expect(stored.docs).toHaveLength(2);
    expect(stored.docs.every((photo) => photo.get("evidence.contentType") === "image/webp")).toBe(true);
  } finally {
    await removePilotPhotos([ids[3]!]);
  }
});

test("recent customer history lazily relays thumbnails and only the selected evidence", async ({ page }) => {
  await removePilotPhotos([ids[1]!]);
  const errors: string[] = []; const warnings: string[] = []; const directWrites: string[] = [];
  const listInputs: Array<{ scope?: string; customerId?: string; limit?: number; deliveryDateKey?: string }> = [];
  const getInputs: Array<{ photoId?: string; variant?: string }> = [];
  const listResults: Array<{ scope?: string; customerId?: string; photos?: Array<{ photoId: string; createdAt: string }> }> = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") warnings.push(message.text()); });
  await login(page);
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes(":9199") || /documents:commit/u.test(url)) directWrites.push(url);
    const input = (request.postDataJSON() as { data?: unknown } | null)?.data;
    if (url.endsWith("/listDeliveryPhotos")) listInputs.push(input as typeof listInputs[number]);
    if (url.endsWith("/getDeliveryPhoto")) getInputs.push(input as typeof getInputs[number]);
  });
  page.on("response", async (response) => {
    if (!response.url().endsWith("/listDeliveryPhotos")) return;
    try {
      const body = await response.json() as { data?: unknown; result?: unknown };
      const result = (body.data ?? body.result) as typeof listResults[number];
      if (result?.scope === "customer" && result.customerId === ids[1]) listResults.push(result);
    } catch { /* A failed response remains visible through the UI assertion. */ }
  });
  await page.evaluate(() => {
    const audit = { created: [] as string[], revoked: [] as string[] };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    Object.assign(window, { __deliveryPhotoBlobAudit: audit });
    URL.createObjectURL = (blob) => { const url = create(blob); audit.created.push(url); return url; };
    URL.revokeObjectURL = (url) => { audit.revoked.push(url); revoke(url); };
  });
  const landscape = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#7da6be" } }).jpeg().toBuffer();
  const portrait = await sharp({ create: { width: 640, height: 960, channels: 3, background: "#8aa47a" } }).jpeg().toBuffer();
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", landscape, "history-1.jpg");
    await expect(page.getByText("남음 1곳 · 기록완료 2곳")).toBeVisible({ timeout: 30_000 });
    await chooseRowPhoto(page, "대전식품", "앨범 선택", landscape, "history-2.jpg");
    await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toContainText("2장", { timeout: 30_000 });
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", portrait, "history-3.jpg");
    await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toContainText("3장", { timeout: 30_000 });

    const informationButton = page.getByRole("button", { name: "대전식품 사진 기록" });
    await expect(informationButton).toContainText("012345678901234567890123456789");
    await expect(informationButton).toContainText(/3장 · \d\d:\d\d/u);
    const openHistory = informationButton;
    await expect(openHistory).toHaveCount(1);
    for (const source of ["카메라 촬영", "앨범 선택"] as const) {
      if (source === "앨범 선택") await informationButton.click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: source === "앨범 선택" ? "앨범에서 사진 추가" : "대전식품 카메라 촬영" }).click();
      await chooser;
      await page.getByLabel(`납품사진 ${source}`).dispatchEvent("cancel");
      await expect(page.getByRole("dialog", { name: "대전식품 납품사진", exact: true })).toHaveCount(0);
    }
    await openHistory.focus();
    await page.keyboard.press("Space");
    const keyboardHistory = page.getByRole("dialog", { name: "대전식품 납품사진", exact: true });
    await expect(keyboardHistory.getByText("최근 기록 3장")).toBeVisible({ timeout: 30_000 });
    await keyboardHistory.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(openHistory).toBeFocused();
    listInputs.length = 0; getInputs.length = 0; listResults.length = 0;
    await page.keyboard.press("Enter");
    const history = page.getByRole("dialog", { name: "대전식품 납품사진", exact: true });
    await expect(history.getByText("최근 기록 3장")).toBeVisible({ timeout: 30_000 });
    await expect(history.getByText("사진은 최근 7일간 보관됩니다.")).toBeVisible();
    const dates = history.getByRole("group", { name: "사진 기록 날짜" });
    await expect(dates.getByRole("button", { name: "전체" })).toHaveAttribute("aria-pressed", "true");
    const selectDay = async (label: string, key: string, count: number) => {
      const response = page.waitForResponse((value) => value.url().endsWith("/listDeliveryPhotos")
        && value.request().method() === "POST" && value.request().postDataJSON()?.data?.deliveryDateKey === key);
      await dates.getByRole("button", { name: label }).click();
      const result = await response;
      expect(result.ok()).toBe(true);
      const body = await result.json();
      expect((body.data ?? body.result).photos).toHaveLength(count);
    };
    const yesterdayKey = deliveryDateKeyInSeoul(new Date(now.valueOf() - 86_400_000));
    await selectDay("오늘", dateKey, 3);
    await expect(history.getByRole("list").getByRole("button", { name: /^대전식품 납품사진,/u })).toHaveCount(3);
    await selectDay("어제", yesterdayKey, 0);
    await expect(history.getByText("이 날짜에 납품사진 기록이 없습니다.")).toBeVisible();
    await dates.getByRole("button", { name: "전체" }).click();
    const base = { scope: "customer", customerId: ids[1], limit: 30 };
    expect(listInputs.filter((input) => input.scope === "customer")).toEqual([
      base, { ...base, deliveryDateKey: dateKey }, { ...base, deliveryDateKey: yesterdayKey },
    ]);
    await expect.poll(() => listResults.length).toBe(3);
    expect(listResults[0]).toMatchObject({ scope: "customer", customerId: ids[1] });
    expect(listResults[0]!.photos).toHaveLength(3);
    expect(listResults[0]!.photos!.map((photo) => Date.parse(photo.createdAt)))
      .toEqual([...listResults[0]!.photos!].map((photo) => Date.parse(photo.createdAt)).sort((left, right) => right - left));
    await expect.poll(() => getInputs.filter((input) => input.variant === "thumbnail").length).toBeGreaterThan(0);
    expect(getInputs.filter((input) => input.variant === "evidence")).toEqual([]);
    await expect(history.getByText(/등록자 납품 담당/u).first()).toBeVisible();
    await expect(history.getByRole("button", { name: /삭제|공유/u })).toHaveCount(0);
    for (const thumbnail of await history.locator('img[src^="blob:"]').all()) await expectImageReady(thumbnail);

    const grid = history.getByRole("list");
    const columns = () => grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length);
    expect(await columns()).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 320, height: 800 });
    expect(await columns()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await columns()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });

    const firstThumbnail = history.getByRole("button", { name: /^대전식품 납품사진,/u }).first();
    for (const button of await history.getByRole("button").all()) {
      if (!await button.isVisible()) continue;
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    await history.getByRole("button", { name: "닫기", exact: true }).focus();
    for (const name of ["앨범에서 사진 추가", "거래처 상세정보"]) {
      await page.keyboard.press("Tab");
      await expect(history.getByRole("button", { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Tab");
    await expect(dates.getByRole("button", { name: "전체" })).toBeFocused();
    await firstThumbnail.focus();
    expect(await firstThumbnail.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe("none");
    await firstThumbnail.click();
    const viewer = page.getByRole("dialog", { name: "대전식품 납품사진 보기", exact: true });
    await expect(viewer.getByText("1 / 3", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => getInputs.filter((input) => input.variant === "evidence").length).toBe(1);
    expect(getInputs.find((input) => input.variant === "evidence")).toEqual({ photoId: listResults[0]!.photos![0]!.photoId, variant: "evidence" });
    const firstEvidenceUrl = await viewer.locator("img").getAttribute("src");
    expect(firstEvidenceUrl).toMatch(/^blob:/u);
    await expectImageReady(viewer.locator("img"));
    const firstEvidenceBox = await viewer.locator("img").boundingBox();
    expect(firstEvidenceBox && firstEvidenceBox.x >= 0 && firstEvidenceBox.y >= 0
      && firstEvidenceBox.x + firstEvidenceBox.width <= 360 && firstEvidenceBox.y + firstEvidenceBox.height <= 800).toBe(true);
    for (const button of await viewer.getByRole("button").all()) {
      if (!await button.isVisible()) continue;
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await viewer.getByRole("button", { name: "다음" }).click();
    await expect(viewer.getByText("2 / 3", { exact: true })).toBeVisible();
    await expect.poll(() => getInputs.filter((input) => input.variant === "evidence").length).toBe(2);
    await expectImageReady(viewer.locator("img"));
    const landscapeBox = await viewer.locator("img").boundingBox();
    expect(landscapeBox && landscapeBox.x >= 0 && landscapeBox.y >= 0
      && landscapeBox.x + landscapeBox.width <= 360 && landscapeBox.y + landscapeBox.height <= 800).toBe(true);
    await expect.poll(() => page.evaluate((url) => ((window as unknown as { __deliveryPhotoBlobAudit: { revoked: string[] } }).__deliveryPhotoBlobAudit.revoked).includes(url ?? ""), firstEvidenceUrl)).toBe(true);
    await expect(viewer.getByRole("button", { name: "사진 확대", exact: true })).toBeEnabled();
    await viewer.getByRole("region", { name: "대전식품 납품사진 크게 보기", exact: true }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(viewer.getByText("1 / 3", { exact: true })).toBeVisible();
    await expect.poll(() => getInputs.filter((input) => input.variant === "evidence").length).toBe(3);
    await expectImageReady(viewer.locator("img"));
    const escapeEvidenceUrl = await viewer.locator("img").getAttribute("src");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(history).toBeVisible();
    await expect(firstThumbnail).toBeFocused();
    await expect.poll(() => page.evaluate((url) => ((window as unknown as { __deliveryPhotoBlobAudit: { revoked: string[] } }).__deliveryPhotoBlobAudit.revoked).includes(url ?? ""), escapeEvidenceUrl)).toBe(true);

    await firstThumbnail.click();
    await expect(viewer.getByText("1 / 3", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expectImageReady(viewer.locator("img"));
    await page.goBack();
    await expect(viewer).toHaveCount(0);
    await expect(history).toBeVisible();
    await expect(firstThumbnail).toBeFocused();
    const thumbnailUrls = await history.locator('img[src^="blob:"]').evaluateAll((images) => images.map((image) => image.getAttribute("src") ?? ""));
    await history.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(history).toHaveCount(0);
    await expect(openHistory).toBeFocused();
    await expect.poll(() => page.evaluate((urls) => urls.every((url) => ((window as unknown as { __deliveryPhotoBlobAudit: { revoked: string[] } }).__deliveryPhotoBlobAudit.revoked).includes(url)), thumbnailUrls)).toBe(true);

    const persisted = await page.evaluate(async () => {
      const cacheEntries = "caches" in window ? (await Promise.all((await caches.keys()).map(async (name) =>
        (await (await caches.open(name)).keys()).map((request) => request.url)))).flat() : [];
      return { local: Object.values(localStorage).join("\n"), session: Object.values(sessionStorage).join("\n"),
        databases: typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((item) => item.name ?? "") : [], cacheEntries };
    });
    expect(`${persisted.local}\n${persisted.session}`).not.toMatch(/fileBase64|data:image|delivery-photo.*(?:binary|photoId|job)/iu);
    expect(persisted.databases).not.toContain("delivery-photo");
    expect(persisted.cacheEntries.join("\n")).not.toMatch(/getDeliveryPhoto|delivery-photos|blob:/iu);
    expect(directWrites).toEqual([]); expect(errors).toEqual([]); expect(warnings).toEqual([]);
  } finally {
    await removePilotPhotos([ids[1]!]);
  }
});

test("history is discoverable without a photo today and filters a past server result", async ({ page }) => {
  await removePilotPhotos([ids[1]!]);
  await login(page);
  await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toBeVisible();
  await page.getByRole("button", { name: "대전식품 사진 기록" }).click();
  const emptyHistory = page.getByRole("dialog", { name: "대전식품 납품사진", exact: true });
  await expect(emptyHistory.getByText("최근 확인할 수 있는 납품사진이 없습니다.")).toBeVisible();
  await emptyHistory.getByRole("group", { name: "사진 기록 날짜" }).getByRole("button", { name: "어제" }).click();
  await expect(emptyHistory.getByText("이 날짜에 납품사진 기록이 없습니다.")).toBeVisible();
  await emptyHistory.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(emptyHistory).toBeHidden();

  await page.getByLabel("납품사진 거래처 검색").fill("새봄마트");
  await expect(page.getByRole("button", { name: "새봄마트 사진 기록" })).toBeVisible();
  await page.getByLabel("납품사진 거래처 검색").fill("");

  const pastPhoto = await sharp({ create: { width: 720, height: 480, channels: 3, background: "#789b7e" } }).jpeg().toBuffer();
  const bucketName = "demo-onnuriway-delivery-photos.appspot.com";
  if (!/^(?:http:\/\/)?(?:127\.0\.0\.1|localhost):\d+$/.test(process.env.STORAGE_EMULATOR_HOST ?? "")
    || process.env.DELIVERY_PHOTO_BUCKET !== bucketName) throw new Error("Past-photo fixture requires the demo Storage emulator.");
  const yesterday = Timestamp.fromMillis(Date.now() - 86_400_000);
  const actor = await db().doc("authz/uid-delivery").get();
  const bucket = getStorage(getApps().find((app) => app.name === appName)!).bucket(bucketName);
  const service = new DeliveryPhotoService(db(), new GoogleDeliveryPhotoStorage(bucket), () => yesterday);
  await service.create({ requestId: randomUUID(), customerId: ids[1]!, source: "camera", contentType: "image/jpeg",
    fileBase64: pastPhoto.toString("base64") }, { uid: "uid-delivery", employeeId: "EMP-DELIVERY", roleScopes: ["delivery"],
    isAdmin: false, sessionVersion: actor.get("sessionVersion"), permissionsVersion: actor.get("permissionsVersion") }, yesterday);
  await page.getByRole("button", { name: "대전식품 사진 기록" }).click();
  const pastHistory = page.getByRole("dialog", { name: "대전식품 납품사진", exact: true });
  await expect(pastHistory.getByText("최근 기록 1장")).toBeVisible();
  await expect(pastHistory.getByRole("region", { name: /사진 기록/u })).toHaveCount(1);
  const dates = pastHistory.getByRole("group", { name: "사진 기록 날짜" });
  await dates.getByRole("button", { name: "오늘" }).click();
  await expect(pastHistory.getByText("이 날짜에 납품사진 기록이 없습니다.")).toBeVisible();
  await dates.getByRole("button", { name: "어제" }).click();
  const pastThumbnail = pastHistory.getByRole("list").getByRole("button", { name: /^대전식품 납품사진,/u });
  await expect(pastThumbnail).toHaveCount(1);
  await expectImageReady(pastThumbnail.locator("img"));
  await pastThumbnail.click();
  const viewer = page.getByRole("dialog", { name: "대전식품 납품사진 보기", exact: true });
  await expectImageReady(viewer.locator("img"));
  await page.goBack();
  await expect(viewer).toHaveCount(0);
  await expect(dates.getByRole("button", { name: "어제" })).toHaveAttribute("aria-pressed", "true");
  await dates.getByRole("button", { name: "전체" }).click();
  await expect(pastHistory.getByRole("list").getByRole("button", { name: /^대전식품 납품사진,/u })).toHaveCount(1);
  await pastHistory.getByRole("button", { name: "닫기", exact: true }).click();
  await removePilotPhotos([ids[1]!]);
});

test("delete confirmation is permission-safe, retry-stable and reconciles the last photo", async ({ page }) => {
  await removePilotPhotos([ids[1]!]);
  const errors: string[] = []; const warnings: string[] = []; const directWrites: string[] = [];
  const deletes: Array<{ requestId: string; photoId: string }> = [];
  let releaseLast!: () => void; const lastGate = new Promise<void>((resolve) => { releaseLast = resolve; });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") warnings.push(message.text()); });
  await login(page);
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes(":9199") || /documents:commit/u.test(url)) directWrites.push(url);
  });
  await page.evaluate(() => {
    const audit = { created: [] as string[], revoked: [] as string[] };
    const create = URL.createObjectURL.bind(URL); const revoke = URL.revokeObjectURL.bind(URL);
    Object.assign(window, { __deliveryPhotoDeleteBlobAudit: audit });
    URL.createObjectURL = (blob) => { const url = create(blob); audit.created.push(url); return url; };
    URL.revokeObjectURL = (url) => { audit.revoked.push(url); revoke(url); };
  });
  const photo = await sharp({ create: { width: 720, height: 480, channels: 3, background: "#789b7e" } }).jpeg().toBuffer();
  await page.route("**/deleteDeliveryPhoto", async (route) => {
    const input = (route.request().postDataJSON() as { data: typeof deletes[number] }).data;
    deletes.push(input);
    if (deletes.length === 1) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "raw backend detail" } }) });
    } else if (deletes.length === 2) {
      await route.fetch();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: { status: "UNAVAILABLE", message: "response obscured after commit" } }) });
    } else {
      if (deletes.length === 4) await lastGate;
      await route.continue();
    }
  });
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", photo, "delete-1.jpg");
    await expect(page.getByText("남음 1곳 · 기록완료 2곳")).toBeVisible({ timeout: 30_000 });
    await chooseRowPhoto(page, "대전식품", "앨범 선택", photo, "delete-2.jpg");
    await expect(page.getByText("남음 1곳 · 기록완료 2곳")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toContainText("2장");
    await page.getByRole("button", { name: "대전식품 사진 기록" }).click();
    const history = page.getByRole("dialog", { name: "대전식품 납품사진", exact: true });
    await expect(history.getByText("최근 기록 2장")).toBeVisible({ timeout: 30_000 });
    const firstThumbnail = history.getByRole("button", { name: /^대전식품 납품사진,/u }).first();
    await firstThumbnail.click();
    const viewer = page.getByRole("dialog", { name: "대전식품 납품사진 보기", exact: true });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("button", { name: "사진 삭제", exact: true })).toBeVisible({ timeout: 30_000 });
    await expectImageReady(viewer.locator("img"));
    const evidenceUrl = await viewer.locator("img").getAttribute("src");
    const thumbnailUrl = await firstThumbnail.locator('img[src^="blob:"]').getAttribute("src");

    await viewer.getByRole("button", { name: "사진 삭제", exact: true }).click();
    let confirmation = page.getByRole("dialog", { name: "이 납품사진을 삭제할까요?", exact: true });
    await expect(confirmation.getByText("삭제한 사진은 다시 볼 수 없습니다.")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 800 }); await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const button of await confirmation.getByRole("button").all()) {
      if (!await button.isVisible()) continue; const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44); expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    expect((await new AxeBuilder({ page }).include("dialog[open]").analyze()).violations).toEqual([]);
    await confirmation.getByRole("button", { name: "닫기", exact: true }).focus(); await page.keyboard.press("Shift+Tab");
    await expect(confirmation.getByRole("button", { name: "사진 삭제", exact: true })).toBeFocused();
    await page.keyboard.press("Escape"); await expect(confirmation).toHaveCount(0); expect(deletes).toEqual([]); await expect(viewer).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; }); await page.setViewportSize({ width: 360, height: 800 });
    await viewer.getByRole("button", { name: "사진 삭제", exact: true }).click(); confirmation = page.getByRole("dialog", { name: "이 납품사진을 삭제할까요?", exact: true });
    await page.goBack(); await expect(confirmation).toHaveCount(0); expect(deletes).toEqual([]); await expect(viewer).toBeVisible();
    await viewer.getByRole("button", { name: "사진 삭제", exact: true }).click(); confirmation = page.getByRole("dialog", { name: "이 납품사진을 삭제할까요?", exact: true });
    await confirmation.getByRole("button", { name: "취소", exact: true }).click();
    await expect(confirmation).toHaveCount(0); expect(deletes).toEqual([]); await expect(viewer).toBeVisible();

    await viewer.getByRole("button", { name: "사진 삭제", exact: true }).click();
    confirmation = page.getByRole("dialog", { name: "이 납품사진을 삭제할까요?", exact: true });
    await confirmation.getByRole("button", { name: "사진 삭제", exact: true }).click();
    await expect(confirmation.getByText("이 사진을 삭제할 권한이 없습니다.")).toBeVisible();
    expect(JSON.stringify(await confirmation.textContent())).not.toContain("raw backend detail");
    await confirmation.getByRole("button", { name: "사진 삭제", exact: true }).click();
    await expect(confirmation.getByText("삭제하지 못했습니다. 다시 시도해 주세요.")).toBeVisible({ timeout: 30_000 });
    await confirmation.getByRole("button", { name: "사진 삭제", exact: true }).click();
    await expect(viewer).toHaveCount(0); await expect(history).toHaveCount(0);
    await expect((await openTransfers(page)).locator("img")).toHaveCount(1);
    await closeTransfers(page);
    expect(deletes.slice(1, 3)).toEqual([deletes[0], deletes[0]]);
    await expect.poll(() => page.evaluate((urls) => urls.every((url) => ((window as unknown as { __deliveryPhotoDeleteBlobAudit: { revoked: string[] } }).__deliveryPhotoDeleteBlobAudit.revoked).includes(url)),
      [evidenceUrl, thumbnailUrl].filter((url): url is string => Boolean(url)))).toBe(true);

    await page.getByRole("button", { name: "대전식품 사진 기록" }).click();
    await expect(history.getByText("최근 기록 1장")).toBeVisible({ timeout: 30_000 });
    const remainingThumbnail = history.getByRole("button", { name: /^대전식품 납품사진,/u }).first();
    await remainingThumbnail.click();
    await expect(viewer.getByRole("button", { name: "사진 삭제", exact: true })).toBeVisible({ timeout: 30_000 });
    await viewer.getByRole("button", { name: "사진 삭제", exact: true }).click();
    confirmation = page.getByRole("dialog", { name: "이 납품사진을 삭제할까요?", exact: true });
    const danger = confirmation.getByRole("button", { name: "사진 삭제", exact: true });
    await danger.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect.poll(() => deletes.length).toBe(4); expect(deletes[3]!.requestId).not.toBe(deletes[0]!.requestId);
    releaseLast();
    await expect(viewer).toHaveCount(0); await expect(history).toHaveCount(0);
    await expect(page.getByText("남음 2곳 · 기록완료 1곳")).toBeVisible();
    await openDeliveryPhotoTool(page, "촬영 사진과 저장 상태");
    await expect(page.getByText("보관 중인 사진이 없습니다.", { exact: true })).toBeVisible();
    await expect(transfers(page).locator("img")).toHaveCount(0);
    await closeTransfers(page);
    await expect(page.getByRole("button", { name: "대전식품 사진 기록" })).toBeVisible();
    await expect(page.getByRole("button", { name: "대전식품 카메라 촬영" })).toBeEnabled();
    expect(deletes).toHaveLength(4); expect(directWrites).toEqual([]); expect(errors).toEqual([]); expect(warnings).toEqual([]);
  } finally {
    releaseLast(); await page.unroute("**/deleteDeliveryPhoto").catch(() => {}); await removePilotPhotos([ids[1]!]);
  }
});

test("another employee photo has no delete action in the viewer DOM", async ({ page }) => {
  await removePilotPhotos([ids[2]!]); await login(page);
  const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#8b9ca8" } }).jpeg().toBuffer();
  try {
    await chooseRowPhoto(page, names[2]!, "카메라 촬영", photo, "other-owner.jpg");
    await expect(page.getByText("남음 1곳 · 기록완료 2곳")).toBeVisible({ timeout: 30_000 });
    const snapshots = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[2]).get();
    expect(snapshots.size).toBe(1);
    await snapshots.docs[0]!.ref.update({ createdByUid: "uid-other-delivery", createdByEmployeeId: "EMP-OTHER-DELIVERY", createdByName: "다른 직원" });
    await page.reload(); await openPhotoWorkspace(page);
    await showToday(page);
    await page.getByRole("button", { name: `${names[2]} 사진 기록` }).click();
    const history = page.getByRole("dialog", { name: `${names[2]} 납품사진`, exact: true });
    await expect(history.getByText("최근 기록 1장")).toBeVisible({ timeout: 30_000 });
    await history.getByRole("button", { name: new RegExp(`^${names[2]} 납품사진,`, "u") }).click();
    const viewer = page.getByRole("dialog", { name: `${names[2]} 납품사진 보기`, exact: true });
    await expect(viewer.getByText("1 / 1", { exact: true })).toBeVisible(); await page.waitForTimeout(500);
    await expect(viewer.getByRole("button", { name: "사진 삭제", exact: true })).toHaveCount(0);
  } finally {
    await removePilotPhotos([ids[2]!]);
  }
});

test("a lost create response retries the same request and server replay does not duplicate the photo", async ({ page }) => {
  await removePilotPhotos([ids[1]!]); await login(page);
  const regular = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#789b7e" } }).jpeg().toBuffer();
  const requests: Array<{ requestId: string; fileBase64: string }> = []; let attempt = 0;
  await page.route("**/createDeliveryPhoto", async (route) => {
    requests.push((route.request().postDataJSON() as { data: typeof requests[number] }).data);
    attempt += 1;
    if (attempt === 1) { await route.fetch(); await route.abort("failed"); }
    else await route.continue();
  });
  try {
    await chooseRowPhoto(page, "대전식품", "카메라 촬영", regular, "response-loss.jpg");
    const retry = page.getByRole("button", { name: "대전식품 사진 업로드 다시 시도", exact: true });
    await expect(retry).toBeVisible({ timeout: 30_000 });
    await retry.click();
    await expect(page.getByText("남음 1곳 · 기록완료 2곳")).toBeVisible({ timeout: 30_000 });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    const photos = await db().collection("companies/onnuri/deliveryPhotos").where("customerId", "==", ids[1]).get();
    expect(photos.size).toBe(1);
  } finally {
    await page.unroute("**/createDeliveryPhoto"); await removePilotPhotos([ids[1]!]);
  }
});

test("field route, completion, search, today override and reorder survive re-entry", async ({ page }, testInfo) => {
  const errors: string[] = [];
  const warnings: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") warnings.push(message.text()); });
  await login(page);
  await expect(page.getByText("남음 2곳 · 기록완료 1곳")).toBeVisible();
  const today = page.locator('[data-photo-list="today"]');
  const recorded = today.getByRole("button", { name: "한빛유통 사진 기록", exact: true });
  const remaining = today.getByRole("button", { name: "대전식품 사진 기록", exact: true });
  await expect(remaining).toBeVisible();
  await expect(remaining).toContainText("탄방동 · 출입비번 " + "0123456789".repeat(3));
  await expect(remaining).not.toContainText(/\d+장 ·/u);
  await expect(today.locator("[data-camera-customer]")).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath("delivery-photo-360.png"), fullPage: true });
  await expect(recorded).toContainText("탄방동 · 출입비번 " + "00123*");
  await expect(recorded).toContainText(/1장 · \d\d:\d\d/u);
  await expect(today.locator("[data-camera-customer]").first()).toHaveAttribute("data-recorded", "true");
  const search = page.getByRole("searchbox", { name: "납품사진 거래처 검색" });
  const searchCalls: string[] = [];
  page.on("request", (request) => {
    if (/\/(?:getDeliveryPhotoRoute|getDeliveryPhotoDay|listDeliveryPhotos|listCustomers)$/u.test(request.url())) searchCalls.push(request.url());
  });
  await search.fill("새봄");
  await expect(page.getByText("새봄마트")).toBeVisible();
  expect(searchCalls).toEqual([]);
  await expect(today).toBeHidden();
  await page.getByRole("button", { name: "새봄마트 사진 기록", exact: true }).click();
  await page.getByRole("dialog", { name: "새봄마트 납품사진", exact: true }).getByRole("button", { name: "오늘 목록에 추가", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "오늘 순서 편집" });
  await expect(editor.getByText("새봄마트")).toBeVisible();
  await saveEditorWithBusyAudit(page, editor, "saveDeliveryPhotoDay");
  const result = page.getByRole("region", { name: "거래처 검색 결과" });
  await expect(result.getByText("오늘 목록", { exact: true })).toBeVisible();
  await expect(result.getByText(/행정동 미등록/u)).toBeVisible();
  await search.fill("");
  await expect(page.getByText("남음 3곳 · 기록완료 1곳")).toBeVisible();
  await openDeliveryPhotoTool(page, "오늘 납품처");
  const reorder = page.getByRole("dialog", { name: "오늘 순서 편집" });
  await reorder.getByRole("button", { name: "대전식품 오늘만 제외" }).click();
  await reorder.getByRole("button", { name: "새봄마트 위로 이동" }).focus();
  await page.keyboard.press("Enter");
  await reorder.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByText("남음 2곳 · 기록완료 1곳")).toBeVisible();
  await switchWorkspace(page, "delivery");
  await switchWorkspace(page, "customer");
  await showToday(page);
  await expect(page.getByText("남음 2곳 · 기록완료 1곳")).toBeVisible();
  await expect(remaining).toHaveCount(0);
  await expect.poll(() => today.locator("[data-camera-customer]").evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("data-camera-customer")))).toEqual([ids[0], ids[3], ids[2]]);
  await openDeliveryPhotoTool(page, "내 납품처");
  const routeEditor = page.getByRole("dialog", { name: "내 납품처 편집" });
  await routeEditor.getByRole("searchbox", { name: "거래처 검색" }).fill("테스트거래처1");
  await routeEditor.getByRole("button", { name: "테스트거래처1 내 납품처에 추가", exact: true }).click();
  await saveEditorWithBusyAudit(page, routeEditor, "saveDeliveryPhotoRoute");
  await expect(page.getByText("남음 2곳 · 기록완료 1곳")).toBeVisible();
  await page.evaluate((recentIds) => {
    localStorage.setItem("onnuriway:private:recent-customers:v1:uid-delivery:1:1", JSON.stringify(recentIds));
  }, ids);
  await page.reload();
  await openPhotoWorkspace(page);
  await expect(page.getByRole("button", { name: "최근 거래처", exact: true })).toHaveAttribute("aria-pressed", "true");
  await showToday(page);
  await expect(page.getByText("남음 2곳 · 기록완료 1곳")).toBeVisible();
  await openDeliveryPhotoTool(page, "내 납품처");
  const recentEditor = page.getByRole("dialog", { name: "내 납품처 편집" });
  await expect(recentEditor.getByText("최근 거래처")).toBeVisible();
  await expect(recentEditor.locator("ul li")).toHaveCount(16);
  await page.keyboard.press("Escape");
  await expect(recentEditor).toHaveCount(0);
  await openDeliveryPhotoTool(page, "내 납품처");
  await page.goBack();
  await expect(page.getByRole("dialog", { name: "내 납품처 편집" })).toHaveCount(0);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  for (const button of await page.locator("[data-delivery-photo-workspace] button:visible").all()) {
    const box = await button.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("delivery-photo-200-percent.png"), fullPage: true });
  expect((await new AxeBuilder({ page }).include("[data-delivery-photo-workspace]").analyze()).violations).toEqual([]);
  expect(errors).toEqual([]);
  expect(warnings).toEqual([]);
});

test("empty route offers setup without changing the day until Save", async ({ page }) => {
  await db().doc(`companies/onnuri/deliveryPhotoDays/EMP-DELIVERY_${dateKey}`).delete();
  await db().doc(routePath).delete();
  await login(page);
  await expect(page.getByRole("button", { name: "납품처 관리", exact: true })).toBeVisible();
  await openDeliveryPhotoTool(page, "내 납품처");
  const editor = page.getByRole("dialog", { name: "내 납품처 편집" });
  await editor.getByRole("searchbox", { name: "거래처 검색" }).fill("한빛");
  await editor.getByRole("button", { name: "한빛유통 내 납품처에 추가" }).click();
  const confirmDiscard = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.message()).toBe("저장하지 않은 변경사항을 버릴까요?");
    await dialog.accept();
  });
  await editor.getByRole("button", { name: "취소" }).click();
  await confirmDiscard;
  await expect(editor).toBeHidden();
  await expect(page.getByRole("button", { name: "납품처 관리", exact: true })).toBeVisible();
  await openDeliveryPhotoTool(page, "내 납품처");
  const reopened = page.getByRole("dialog", { name: "내 납품처 편집" });
  await reopened.getByRole("searchbox", { name: "거래처 검색" }).fill("한빛");
  await reopened.getByRole("button", { name: "한빛유통 내 납품처에 추가" }).click();
  await reopened.getByRole("button", { name: "저장", exact: true }).click();
  await showToday(page);
  await expect(page.getByText("남음 0곳 · 기록완료 1곳")).toBeVisible();
});

test("revision conflict refreshes server state without overwriting the draft", async ({ page }) => {
  const baseline = db().batch();
  baseline.set(db().doc(routePath), { employeeId: "EMP-DELIVERY", customerIds: [ids[0]], revision: 1,
    updatedAt: Timestamp.now(), updatedByEmployeeId: "EMP-DELIVERY" });
  baseline.delete(db().doc(`companies/onnuri/deliveryPhotoDays/EMP-DELIVERY_${dateKey}`));
  await baseline.commit();
  await login(page);
  await expect(page.getByText("남음 0곳 · 기록완료 1곳")).toBeVisible();
  await openDeliveryPhotoTool(page, "내 납품처");
  const editor = page.getByRole("dialog", { name: "내 납품처 편집" });
  await editor.getByRole("searchbox", { name: "거래처 검색" }).fill("푸른상회");
  await editor.getByRole("button", { name: `${names[2]} 내 납품처에 추가` }).click();
  await db().doc(routePath).update({ customerIds: ids.slice(0, 2), revision: 2, updatedAt: Timestamp.now() });
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await expect(editor.getByText("다른 기기에서 목록이 바뀌었습니다.", { exact: false })).toBeVisible();
  expect((await db().doc(routePath).get()).get("customerIds")).toEqual(ids.slice(0, 2));
  await editor.getByRole("button", { name: "최신 목록 보기" }).click();
  await expect(page.getByText("남음 1곳 · 기록완료 1곳")).toBeVisible();
});
