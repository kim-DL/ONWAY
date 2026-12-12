import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { PHASE3_TEST_PINS } from "../../scripts/fixtures/phase3-auth";

const customerHomeHeading = process.env.NEXT_PUBLIC_ENABLE_DELIVERY_PHOTOS === "true"
  ? /^납품사진$/u : /거래처 정보를.*한눈에/u;

async function setAuthzSessionVersion(uid: string, sessionVersion: number) {
  const response = await fetch(
    `http://127.0.0.1:8080/v1/projects/demo-onnuriway/databases/(default)/documents/authz/${uid}?updateMask.fieldPaths=sessionVersion`,
    {
      method: "PATCH",
      headers: {
        authorization: "Bearer owner",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        fields: { sessionVersion: { integerValue: String(sessionVersion) } },
      }),
    },
  );
  if (!response.ok) {
    throw new Error(`Authz emulator update failed with HTTP ${response.status}.`);
  }
}

async function submitPin(page: Page, pin: string) {
  await page.getByLabel("직원 PIN", { exact: true }).fill(pin);
  await page.getByRole("button", { name: "급식길 시작하기" }).click();
}

type AuditLogDocument = {
  name: string;
  fields?: { type?: { stringValue?: string }; actorUid?: { stringValue?: string } };
};

async function listAuditLogs(): Promise<AuditLogDocument[]> {
  const documents: AuditLogDocument[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL("http://127.0.0.1:8080/v1/projects/demo-onnuriway/databases/(default)/documents/auditLogs");
    url.searchParams.set("pageSize", "100");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetch(url, { headers: { authorization: "Bearer owner" } });
    expect(response.ok).toBe(true);
    const page = await response.json() as { documents?: AuditLogDocument[]; nextPageToken?: string };
    documents.push(...(page.documents ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return documents;
}

test("valid PIN persists through reopen and explicit logout clears the session", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "직원 PIN 로그인", exact: true })).toBeVisible();
  await submitPin(page, PHASE3_TEST_PINS.delivery);

  await expect(page.getByRole("heading", { name: customerHomeHeading })).toBeVisible({ timeout: 15_000 });

  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("/");
  await expect(reopened.getByRole("heading", { name: customerHomeHeading })).toBeVisible({ timeout: 15_000 });
  await expect(reopened.getByRole("region", { name: "직원 PIN 로그인", exact: true })).toHaveCount(0);

  await reopened.evaluate(() => localStorage.setItem("onnuriway:private:e2e", "remove-me"));
  await reopened.getByRole("group", { name: "업무 모드" }).getByRole("button", { name: "학교", exact: true }).click();
  await reopened.getByRole("button", { name: "설정" }).click();
  await expect(reopened.getByText("EMP-DELIVERY")).toBeVisible();
  await reopened.getByRole("button", { name: "로그아웃" }).click();
  const logoutDialog = reopened.getByRole("dialog", { name: "로그아웃할까요?" });
  await expect(logoutDialog).toBeVisible();
  const priorLogoutIds = new Set((await listAuditLogs())
    .filter((document) => document.fields?.type?.stringValue === "LOGOUT"
      && document.fields?.actorUid?.stringValue === "uid-delivery")
    .map((document) => document.name));
  await logoutDialog.getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(reopened.getByRole("region", { name: "직원 PIN 로그인", exact: true })).toBeVisible();
  await expect.poll(() => reopened.evaluate(() => localStorage.getItem("onnuriway:private:e2e"))).toBeNull();

  let auditDocuments: AuditLogDocument[] = [];
  await expect.poll(async () => {
    auditDocuments = await listAuditLogs();
    return auditDocuments.some((document) => document.fields?.type?.stringValue === "LOGOUT"
      && document.fields?.actorUid?.stringValue === "uid-delivery"
      && !priorLogoutIds.has(document.name));
  }, { timeout: 5_000 }).toBe(true);
  expect(auditDocuments.some((document) => document.fields?.type?.stringValue === "LOGIN_SUCCESS"
    && document.fields?.actorUid?.stringValue === "uid-delivery")).toBe(true);
  expect(JSON.stringify(auditDocuments)).not.toContain(PHASE3_TEST_PINS.delivery);
});

test("unknown PIN uses a generic error and locks that lookup after five failures", async ({ page }) => {
  await page.goto("/");

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await submitPin(page, "999998");
    await expect(page.locator("#pin-error")).toHaveText("PIN을 확인해주세요.");
  }

  await submitPin(page, "999998");
  await expect(page.locator("#pin-error")).toHaveText("잠시 후 다시 시도해주세요.");
});

test("disabled employee cannot sign in", async ({ page }) => {
  await page.goto("/");
  await submitPin(page, PHASE3_TEST_PINS.disabled);

  await expect(page.locator("#pin-error")).toHaveText("PIN을 확인해주세요.");
  await expect(page.getByText("EMP-DISABLED")).toHaveCount(0);
});

test("authz revocation invalidates an active session without waiting for token expiry", async ({ page }) => {
  await page.goto("/");
  await submitPin(page, PHASE3_TEST_PINS.salesA);
  await expect(page.getByRole("heading", { name: customerHomeHeading })).toBeVisible({ timeout: 15_000 });

  await setAuthzSessionVersion("uid-sales-a", 2);
  try {
    await expect(page.getByRole("heading", { name: /다시 로그인이 필요합니다/ })).toBeVisible();
    await page.getByRole("button", { name: "PIN 로그인으로 돌아가기" }).click();
    await expect(page.getByRole("region", { name: "직원 PIN 로그인", exact: true })).toBeVisible();
  } finally {
    await setAuthzSessionVersion("uid-sales-a", 1);
  }
});

test("PIN login screen has no automatically detectable accessibility violations", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "직원 PIN 로그인", exact: true })).toBeVisible();
  const accessibilityScan = await new AxeBuilder({ page }).analyze();
  expect(accessibilityScan.violations).toEqual([]);
});
