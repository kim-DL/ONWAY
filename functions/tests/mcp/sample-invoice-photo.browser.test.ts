import { readFile } from "node:fs/promises";
import { chromium, expect as dom } from "@playwright/test";
import { expect, it } from "vitest";
import { sampleInvoiceReader } from "../../src/mcp/sample-invoice-reader.js";
import { prepareSampleRows, type Sku } from "../../src/mcp/sample-invoice-model.js";
import { SAMPLE_VIEW_HTML } from "../../src/mcp/sample-invoice-view.js";

// Opt-in acceptance using the original Saongwon photo and the configured OCR
// provider. The catalog and host are local. There is no inventory write API.
it.skipIf(!process.env.SAMPLE_INVOICE_PHOTO)("reads the Saongwon photo and selects five rows totaling 18 bags", async () => {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY is required for the photo test");
  const reader = sampleInvoiceReader([], () => key, process.env.INVOICE_OPENAI_MODEL || "gpt-6-luna",
    process.env.OPENAI_PROJECT_ID, fetch, () => readFile(process.env.SAMPLE_INVOICE_PHOTO!));
  const { document } = await reader({ file_id: "local", download_url: "https://local.invalid/invoice.png" });
  const sku: Sku = { productId: "existing", name: "오징어김치전 1kg", specification: "", manufacturer: "사옹원",
    unitLabel: "봉", revision: 1, stockRevision: 1, status: "active" };
  const rows = prepareSampleRows(document, { files: [], selection: "blank_price", managementDate: "2027-06-08",
    missingOrigin: "미확인", requireWriteAccess: true }, [sku]);
  expect(document.rows.length).toBe(10);
  expect(rows.map(r => r.name.replace(/\s+/gu, ""))).toEqual([
    "들기름김전", "봄단비오징어김치전", "봄단비오징어부추전", "봄단비쫀득참나물전", "봄단비한입녹두전",
  ]);
  expect(rows.map(r => [r.rowNumber, r.kind, r.baseQuantity])).toEqual([
    [1, "new", 10], [4, "existing", 2], [6, "new", 2], [8, "new", 2], [9, "new", 2],
  ]);
  expect(rows[1]?.matchedId).toBe(sku.productId);
  expect(rows.every(r => r.priceState === "blank" && r.manufacturer === "사옹원" && r.specification.toLowerCase().includes("1kg")
    && r.unit === "봉" && r.quantityUnit === "봉" && r.boxPackSize === 5 && r.origin === "미확인")).toBe(true);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.evaluate(rows => { Object.assign(window, { openai: {
      toolOutput: { rows, supplier: "사옹원", reference: "local", managementDate: "2027-06-08",
        validUntil: Date.now() + 60000, canWrite: true, state: "awaiting_approval" },
      toolResponseMetadata: { sampleApproval: {planId: "test", approvalToken: "test"} },
    } }); }, rows);
    await page.setContent(SAMPLE_VIEW_HTML);
    const approve = page.getByRole("button");
    await dom(approve).toBeDisabled();
    for (const number of [1, 4, 6, 8, 9]) await page.getByRole("checkbox", { name: new RegExp(number + "번") }).check();
    await dom(approve).toHaveText("선택한 5행 승인 · 18봉");
    await dom(approve).toBeEnabled();
    await dom(page.locator('input[type="date"]')).toHaveCount(5);
    expect(await page.locator('input[type="date"]').evaluateAll(fields => fields.every(f => !(f as HTMLInputElement).value))).toBe(true);
  } finally {
    await browser.close();
  }
}, 65000);
