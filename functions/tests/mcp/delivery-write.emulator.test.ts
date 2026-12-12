import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import sharp from "sharp";
import { Timestamp } from "firebase-admin/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpsError } from "firebase-functions/v2/https";
import { getAdminFirestore } from "../../src/shared/firebase-admin.js";
import { PlanningService } from "../../src/delivery-planning/planning-service.js";
import type { PlanningProviders } from "../../src/delivery-planning/planning-providers.js";
import type { PhotoExtraction } from "../../src/delivery-planning/photo-batch-contract.js";
import { deliveryDateKeyInSeoul } from "../../src/delivery-photo/delivery-photo-service.js";
import { McpDeliveryWrites, deliveryPreviewInput, type DeliveryResponse } from "../../src/mcp/delivery-write.js";
import type { McpPrincipal } from "../../src/mcp/authorization.js";
import { photoAliasKey } from "../../src/delivery-planning/photo-batch-matching.js";
import { McpOAuth } from "../../src/mcp/oauth.js";
import { FirestoreMcpStore } from "../../src/mcp/store.js";
import { createMcpHttpApp } from "../../src/mcp/http.js";
import { MCP_TOOL_NAMES } from "../../src/mcp/contracts.js";
import { normalizeCustomerName, getCustomerChoseong } from "../../src/customer/customer-contract.js";

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

describe.skipIf(process.env.MCP_EMULATOR_TEST !== "true")("MCP delivery registration transaction (demo only)", () => {
  const actor: McpPrincipal = { uid: "mcp-delivery-caller", employeeId: "MCP-DELIVERY-CALLER", sessionVersion: 1, permissionsVersion: 1, roleScopes: ["delivery"], isAdmin: false };
  const ownerId = "MCP-DELIVERY-OWNER";
  const customerIds = ["mcp-delivery-c1", "mcp-delivery-c2", "mcp-delivery-existing", "mcp-delivery-photo"];
  const ownedPhotoPaths: string[] = [];
  let db: ReturnType<typeof getAdminFirestore>, image: Buffer, clock: number, writer: McpDeliveryWrites;
  const read = vi.fn<PlanningProviders["readPhotoBatch"]>();
  const providers: PlanningProviders = { readPhotoBatch: read, readInvoice: async () => { throw new Error("not used"); },
    resolveAddress: async () => null, optimize: async () => { throw new Error("not used"); } };
  const familyRef = "mcpPrivate/delivery-synthetic-family";
  const authorization = { binding: "delivery-synthetic-family", canWrite: true, check: async (tx: Parameters<PlanningService["checkRegistrationOwner"]>[0]) => {
    if (!(await tx.get(db.doc(familyRef))).get("active")) throw new HttpsError("permission-denied", "revoked");
  } };
  const date = () => deliveryDateKeyInSeoul(new Date(clock));
  const route = (employeeId: string) => db.doc(`companies/onnuri/deliveryPhotoRoutes/${employeeId}`);
  const day = (employeeId: string) => db.doc(`companies/onnuri/deliveryPhotoDays/${employeeId}_${date()}`);
  const aliases = (employeeId: string) => db.collection(`companies/onnuri/deliveryCustomerAliases/${employeeId}/entries`);
  const file = () => ({ file_id: `file-${randomUUID()}`, download_url: "https://files.oaiusercontent.com/synthetic?private-signature=do-not-persist", mime_type: "image/png" });
  const extraction = (names = ["합성푸드"], kind: PhotoExtraction["kind"] = "customer_list", sourceDate: string | null = null): PhotoExtraction => ({
    kind, truncated: false, rows: names.map((rawName) => ({ rawName, address: kind === "invoice" ? "대전 대덕구 합성로 10" : "", date: sourceDate, dateUncertain: false, uncertain: false })),
  });
  async function preview(value = extraction(), target = {}) { read.mockResolvedValue(value); return writer.preview(deliveryPreviewInput.parse({ files: [file()], target }), actor, authorization); }
  const decisions = (result: DeliveryResponse) => result.summary.rows.filter((r) => r.status === "matched").map((r) => ({
    rowId: r.rowId, action: "connect" as const, customerId: r.customerId!, rememberAlias: false, aliasText: r.rawName, expectedAliasRevision: r.aliasRevision,
  }));
  const commitInput = (result: DeliveryResponse) => ({ planId: result.approval!.planId, revision: result.approval!.revision,
    approvalToken: result.approval!.approvalToken, dateConfirmed: false, decisions: decisions(result) });
  beforeAll(async () => {
    if (process.env.GCLOUD_PROJECT !== "demo-onnuriway" || !process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Demo required");
    db = getAdminFirestore(); image = await sharp({ create: { width: 24, height: 24, channels: 3, background: "white" } }).png().toBuffer();
    for (const [customerId, name] of [["mcp-delivery-c1", "합성푸드"], ["mcp-delivery-c2", "합성유통"], ["mcp-delivery-existing", "기존합성"], ["mcp-delivery-photo", "사진합성"]]) {
      await db.doc(`companies/onnuri/customers/${customerId}`).set({ customerId, name, normalizedName: normalizeCustomerName(name!), choseongName: getCustomerChoseong(name!),
        administrativeDong: "합성동", officialAddress: "대전 대덕구 합성로 10", deliveryAddress: "", revision: 1, district: "대덕구", status: "active", companyId: "onnuri" });
    }
  });
  beforeEach(async () => {
    clock = Date.parse("2026-11-08T03:00:00Z"); read.mockReset();
    writer = new McpDeliveryWrites(new PlanningService(providers, db, () => Timestamp.fromMillis(clock)), db, [actor.employeeId], undefined,
      () => clock, async () => image);
    await db.doc(familyRef).set({ active: true });
    for (const [employeeId, displayName] of [[actor.employeeId, "합성호출자"], [ownerId, "합성대상"]]) {
      await db.doc(`employees/${employeeId}`).set({ employeeId, displayName, status: "active", firebaseUid: employeeId === actor.employeeId ? actor.uid : "synthetic-owner", roleScopes: ["delivery"] });
      await route(employeeId).set({ employeeId, customerIds: ["mcp-delivery-existing"], revision: 3, updatedAt: Timestamp.fromMillis(clock), updatedByEmployeeId: employeeId });
      await day(employeeId).set({ employeeId, deliveryDateKey: date(), customerIds: ["mcp-delivery-existing"], hasOverride: true, revision: 2 });
      await db.recursiveDelete(aliases(employeeId));
    }
    await db.doc(`authz/${actor.uid}`).set({ employeeId: actor.employeeId, active: true, sessionVersion: 1, permissionsVersion: 1 });
    await db.doc("deliveryPlanningRates/scan_company").set({ date: date(), count: 0 });
    await db.doc(`deliveryPlanningRates/scan_employee_${actor.employeeId}`).set({ date: date(), count: 0 });
  });
  afterAll(async () => {
    if (!db || process.env.GCLOUD_PROJECT !== "demo-onnuriway" || !process.env.FIRESTORE_EMULATOR_HOST) return;
    for (const employeeId of [actor.employeeId, ownerId, "MCP-DELIVERY-DUPLICATE"]) {
      await db.doc(`employees/${employeeId}`).delete(); await route(employeeId).delete();
      await db.doc(`companies/onnuri/deliveryPhotoDays/${employeeId}_2026-11-08`).delete();
      await db.recursiveDelete(aliases(employeeId));
    }
    for (const path of [...customerIds.map((id) => `companies/onnuri/customers/${id}`), ...ownedPhotoPaths,
      `authz/${actor.uid}`, familyRef, `deliveryPlanningRates/scan_employee_${actor.employeeId}`, "companies/onnuri/inventoryProducts/mcp-delivery-preserved"]) await db.doc(path).delete();
    for (const [collection, field] of [["mcpPrivate", "actor.uid"], ["requestLocks", "actorUid"], ["auditLogs", "actorUid"]]) {
      const records = await db.collection(collection!).where(field!, "==", actor.uid).get();
      for (const record of records.docs) await record.ref.delete();
    }
  });
  it("prepares without list/alias writes and attributes named employee registration to the real caller", async () => {
    const callerBefore = await route(actor.employeeId).get(), before = await route(ownerId).get();
    const result = await preview(extraction(), { employeeName: "합성대상" });
    expect(result.summary.rows[0]).toMatchObject({ status: "matched", customerId: "mcp-delivery-c1" });
    expect((await route(ownerId).get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
    expect((await aliases(ownerId).get()).empty).toBe(true);
    const committed = await writer.commit(commitInput(result), actor, authorization);
    expect(committed.summary).toMatchObject({ state: "committed", registeredCount: 1, owner: { employeeId: ownerId } });
    expect((await route(ownerId).get()).get("customerIds")).toEqual(["mcp-delivery-existing", "mcp-delivery-c1"]);
    expect((await day(ownerId).get()).get("customerIds")).toEqual(["mcp-delivery-existing", "mcp-delivery-c1"]);
    expect((await route(ownerId).get()).get("updatedByEmployeeId")).toBe(actor.employeeId);
    expect((await route(actor.employeeId).get()).updateTime!.isEqual(callerBefore.updateTime!)).toBe(true);
    const audits = await db.collection("auditLogs").where("eventType", "==", "MCP_DELIVERY_CUSTOMERS_REGISTERED").get();
    expect(audits.docs.some((d) => d.get("targetId") === ownerId && d.get("actorUid") === actor.uid)).toBe(true);
    const persisted = JSON.stringify((await db.doc(`mcpPrivate/delivery-plan-${result.summary.planId}`).get()).data());
    expect(persisted).not.toContain("oaiusercontent"); expect(persisted).not.toContain("file-"); expect(persisted).not.toContain("private-signature");
    expect(persisted).not.toContain(result.approval!.approvalToken); expect(persisted).not.toContain(image.toString("base64"));
  });
  it("serializes simultaneous commits and replays after midnight, expiry and plan removal", async () => {
    const p = await preview(), input = commitInput(p);
    const result = await Promise.all([writer.commit(input, actor, authorization), writer.commit(input, actor, authorization)]);
    expect(result.map((r) => r.summary.replayed).sort()).toEqual([false, true]);
    const revision = (await route(actor.employeeId).get()).get("revision");
    clock += 2 * 86400_000; await db.doc(`mcpPrivate/delivery-plan-${p.summary.planId}`).delete();
    expect((await writer.commit(input, actor, authorization)).summary.replayed).toBe(true);
    expect((await route(actor.employeeId).get()).get("revision")).toBe(revision);
    await expect(writer.commit({ ...input, dateConfirmed: true }, actor, authorization)).rejects.toThrow();
  });
  it("requires only a batch date confirmation and preserves each source original date", async () => {
    const p = await preview(extraction(["합성푸드"], "invoice", "2026-11-09"));
    expect(p.summary.rows[0]).toMatchObject({ status: "matched", date: "2026-11-09", needsDateConfirmation: true });
    await expect(writer.commit(commitInput(p), actor, authorization)).rejects.toThrow();
    expect((await writer.commit({ ...commitInput(p), dateConfirmed: true }, actor, authorization)).summary.registeredCount).toBe(1);
  });
  it("renews an expired preview with cached extraction and rejects its former approval", async () => {
    read.mockResolvedValue(extraction()); const input = deliveryPreviewInput.parse({ files: [file()] });
    const old = await writer.preview(input, actor, authorization); clock += 31 * 60000;
    await expect(writer.commit(commitInput(old), actor, authorization)).rejects.toThrow();
    const renewed = await writer.preview(input, actor, authorization);
    expect(renewed.summary.matchedCount).toBe(1); expect(read).toHaveBeenCalledTimes(1);
    await expect(writer.commit(commitInput(old), actor, authorization)).rejects.toThrow();
    expect((await writer.commit(commitInput(renewed), actor, authorization)).summary.registeredCount).toBe(1);
  });
  it("partially approves clear rows and remembers selected shorthand only for the target", async () => {
    const p = await preview(extraction(["합성푸드", "합유"]), { employeeId: ownerId });
    const first = await writer.commit(commitInput(p), actor, authorization);
    expect(first.summary).toMatchObject({ registeredCount: 1, reviewCount: 1, state: "awaiting_approval" });
    const row = first.summary.rows.find((r) => r.status === "review")!;
    const second = await writer.commit({ ...commitInput(first), decisions: [{ rowId: row.rowId, action: "connect", customerId: "mcp-delivery-c2",
      rememberAlias: true, aliasText: row.rawName, expectedAliasRevision: null }] }, actor, authorization);
    expect(second.summary.registeredCount).toBe(2);
    const remembered = (await aliases(ownerId).doc(photoAliasKey("합유")).get()).data()!;
    expect(remembered).toMatchObject({ customerId: "mcp-delivery-c2", updatedByEmployeeId: actor.employeeId, confirmedByUid: actor.uid });
    expect((await aliases(actor.employeeId).get()).empty).toBe(true);
    expect((await preview(extraction(["합유"]), { employeeId: ownerId })).summary.rows[0]).toMatchObject({ status: "matched", matchSource: "alias" });
    expect((await preview(extraction(["합유"]))).summary.rows[0]?.status).toBe("review");
  });
  it("refreshes changed catalog or aliases without another paid read and requires a fresh approval", async () => {
    const p = await preview();
    await db.doc("companies/onnuri/customers/mcp-delivery-c1").update({ revision: 2 });
    const stale = await writer.commit(commitInput(p), actor, authorization);
    expect(stale.summary.registeredCount).toBe(0); expect(stale.summary.revision).toBeGreaterThan(p.summary.revision);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await writer.commit(commitInput(stale), actor, authorization)).summary.registeredCount).toBe(1);
  });
  it("rejects old scope, nonassigner, viewer, inactive target and revoked family before paid recognition", async () => {
    const input = deliveryPreviewInput.parse({ files: [file()] });
    await expect(writer.preview(input, actor, { ...authorization, canWrite: false })).rejects.toMatchObject({ details: { reason: "mcp-delivery-consent" } });
    const limited = new McpDeliveryWrites(new PlanningService(providers, db), db, [], undefined, () => clock, async () => image);
    await expect(limited.preview({ ...input, target: { employeeId: ownerId } }, actor, authorization)).rejects.toThrow();
    await expect(writer.preview(input, { ...actor, roleScopes: ["viewer"] }, authorization)).rejects.toThrow();
    await db.doc(`employees/${ownerId}`).update({ status: "inactive" });
    expect((await writer.preview({ ...input, target: { employeeId: ownerId } }, actor, authorization)).summary.state).toBe("target_required");
    await db.doc(familyRef).update({ active: false });
    await expect(writer.preview(input, actor, authorization)).rejects.toThrow(); expect(read).not.toHaveBeenCalled();
  });
  it("does not choose duplicate or prefix employee names and rechecks active target at commit", async () => {
    await db.doc("employees/MCP-DELIVERY-DUPLICATE").set({ employeeId: "MCP-DELIVERY-DUPLICATE", displayName: "합성대상", status: "active" });
    const p = await preview(extraction(), { employeeName: "합성대상" });
    expect(p.summary.state).toBe("target_required"); expect(p.summary.employeeCandidates).toHaveLength(2); expect(read).not.toHaveBeenCalled();
    expect((await preview(extraction(), { employeeName: "합성대" })).summary.state).toBe("target_required");
    const selected = await preview(extraction(), { employeeId: ownerId });
    await db.doc(`employees/${ownerId}`).update({ status: "inactive" });
    await expect(writer.commit(commitInput(selected), actor, authorization)).rejects.toThrow();
  });
  it("processes twenty attachments two at a time, preserves failures and reuses completed reads", async () => {
    async function chunk<T>(action: () => Promise<T>) {
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Photo chunk exceeded its 50-second request budget")), 50000);
        void action().then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
      });
    }
    read.mockResolvedValue(extraction()); const files = Array.from({ length: 20 }, file);
    let p = await chunk(() => writer.preview(deliveryPreviewInput.parse({ files }), actor, authorization));
    expect(read).toHaveBeenCalledTimes(2); expect(p.summary).toMatchObject({ state: "processing", canContinue: true });
    while (p.summary.state === "processing") p = await chunk(() => writer.continue({ planId: p.approval!.planId, revision: p.approval!.revision, approvalToken: p.approval!.approvalToken, files: p.approval!.files }, actor, authorization));
    expect(read).toHaveBeenCalledTimes(20); expect(p.summary.sources.filter((s) => s.state === "complete")).toHaveLength(20);
    await writer.preview(deliveryPreviewInput.parse({ files }), actor, authorization); expect(read).toHaveBeenCalledTimes(20);
    const rate = await db.doc(`deliveryPlanningRates/scan_employee_${actor.employeeId}`).get(); expect(rate.get("count")).toBe(20);
    read.mockRejectedValueOnce(new HttpsError("unavailable", "synthetic"));
    const failed = await writer.preview(deliveryPreviewInput.parse({ files: [file()] }), actor, authorization);
    expect(failed.summary.sources[0]?.state).toBe("unknown"); expect(failed.summary.sources[0]?.message).toContain("자동");
  }, 90000);
  it("does not invalidate or double-charge a paid recognition already in flight on duplicate preview", async () => {
    let release!: (value: PhotoExtraction) => void;
    read.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const input = deliveryPreviewInput.parse({ files: [file()] }); const first = writer.preview(input, actor, authorization);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const duplicate = await writer.preview(input, actor, authorization);
    expect(duplicate.summary).toMatchObject({ state: "processing", canContinue: false });
    release(extraction()); const completed = await first; expect(completed.summary.matchedCount).toBe(1); expect(read).toHaveBeenCalledTimes(1);
    const refreshed = await writer.continue({ planId: duplicate.approval!.planId, revision: duplicate.approval!.revision, approvalToken: duplicate.approval!.approvalToken, files: [] }, actor, authorization);
    expect(refreshed.summary.matchedCount).toBe(1); expect(read).toHaveBeenCalledTimes(1);
  });
  it("recovers a completed paid read after a post-processing database failure without another paid request", async () => {
    read.mockResolvedValue(extraction());
    const planning = new PlanningService(providers, db, () => Timestamp.fromMillis(clock));
    const prepare = vi.spyOn(planning, "prepareRegistration"); prepare.mockRejectedValueOnce(new HttpsError("unavailable", "synthetic database failure"));
    const local = new McpDeliveryWrites(planning, db, [actor.employeeId], undefined, () => clock, async () => image);
    const input = deliveryPreviewInput.parse({ files: [file()] });
    await expect(local.preview(input, actor, authorization)).rejects.toThrow(); expect(read).toHaveBeenCalledTimes(1);
    clock += 61000;
    const recovered = await local.preview(input, actor, authorization);
    expect(recovered.summary.matchedCount).toBe(1); expect(recovered.summary.sources[0]?.state).toBe("complete"); expect(read).toHaveBeenCalledTimes(1);
  });
  it("shares caller scan quota, preserves photo-derived entries and leaves inventory/history untouched", async () => {
    const photoRef = db.doc(`companies/onnuri/deliveryPhotos/mcp-preserved-${randomUUID()}`);
    ownedPhotoPaths.push(photoRef.path);
    await photoRef.set({ status: "active", deliveryDateKey: date(), customerId: "mcp-delivery-photo", createdByEmployeeId: ownerId, expiresAt: Timestamp.fromMillis(clock + 60000) });
    const inventoryRef = db.doc("companies/onnuri/inventoryProducts/mcp-delivery-preserved"); await inventoryRef.set({ sentinel: "unchanged" });
    const oldPhoto = await photoRef.get(), oldStock = await inventoryRef.get();
    const p = await preview(extraction(), { employeeId: ownerId }); await writer.commit(commitInput(p), actor, authorization);
    expect((await day(ownerId).get()).get("customerIds")).toEqual(["mcp-delivery-existing", "mcp-delivery-photo", "mcp-delivery-c1"]);
    expect((await photoRef.get()).updateTime!.isEqual(oldPhoto.updateTime!)).toBe(true); expect((await inventoryRef.get()).updateTime!.isEqual(oldStock.updateTime!)).toBe(true);
    await db.doc(`deliveryPlanningRates/scan_employee_${actor.employeeId}`).set({ date: date(), count: 60 });
    read.mockClear(); const limited = await preview(extraction(), { employeeId: ownerId });
    expect(limited.summary.sources[0]?.state).toBe("failed"); expect(read).not.toHaveBeenCalled();
  });
  it("keeps a bounded plan when an additional list exceeds one hundred rows", async () => {
    read.mockResolvedValue(extraction(Array.from({ length: 60 }, () => "합성푸드")));
    const result = await writer.preview(deliveryPreviewInput.parse({ files: [file(), file()] }), actor, authorization);
    expect(result.summary.rows).toHaveLength(60); expect(result.summary.sources.map((s) => s.state)).toEqual(["complete", "failed"]);
    expect(result.summary.sources[1]?.message).toContain("최대100곳");
    const stored = (await db.doc(`mcpPrivate/delivery-plan-${result.summary.planId}`).get()).data()!;
    expect(stored.prepared.customers).toEqual([]); expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThan(700000);
  });
  it("does not charge for queued photos once the hundred-row capacity is full", async () => {
    read.mockResolvedValue(extraction(Array.from({ length: 50 }, () => "합성푸드")));
    let result = await writer.preview(deliveryPreviewInput.parse({ files: Array.from({ length: 20 }, file) }), actor, authorization);
    expect(result.summary.rows).toHaveLength(100); expect(read).toHaveBeenCalledTimes(2);
    result = await writer.continue({ planId: result.approval!.planId, revision: result.approval!.revision,
      approvalToken: result.approval!.approvalToken, files: result.approval!.files }, actor, authorization);
    expect(read).toHaveBeenCalledTimes(2); expect(result.summary.sources.filter((s) => s.state === "failed")).toHaveLength(18);
    expect(result.summary.state).toBe("awaiting_approval");
  });
  it("accepts native file descriptors over actual HTTP, challenges old scope, and verifies revoked OAuth family at commit", async () => {
    const server = createServer(); await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const oauth = new McpOAuth({ origin, resource: `${origin}/mcp`, allowedRedirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"], emulator: true },
      new FirestoreMcpStore(db), { login: async () => actor, verify: async () => undefined });
    server.on("request", createMcpHttpApp(oauth, () => `synthetic-${randomUUID()}`, undefined, { deliveryCommands: writer }));
    async function clientFor(scope: string) {
      const registered = await oauth.register({ redirect_uris: oauth.config.allowedRedirectUris }); const verifier = randomBytes(32).toString("base64url");
      const request = { response_type: "code", client_id: registered.client_id, redirect_uri: oauth.config.allowedRedirectUris[0], state: "demo-state", resource: oauth.config.resource,
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"), scope };
      const flow = await oauth.begin(request), redirect = new URL(await oauth.authorize({ flow: flow.flow, pin: "synthetic-only", consent: "allow" }, flow.browser, "demo", randomUUID()));
      const tokens = await oauth.token({ grant_type: "authorization_code", client_id: registered.client_id, redirect_uri: request.redirect_uri, resource: oauth.config.resource,
        code_verifier: verifier, code: redirect.searchParams.get("code") });
      const client = new Client({ name: "delivery-native-test", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } } }) as Transport);
      return { client, tokens, clientId: registered.client_id };
    }
    const old = await clientFor("geupsikgil:read geupsikgil:inventory.write"), current = await clientFor("geupsikgil:read geupsikgil:delivery.write");
    try {
      const listed = (await current.client.listTools()).tools; expect(listed.map((t) => t.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
      const tool = listed.find((t) => t.name === "preview_delivery_registration")!;
      expect(tool._meta?.["openai/fileParams"]).toEqual(["files"]);
      const filesSchema = tool.inputSchema.properties!.files as { items: { properties: Record<string, unknown>; required: string[] } };
      expect(Object.keys(filesSchema.items.properties)).toEqual(["download_url", "file_id", "mime_type", "file_name"]);
      expect(filesSchema.items.required).toEqual(["download_url", "file_id"]);
      expect(listed.find((t) => t.name === "commit_delivery_registration")?._meta?.ui).toMatchObject({ visibility: ["app"] });
      const args = { files: [file()] };
      const denied = await old.client.callTool({ name: "preview_delivery_registration", arguments: args });
      expect(denied.isError).toBe(true); expect(denied._meta?.["mcp/www_authenticate"]).toEqual([expect.stringContaining("geupsikgil:delivery.write")]);
      expect(denied._meta?.["mcp/www_authenticate"]).toEqual([expect.stringContaining("geupsikgil:inventory.write")]);
      expect((await oauth.writeAuthorization(current.tokens.access_token, "geupsikgil:delivery.write")).consentScopes).toEqual(["geupsikgil:read", "geupsikgil:delivery.write"]);
      expect(read).not.toHaveBeenCalled(); read.mockResolvedValue(extraction());
      const prepared = await current.client.callTool({ name: "preview_delivery_registration", arguments: args });
      expect(prepared.isError).not.toBe(true); expect(prepared.structuredContent).toMatchObject({ state: "awaiting_approval", matchedCount: 1, registeredCount: 0 });
      const approval = prepared._meta!.deliveryApproval as DeliveryResponse["approval"];
      expect(JSON.stringify(prepared.structuredContent)).not.toContain(approval!.approvalToken);
      await oauth.revoke({ token: current.tokens.refresh_token, client_id: current.clientId });
      const reconstructed = { summary: prepared.structuredContent, approval } as DeliveryResponse;
      await expect(writer.commit(commitInput(reconstructed), actor, await oauth.writeAuthorization(current.tokens.access_token, "geupsikgil:delivery.write"))).rejects.toThrow();
      expect((await route(actor.employeeId).get()).get("customerIds")).toEqual(["mcp-delivery-existing"]);
    } finally { await old.client.close(); await current.client.close(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  }, 30000);
});
