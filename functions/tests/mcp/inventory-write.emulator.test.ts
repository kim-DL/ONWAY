import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { getAdminAuth, getAdminFirestore } from "../../src/shared/firebase-admin.js";
import { InventoryService } from "../../src/inventory/inventory-service.js";
import { INVENTORY_PRODUCT_PATH } from "../../src/inventory/inventory-contract.js";
import { InventoryRecordSearch, inventoryRecordInput } from "../../src/inventory/inventory-record-search.js";
import { inventoryChangeInput, McpInventoryWrites } from "../../src/mcp/inventory-write.js";
import { McpQueries } from "../../src/mcp/queries.js";
import { McpOAuth } from "../../src/mcp/oauth.js";
import { FirestoreMcpStore } from "../../src/mcp/store.js";
import { firebaseMcpIdentity, type McpPrincipal } from "../../src/mcp/authorization.js";
import { createMcpHttpApp } from "../../src/mcp/http.js";
import { inventoryToday } from "../../src/inventory/inventory-calendar.js";

const enabled = process.env.MCP_EMULATOR_TEST === "true";
describe.skipIf(!enabled)("MCP inventory approval and event search (demo only)", () => {
  const actor: McpPrincipal = { uid: `mcp-write-${randomUUID()}`, employeeId: "MCP-WRITES", roleScopes: ["delivery"],
    sessionVersion: 1, permissionsVersion: 1, isAdmin: false };
  let db: ReturnType<typeof getAdminFirestore>, service: InventoryService, writes: McpInventoryWrites, oauth: McpOAuth, server: Server, origin: string;
  const productIds: string[] = [];
  const metrics: Record<string, unknown>[] = [];
  let clock = Date.now();
  beforeAll(async () => {
    if (process.env.GCLOUD_PROJECT !== "demo-onnuriway" || !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error("Demo required");
    db = getAdminFirestore(); service = new InventoryService(db); writes = new McpInventoryWrites(db, service, () => clock);
    await getAdminAuth().createUser({ uid: actor.uid });
    await db.doc(`employees/${actor.employeeId}`).set({ ...actor, firebaseUid: actor.uid, displayName: "합성 실사 직원", status: "active" });
    await db.doc(`authz/${actor.uid}`).set({ employeeId: actor.employeeId, active: true, sessionVersion: 1, permissionsVersion: 1 });
    server = createServer(); await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const identity = firebaseMcpIdentity("demo-lookup", "demo-pepper", [actor.employeeId]);
    oauth = new McpOAuth({ origin, resource: `${origin}/mcp`, allowedRedirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"], emulator: true },
      new FirestoreMcpStore(db), { login: async () => actor, verify: identity.verify });
    server.on("request", createMcpHttpApp(oauth, () => "demo-source", undefined, { metricSink: metric => metrics.push(metric) }));
  });
  afterAll(async () => {
    // Exact synthetic roots created by this suite, in the asserted demo project only.
    if (db && process.env.GCLOUD_PROJECT === "demo-onnuriway" && process.env.FIRESTORE_EMULATOR_HOST) {
      for (const id of productIds) await db.recursiveDelete(db.doc(`${INVENTORY_PRODUCT_PATH}/${id}`));
    }
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); } });
  async function session(write = true) {
    const registered = await oauth.register({ redirect_uris: oauth.config.allowedRedirectUris });
    const verifier = randomBytes(32).toString("base64url");
    const flow = await oauth.begin({ response_type: "code", client_id: registered.client_id, redirect_uri: oauth.config.allowedRedirectUris[0],
      state: "demo-state", resource: oauth.config.resource, code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), scope: write ? "geupsikgil:read geupsikgil:inventory.write" : "geupsikgil:read" });
    const redirect = new URL(await oauth.authorize({ flow: flow.flow, pin: "synthetic-only", consent: "allow" }, flow.browser, "demo", randomUUID()));
    const token = await oauth.token({ grant_type: "authorization_code", client_id: registered.client_id, code: redirect.searchParams.get("code"),
      redirect_uri: oauth.config.allowedRedirectUris[0], resource: oauth.config.resource, code_verifier: verifier });
    return { token, clientId: registered.client_id, authorization: await oauth.writeAuthorization(token.access_token) };
  }
  async function connect(token: string) {
    const client = new Client({ name: "synthetic-approval-ui", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }) as Transport);
    await client.listTools();
    return client;
  }
  async function product(quantity = 19) {
    const product = await service.save({ requestId: randomUUID(), productId: null, expectedRevision: null,
      draft: { name: "합성 승인 상품", manufacturer: "합성", specification: "1kg", origin: "대한민국", unitLabel: "봉", unitsPerBox: 8,
        defaultLocationId: "freezer1", note: "", urgent: false },
      ...(quantity ? { initialStock: { quantity, lot: { label: "합성 묶음", expiryState: "dated" as const, expiryDate: "2026-12-31" } } } : {}) }, actor);
    productIds.push(product.productId);
    const detail = await service.detail(product.productId, actor);
    return { product, lot: detail.lots[0], ref: db.doc(`${INVENTORY_PRODUCT_PATH}/${product.productId}`) };
  }
  it.each([5, null, undefined])("searches, reads both details and previews two sample bags with boxPackSize=%s", async (pack) => {
    const p = await product(3);
    const name = "봄단비 오징어김치전";
    await p.ref.update({ name, unitsPerBox: 1, ...(pack === undefined ? {} : { boxPackSize: pack }) });
    const before = await p.ref.get();
    const versions = async (collection: string) => (await p.ref.collection(collection).get()).docs
      .map(doc => [doc.id, doc.updateTime.valueOf()]);
    const lots = await versions("lots"), events = await versions("events");
    const s = await session(), client = await connect(s.token.access_token);
    const productId = p.product.productId;
    const expected = { productId, name, specification: "1kg", unitLabel: "봉", unitsPerBox: 1, quantityByLocation: { freezer1: 3, sample: 0 } };
    try {
      const search = await client.callTool({ name: "search_inventory_products", arguments: { query: name } });
      expect(search.structuredContent?.products).toEqual(expect.arrayContaining([expect.objectContaining({ productId, name })]));
      for (const includeLots of [true, false]) {
        const detail = await client.callTool({ name: "get_inventory_product", arguments: { productId, includeLots } });
        expect(detail.structuredContent).toMatchObject({ product: expected, lotsIncluded: includeLots,
          lots: includeLots ? [{ locationId: "freezer1", quantity: 3 }] : null });
      }
      const preview = await client.callTool({ name: "preview_inventory_change", arguments: { action: "receive", productId,
        locationId: "sample", quantity: 2, reason: "관리용 날짜 2027-06-08", newLot: { label: "샘플", expiryState: "unknown", expiryDate: null } } });
      expect(preview.structuredContent).toMatchObject({ state: "awaiting_approval", productName: name, unitLabel: "봉",
        before: { sample: 0, freezer1: 3 }, after: { sample: 2, freezer1: 3 }, reason: "관리용 날짜 2027-06-08",
        lines: [{ locationId: "sample", before: 0, after: 2, expiryState: "unknown", expiryDate: null }] });
      const planId = preview.structuredContent!.planId;
      expect((await p.ref.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
      expect(await versions("lots")).toEqual(lots);
      expect(await versions("events")).toEqual(events);
      expect((await db.doc(`companies/onnuri/inventoryRequests/${planId}`).get()).exists).toBe(false);
      expect((await db.doc(`auditLogs/inventory-${planId}`).get()).exists).toBe(false);
    } finally { await client.close(); }
  }, 30_000);
  it("correlates safe input, approval and stored-document failures on the MCP wire", async () => {
    const p = await product(), s = await session(false), client = await connect(s.token.access_token);
    const base = { action: "receive", productId: p.product.productId, locationId: "sample", quantity: 2,
      newLot: { label: "PRIVATE-LOT", expiryState: "unknown", expiryDate: null } };
    async function failure(tool: string, args: Record<string, unknown>, code: string, failureStage: string) {
      const result = await client.callTool({ name: tool, arguments: args });
      expect(result.isError).toBe(true);
      const error = result._meta?.error as { requestId: string; message: string };
      expect(error).toMatchObject({ code, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(error.message).toContain(error.requestId);
      expect(JSON.stringify(result.content)).toContain(error.requestId);
      expect(metrics.find(metric => metric.requestId === error.requestId)).toMatchObject({ tool, error: code, failureStage });
      expect(JSON.stringify([result, metrics])).not.toMatch(/PRIVATE-|synthetic-only/);
      expect(JSON.stringify([result, metrics])).not.toContain(s.token.access_token);
      return error.requestId;
    }
    try {
      const invalid = await failure("preview_inventory_change", { ...base, quantity: 0, "PRIVATE-INPUT": "PRIVATE-VALUE" }, "INVALID_INPUT", "input_validation");
      await failure("preview_inventory_change", { ...base, lotId: "already-selected" }, "INVALID_INPUT", "input_validation");
      const consent = await failure("preview_inventory_change", { ...base, requireWriteAccess: true }, "WRITE_CONSENT_REQUIRED", "authorization");
      expect(consent).not.toBe(invalid);
      for (const invalidPack of [0, -1, 1.5, 1_000_001, "5"]) {
        await p.ref.update({ boxPackSize: invalidPack });
        await failure("get_inventory_product", { productId: p.product.productId }, "INTERNAL_ERROR", "product_read");
      }
      await p.ref.update({ boxPackSize: 5, "PRIVATE-DOCUMENT-FIELD": "PRIVATE-VALUE" });
      await failure("get_inventory_product", { productId: p.product.productId, includeLots: false }, "INTERNAL_ERROR", "product_read");
      await failure("preview_inventory_change", base, "INTERNAL_ERROR", "product_read");
    } finally { await client.close(); }
  }, 30_000);
  it.each(["count_match", "count_adjust", "receive", "issue", "adjust", "transfer", "update_lot"] as const)("previews %s without business writes and commits via the canonical service", async (action) => {
    const s = await session(), p = await product();
    const base = { productId: p.product.productId, locationId: "freezer1", reason: "합성 검증", action };
    const input = inventoryChangeInput.parse({ ...base,
      ...(action === "count_adjust" ? { counts: [{ lotId: p.lot!.lotId, quantity: 17 }] } : {}),
      ...(["receive", "issue", "adjust", "transfer"].includes(action) ? { quantity: 3, lotId: p.lot!.lotId } : {}),
      ...(action === "transfer" ? { toLocationId: "freezer2" } : {}),
      ...(action === "update_lot" ? { lotId: p.lot!.lotId, draft: { label: "수정 묶음", expiryState: "unknown", expiryDate: null } } : {}) });
    const before = await p.ref.get(); const oldEvents = await p.ref.collection("events").get();
    const preview = await writes.preview(input, actor, s.authorization);
    expect((await p.ref.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
    expect((await p.ref.collection("events").get()).size).toBe(oldEvents.size);
    expect((await db.doc(`companies/onnuri/inventoryRequests/${preview.approval.planId}`).get()).exists).toBe(false);
    expect((await db.doc(`auditLogs/inventory-${preview.approval.planId}`).get()).exists).toBe(false);
    expect(JSON.stringify(preview.summary)).not.toContain(preview.approval.approvalToken);
    const committed = await writes.commit(preview.approval, actor, s.authorization);
    expect(committed.quantityByLocation).toEqual(preview.summary.after);
    expect(committed.kind).toBe(action === "update_lot" ? "lot_update" : action);
    expect((await p.ref.collection("events").get()).size).toBe(oldEvents.size + 1);
    expect((await db.doc(`auditLogs/inventory-${preview.approval.planId}`).get()).exists).toBe(true);
    const second = await writes.commit(preview.approval, actor, s.authorization);
    expect(second.replayed).toBe(true); expect((await p.ref.collection("events").get()).size).toBe(oldEvents.size + 1);
  }, 30_000);
  it("serializes simultaneous approvals and retains permanent retry protection past preview expiry", async () => {
    const s = await session(), p = await product();
    const preview = await writes.preview(inventoryChangeInput.parse({ action: "issue", productId: p.product.productId, locationId: "freezer1", quantity: 2 }), actor, s.authorization);
    const results = await Promise.all([writes.commit(preview.approval, actor, s.authorization), writes.commit(preview.approval, actor, s.authorization)]);
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect((await p.ref.get()).get("quantityByLocation.freezer1")).toBe(17);
    clock += 6 * 60_000;
    try { expect((await writes.commit(preview.approval, actor, s.authorization)).replayed).toBe(true); } finally { clock -= 6 * 60_000; }
  }, 30_000);
  it("rejects expiry, wrong capability, different session, missing write consent and viewer without mutation", async () => {
    const s = await session(), read = await session(false), other = await session(), p = await product(0);
    const input = inventoryChangeInput.parse({ action: "count_match", productId: p.product.productId, locationId: "freezer1" });
    const preview = await writes.preview(input, actor, s.authorization); const before = await p.ref.get();
    await expect(writes.commit({ ...preview.approval, approvalToken: "a".repeat(43) }, actor, s.authorization)).rejects.toThrow();
    await expect(writes.commit(preview.approval, actor, other.authorization)).rejects.toThrow();
    await expect(writes.commit(preview.approval, actor, read.authorization)).rejects.toMatchObject({ details: { reason: "mcp-write-consent" } });
    await expect(writes.preview(input, { ...actor, roleScopes: ["viewer"] }, s.authorization)).rejects.toThrow();
    clock += 6 * 60_000;
    try { await expect(writes.commit(preview.approval, actor, s.authorization)).rejects.toMatchObject({ details: { reason: "mcp-preview-expired" } }); } finally { clock -= 6 * 60_000; }
    expect((await p.ref.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
  }, 30_000);
  it("rejects intervening metadata or another quantity-match even when stockRevision does not change", async () => {
    const s = await session(), p = await product();
    const input = inventoryChangeInput.parse({ action: "count_match", productId: p.product.productId, locationId: "freezer1" });
    const preview = await writes.preview(input, actor, s.authorization);
    const competing = await writes.preview(input, actor, s.authorization);
    await writes.commit(competing.approval, actor, s.authorization);
    expect((await p.ref.get()).get("stockRevision")).toBe(p.product.stockRevision);
    await expect(writes.commit(preview.approval, actor, s.authorization)).rejects.toMatchObject({ details: { reason: "mcp-preview-stale" } });
    const next = await writes.preview(input, actor, s.authorization);
    await p.ref.update({ name: "합성 이름 변경" });
    await expect(writes.commit(next.approval, actor, s.authorization)).rejects.toMatchObject({ details: { reason: "mcp-preview-stale" } });
  }, 30_000);
  it("checks session revocation in the stock transaction and keeps refreshed-family approvals valid", async () => {
    const s = await session(), p = await product();
    const preview = await writes.preview(inventoryChangeInput.parse({ action: "issue", productId: p.product.productId, locationId: "freezer1", quantity: 1 }), actor, s.authorization);
    const rotated = await oauth.token({ grant_type: "refresh_token", client_id: s.clientId, refresh_token: s.token.refresh_token, resource: oauth.config.resource });
    const fresh = await oauth.writeAuthorization(rotated.access_token);
    expect(fresh.binding).toBe(s.authorization.binding);
    await oauth.revoke({ token: rotated.access_token, client_id: s.clientId });
    await expect(writes.commit(preview.approval, actor, fresh)).rejects.toThrow("invalid_token");
    expect((await p.ref.get()).get("quantityByLocation.freezer1")).toBe(19);
  }, 30_000);
  it("uses official MCP HTTP contracts for read token preview, scope challenge and approved write", async () => {
    const p = await product(), s = await session(false);
    const readClient = await connect(s.token.access_token);
    try {
      const consent = await readClient.callTool({ name: "preview_inventory_change", arguments: { action: "count_match", productId: p.product.productId, locationId: "freezer1", requireWriteAccess: true } });
      expect(consent.isError).toBe(true); expect(consent._meta).toMatchObject({ error: { code: "WRITE_CONSENT_REQUIRED" } });
      expect(JSON.stringify(consent._meta)).toContain("insufficient_scope");
      const preview = await readClient.callTool({ name: "preview_inventory_change", arguments: { action: "count_match", productId: p.product.productId, locationId: "freezer1" } });
      expect(preview.isError).not.toBe(true); expect(preview.structuredContent).toMatchObject({ state: "awaiting_approval", canWrite: false });
      const approval = preview._meta!.inventoryApproval as Record<string, unknown>;
      expect(JSON.stringify([preview.content, preview.structuredContent])).not.toContain(approval.approvalToken);
      const denied = await readClient.callTool({ name: "commit_inventory_change", arguments: approval });
      expect(denied.isError).toBe(true); expect(denied._meta).toMatchObject({ error: { code: "WRITE_CONSENT_REQUIRED", retryable: false } });
    } finally { await readClient.close(); }
    const w = await session(), client = await connect(w.token.access_token);
    try {
      const preview = await client.callTool({ name: "preview_inventory_change", arguments: { action: "count_match", productId: p.product.productId, locationId: "freezer1" } });
      const result = await client.callTool({ name: "commit_inventory_change", arguments: preview._meta!.inventoryApproval as Record<string, unknown> });
      expect(result.isError).not.toBe(true); expect(result.structuredContent).toMatchObject({ state: "committed", kind: "count_match", replayed: false });
      const records = await client.callTool({ name: "search_inventory_records", arguments: { employeeName: "합성 실사", productId: p.product.productId,
        locationId: "freezer1", fromDate: inventoryToday(new Date()), throughDate: inventoryToday(new Date()), includeLines: true } });
      expect(records.isError).not.toBe(true); expect(records.structuredContent).toMatchObject({ resolution: "resolved", page: { returnedCount: 1, complete: true } });
      expect(JSON.stringify(records.structuredContent)).toContain("합성 실사 직원");
    } finally { await client.close(); }
  }, 30_000);
  it("queries original events by staff/location/date with stable paging, exact kinds and missing historical authors", async () => {
    const s = await session(), p = await product();
    const change = (action: "count_match" | "issue") => writes.preview(inventoryChangeInput.parse({ action, productId: p.product.productId,
      locationId: "freezer1", ...(action === "issue" ? { quantity: 1 } : {}) }), actor, s.authorization);
    for (const action of ["count_match", "issue", "count_match"] as const) await writes.commit((await change(action)).approval, actor, s.authorization);
    const filters = inventoryRecordInput.parse({ employeeId: actor.employeeId, productId: p.product.productId, locationId: "freezer1",
      fromDate: inventoryToday(new Date()), throughDate: inventoryToday(new Date()), limit: 1 });
    const records = new InventoryRecordSearch(db), first = await records.search(filters);
    expect(first.events[0]!.kind).toBe("count_match"); expect(first.nextCursor).not.toBeNull();
    const second = await records.search({ ...filters, after: first.nextCursor! });
    expect(second.events[0]!.kind).toBe("count_match"); expect(second.nextCursor).toBeNull();
    expect(second.events[0]!.eventId).not.toBe(first.events[0]!.eventId);
    await expect(records.search({ ...filters, kind: "all", after: first.nextCursor! })).rejects.toThrow();
    const queries = new McpQueries();
    const history = await queries.searchInventoryRecords({ ...filters, kind: "all", limit: 100, includeLines: true }, actor);
    expect(history.records!.map((r) => r.kind)).toEqual(["count_match", "issue", "count_match", "receive"]);
    const summary = await queries.searchInventoryRecords({ ...filters, kind: "all", limit: 100, includeRecords: false }, actor);
    expect(summary.records).toBeNull(); expect(summary.summary).toEqual(history.summary);
    expect(history.summary[0]).toMatchObject({ records: 4, quantityMatches: 2, distinctProducts: 1 });
    expect(history.records!.every((r) => r.recordedByName === "합성 실사 직원")).toBe(true);
    const record = first.events[0]!;
    const legacy = { ...record } as Record<string, unknown>; delete legacy.actorEmployeeId;
    const { Timestamp } = await import("firebase-admin/firestore"); legacy.createdAt = Timestamp.fromDate(new Date(record.createdAt));
    await p.ref.collection("events").doc(record.eventId).set(legacy);
    const missing = await queries.searchInventoryRecords({ ...filters, employeeId: undefined, limit: 100 }, actor);
    expect(missing.records!.find((r) => r.eventId === record.eventId)).toMatchObject({ employeeId: null, recordedByName: null, actorNameSource: "unavailable" });
  }, 30_000);
});
