import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { warn } from "firebase-functions/logger";
import { z } from "zod";
import { verifyCustomerTransactionActor } from "../customer/customer-authorization.js";
import { deliveryDateKeyInSeoul } from "../delivery-photo/delivery-photo-service.js";
import { PlanningService } from "../delivery-planning/planning-service.js";
import { preparedRegistrationSchema, registrationDecisionSchema, registrationOwnerSchema, type PreparedRegistration, type RegistrationOwner, type RegistrationSource } from "../delivery-planning/registration-contract.js";
import { getAdminFirestore } from "../shared/firebase-admin.js";
import type { McpPrincipal } from "./authorization.js";
import type { InventoryWriteAuthorization } from "./inventory-write.js";
import { deliveryFileSchema, downloadDeliveryFile, prepareDeliveryFile, photoFailureDiagnostic, type DeliveryFile, type PhotoFailureStage } from "./delivery-files.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const targetSchema = z.object({ employeeId: id.optional(), employeeName: z.string().trim().min(1).max(120).optional() }).strict()
  .refine((v) => !(v.employeeId && v.employeeName), "Select one employee reference");
export const deliveryPreviewInput = z.object({ files: z.array(deliveryFileSchema).min(1).max(20),
  target: targetSchema.default({}) }).strict();
const capability = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const deliveryContinueInput = z.object({ planId: z.uuid(), revision: z.number().int().positive(), approvalToken: capability,
  files: z.array(deliveryFileSchema).max(20) }).strict();
export const deliveryCommitInput = z.object({ planId: z.uuid(), revision: z.number().int().positive(), approvalToken: capability,
  dateConfirmed: z.boolean(), decisions: z.array(registrationDecisionSchema).min(1).max(100) }).strict();
export const deliveryResultSchema = z.object({ status: z.literal("ok"), state: z.enum(["target_required", "processing", "awaiting_approval", "committed"]),
  planId: z.uuid().nullable(), revision: z.number().int().nonnegative(), owner: registrationOwnerSchema.nullable(), date: z.string(),
  employeeCandidates: z.array(registrationOwnerSchema).max(50), rows: preparedRegistrationSchema.shape.rows,
  sources: z.array(z.object({ sourceId: z.string(), state: z.enum(["queued", "processing", "complete", "failed", "unknown"]), message: z.string() }).strict()).max(20),
  matchedCount: z.number().int().nonnegative(), registeredCount: z.number().int().nonnegative(), reviewCount: z.number().int().nonnegative(),
  dateConfirmationRequired: z.boolean(), dateConfirmed: z.boolean(), canContinue: z.boolean(), replayed: z.boolean(), note: z.string(),
}).strict();
type Summary = z.infer<typeof deliveryResultSchema>;
type FileState = { key: string; sourceId: string; state: "queued" | "processing" | "complete" | "failed" | "unknown"; message: string; startedAt?: number };
type Plan = { actor: McpPrincipal; binding: string; owner: RegistrationOwner; date: string; inputHash: string;
  approvalHash: string; approvalHashes: string[]; revision: number; validUntil: number; expiresAtTTL: Timestamp;
  files: FileState[]; prepared: PreparedRegistration; dateConfirmed: boolean };
type Receipt = { actor: McpPrincipal; binding: string; owner: RegistrationOwner; approvalHash: string; inputHash: string; result: Summary };
export type DeliveryApproval = { planId: string; revision: number; approvalToken: string; files: DeliveryFile[]; customers: PreparedRegistration["customers"] };
export type DeliveryResponse = { summary: Summary; approval?: DeliveryApproval; targetFiles?: DeliveryFile[] };
const hash = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const uuid = (value: string) => { const h = hash(value); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const sameToken = (token: string, digest: string) => digest.length === 64 && timingSafeEqual(Buffer.from(hash(token)), Buffer.from(digest));
const nextToken = (token: string, revision: number) => createHmac("sha256", token).update(`delivery-approval-${revision}`).digest("base64url");
const expire = () => new HttpsError("failed-precondition", "승인 시간이 지났어요. 사진 등록을 다시 열어주세요.", { reason: "mcp-preview-expired" });
const conflict = () => new HttpsError("aborted", "등록 결과가 바뀌었어요. 최신 카드를 확인해주세요.");
export const DELIVERY_REGISTRATION_MAX_ROWS = 100;
export const DELIVERY_PLAN_MAX_BYTES = 700_000;
function storedPlan(plan: Plan) {
  const value = { ...plan, prepared: { ...plan.prepared, customers: [] } };
  if (plan.prepared.rows.length > DELIVERY_REGISTRATION_MAX_ROWS || Buffer.byteLength(JSON.stringify(value)) > DELIVERY_PLAN_MAX_BYTES) {
    throw new HttpsError("resource-exhausted", "한 번에 최대100곳을 등록할 수 있어요. 남은 사진은 별도로 등록해주세요.");
  }
  return value;
}
export class McpDeliveryWrites {
  constructor(private readonly planning: PlanningService, private readonly db: Firestore = getAdminFirestore(),
    private readonly assigners: readonly string[] = [], private readonly allowedFileHosts: readonly string[] = ["files.oaiusercontent.com"],
    private readonly now: () => number = Date.now,
    private readonly download: typeof downloadDeliveryFile = downloadDeliveryFile) {}
  private date() { return deliveryDateKeyInSeoul(new Date(this.now())); }
  private async authorize(tx: Transaction, actor: McpPrincipal, authorization: InventoryWriteAuthorization, owner?: RegistrationOwner) {
    if (!authorization.canWrite) throw new HttpsError("permission-denied", "납품처 등록 동의가 필요합니다.", { reason: "mcp-delivery-consent" });
    if (!actor.roleScopes.some((s) => s === "delivery" || s === "sales")) throw new HttpsError("permission-denied", "납품처 등록 권한이 없습니다.");
    if (owner && owner.employeeId !== actor.employeeId && !this.assigners.includes(actor.employeeId)) throw new HttpsError("permission-denied", "다른 직원에게 등록할 권한이 없습니다.");
    await authorization.check(tx);
    if (owner) await this.planning.checkRegistrationOwner(tx, actor, owner);
    else await verifyCustomerTransactionActor(this.db, tx, actor);
  }
  private async target(input: z.infer<typeof targetSchema>, actor: McpPrincipal, authorization: InventoryWriteAuthorization) {
    return this.db.runTransaction(async (tx) => {
      await this.authorize(tx, actor, authorization);
      if ((input.employeeName || input.employeeId && input.employeeId !== actor.employeeId) && !this.assigners.includes(actor.employeeId)) {
        throw new HttpsError("permission-denied", "다른 직원에게 등록할 권한이 없습니다.");
      }
      const snapshots = input.employeeName
        ? (await tx.get(this.db.collection("employees").where("status", "==", "active").limit(501))).docs
        : [await tx.get(this.db.doc(`employees/${input.employeeId ?? actor.employeeId}`))];
      if (snapshots.length > 500) throw new HttpsError("resource-exhausted", "직원 이름을 더 자세히 입력해주세요.");
      const all = snapshots.flatMap((doc) => {
        const parsed = registrationOwnerSchema.safeParse({ employeeId: doc.id, displayName: doc.get("displayName") });
        return doc.exists && doc.get("status") === "active" && doc.get("employeeId") === doc.id && parsed.success ? [parsed.data] : [];
      });
      const exact = input.employeeName ? all.filter((e) => e.displayName === input.employeeName) : all;
      const candidates = input.employeeName ? all.filter((e) => e.displayName.includes(input.employeeName!)).slice(0, 50) : all;
      return { owner: exact.length === 1 ? exact[0]! : null, candidates };
    });
  }
  private validate(plan: Plan | undefined, actor: McpPrincipal, authorization: InventoryWriteAuthorization, token: string) {
    if (!plan || plan.binding !== authorization.binding || hash(plan.actor) !== hash(actor) || !plan.approvalHashes.some((digest) => sameToken(token, digest))) {
      throw new HttpsError("permission-denied", "승인 정보를 확인하지 못했어요.");
    }
  }
  private result(planId: string, plan: Plan, replayed = false): Summary {
    const pending = plan.files.some((f) => f.state === "queued" || f.state === "processing");
    const actionable = plan.prepared.rows.some((r) => r.status === "matched" || r.status === "review");
    return deliveryResultSchema.parse({ status: "ok", state: pending ? "processing" : actionable || !plan.prepared.rows.length ? "awaiting_approval" : "committed", planId,
      revision: plan.revision, owner: plan.owner, date: plan.date, employeeCandidates: [], rows: plan.prepared.rows,
      sources: plan.files.map(({ sourceId, state, message }) => ({ sourceId, state, message })),
      matchedCount: plan.prepared.rows.filter((r) => r.status === "matched").length,
      registeredCount: plan.prepared.rows.filter((r) => r.status === "registered").length,
      reviewCount: plan.prepared.rows.filter((r) => r.status === "review").length,
      dateConfirmationRequired: !plan.dateConfirmed && plan.prepared.rows.some((r) => ["matched", "review"].includes(r.status) && r.needsDateConfirmation),
      dateConfirmed: plan.dateConfirmed, canContinue: !plan.files.some((f) => f.state === "processing") && plan.files.some((f) => f.state === "queued"),
      replayed, note: "명확한 거래처와 선택한 항목을 한 번 승인합니다. 확인하지 않은 항목은 남겨둡니다." });
  }
  private response(planId: string, plan: Plan, token: string, files: DeliveryFile[], replayed = false): DeliveryResponse {
    return { summary: this.result(planId, plan, replayed), approval: { planId, revision: plan.revision, approvalToken: token,
      files: files.filter((f) => plan.files.some((p) => p.key === hash(f.file_id) && p.state === "queued")), customers: plan.prepared.customers } };
  }
  async preview(raw: z.infer<typeof deliveryPreviewInput>, actor: McpPrincipal, authorization: InventoryWriteAuthorization): Promise<DeliveryResponse> {
    const input = deliveryPreviewInput.parse(raw); const date = this.date();
    if (new Set(input.files.map((f) => hash(f.file_id))).size !== input.files.length) throw new HttpsError("invalid-argument", "같은 사진은 한 번만 첨부해주세요.");
    const selected = await this.target(input.target, actor, authorization);
    if (!selected.owner) return { summary: deliveryResultSchema.parse({ status: "ok", state: "target_required", planId: null,
      revision: 0, owner: null, date, employeeCandidates: selected.candidates, rows: [], sources: [], matchedCount: 0, registeredCount: 0,
      reviewCount: 0, dateConfirmationRequired: false, dateConfirmed: false, canContinue: false, replayed: false, note: "등록할 직원을 선택해주세요. 사진 분석은 시작하지 않았어요." }), targetFiles: input.files };
    const owner = selected.owner;
    const inputHash = hash({ owner, date, fileKeys: input.files.map((f) => hash(f.file_id)) });
    const planId = uuid(`${actor.uid}:${authorization.binding}:${inputHash}`); const ref = this.db.doc(`mcpPrivate/delivery-plan-${planId}`);
    const token = randomBytes(32).toString("base64url");
    const plan = await this.db.runTransaction(async (tx) => {
      await this.authorize(tx, actor, authorization, owner);
      const existing = await tx.get(ref); const old = existing.data() as Plan | undefined;
      if (old && (old.inputHash !== inputHash || hash(old.actor) !== hash(actor) || old.binding !== authorization.binding)) throw conflict();
      const renewing = old ? old.validUntil <= this.now() : false;
      if (old) {
        for (const source of old.files.filter((f) => f.state === "unknown" || f.state === "processing" && (f.startedAt ?? 0) + 60_000 < this.now())) {
          const cached = await this.planning.registrationPhotoResult(tx, uuid(`${planId}:${source.key}`), actor);
          if (cached && !old.prepared.sources.some((s) => s.sourceId === source.sourceId)) {
            if (!cached.extraction.rows.length) {
              source.state = "failed"; source.message = "거래처 목록을 찾지 못했어요. 상호가 보이도록 다시 촬영해주세요.";
            } else if (old.prepared.sources.reduce((count, item) => count + item.extraction.rows.length, 0) + cached.extraction.rows.length > DELIVERY_REGISTRATION_MAX_ROWS
              || Buffer.byteLength(JSON.stringify([...old.prepared.sources, cached])) > 250_000) {
              source.state = "failed"; source.message = "한 번에 최대100곳입니다. 이 사진은 별도로 등록해주세요.";
            } else {
              old.prepared.sources.push({ sourceId: source.sourceId, ...cached }); source.state = "complete"; source.message = "";
            }
          }
        }
      }
      if (old && !renewing && old.approvalHashes.length >= 8) throw new HttpsError("resource-exhausted", "원래 사진 등록 카드에서 계속해주세요.");
      const value: Plan = old ? { ...old, approvalHashes: renewing ? [hash(token)] : [...old.approvalHashes, hash(token)],
        revision: old.revision + (renewing ? 1 : 0), validUntil: renewing ? this.now() + 30 * 60_000 : old.validUntil,
        expiresAtTTL: Timestamp.fromMillis(this.now() + 48 * 60 * 60_000),
        files: old.files.map((f) => f.state === "processing" && (f.startedAt ?? 0) + 60_000 < this.now()
          ? { ...f, state: "unknown", message: "이전 분석 결과를 확인하지 못했어요. 자동 재분석하지 않았어요." } : f) }
        : { actor, binding: authorization.binding, owner, date, inputHash, approvalHash: hash(token), approvalHashes: [hash(token)], revision: 1,
          validUntil: this.now() + 30 * 60_000, expiresAtTTL: Timestamp.fromMillis(this.now() + 48 * 60 * 60_000),
          files: input.files.map((f, i) => ({ key: hash(f.file_id), sourceId: `source-${i + 1}`, state: "queued", message: "" })),
          prepared: { sources: [], rows: [], basisHash: "", customers: [] }, dateConfirmed: false };
      tx.set(ref, storedPlan(value)); return value;
    });
    return this.advance(planId, plan.revision, token, input.files, actor, authorization);
  }
  async continue(raw: z.infer<typeof deliveryContinueInput>, actor: McpPrincipal, authorization: InventoryWriteAuthorization) {
    const input = deliveryContinueInput.parse(raw);
    return this.advance(input.planId, input.revision, input.approvalToken, input.files, actor, authorization);
  }
  private async advance(planId: string, revision: number, token: string, files: DeliveryFile[], actor: McpPrincipal, authorization: InventoryWriteAuthorization) {
    const deadline = Date.now() + 47_000;
    const ref = this.db.doc(`mcpPrivate/delivery-plan-${planId}`);
    const claimed = await this.db.runTransaction(async (tx) => {
      const plan = (await tx.get(ref)).data() as Plan | undefined;
      this.validate(plan, actor, authorization, token); await this.authorize(tx, actor, authorization, plan!.owner);
      plan!.prepared.customers = await this.planning.registrationCustomerChoices(tx, actor, plan!.owner);
      if (plan!.validUntil <= this.now() || plan!.date !== this.date()) throw expire();
      if (plan!.revision !== revision) return { plan: plan!, selected: [] as FileState[], stale: true };
      if (files.some((f) => !plan!.files.some((p) => p.key === hash(f.file_id)))) throw new HttpsError("invalid-argument", "첨부 사진이 변경되었어요.");
      if (plan!.files.some((f) => f.state === "processing")) return { plan: plan!, selected: [] as FileState[] };
      const capacityFull = plan!.prepared.sources.reduce((count, source) => count + source.extraction.rows.length, 0) >= DELIVERY_REGISTRATION_MAX_ROWS;
      const blocked = capacityFull && plan!.files.some((f) => f.state === "queued");
      if (blocked) {
        plan!.files = plan!.files.map((f) => f.state === "queued" ? { ...f, state: "failed", message: "한 번에 최대100곳입니다. 이 사진은 별도로 등록해주세요." } : f);
      }
      const selected = plan!.files.filter((p) => p.state === "queued" && files.some((f) => hash(f.file_id) === p.key)).slice(0, 2);
      if (plan!.files.some((p) => p.state === "queued") && !selected.length) throw new HttpsError("failed-precondition", "남은 첨부 사진을 확인하지 못했어요. 원래 등록 카드에서 계속해주세요.");
      const next = { ...plan!, files: plan!.files.map((p) => selected.some((s) => s.key === p.key) ? { ...p, state: "processing" as const, startedAt: this.now() } : p) };
      if (selected.length || blocked) tx.set(ref, storedPlan(next));
      return { plan: next, selected };
    });
    if ("stale" in claimed || !claimed.selected.length && claimed.plan.files.some((f) => f.state === "processing")) return this.response(planId, claimed.plan, token, files);
    const signal = AbortSignal.timeout(39_000);
    const results = await Promise.all(claimed.selected.map(async (source): Promise<{ source: FileState; recognized: RegistrationSource | null; message: string; unknown: boolean }> => {
      const file = files.find((f) => hash(f.file_id) === source.key)!;
      let stage: PhotoFailureStage = "download";
      try {
        const bytes = await this.download(file, AbortSignal.any([signal, AbortSignal.timeout(8_000)]), this.allowedFileHosts);
        stage = "prepare";
        const prepared = await prepareDeliveryFile(bytes, file.mime_type);
        stage = "authorization";
        await this.db.runTransaction((tx) => this.authorize(tx, actor, authorization, claimed.plan.owner));
        stage = "recognition";
        const extraction = await this.planning.readRegistrationPhoto(prepared.image, prepared.contentHash,
          uuid(`${planId}:${source.key}`), claimed.plan.date, actor, signal);
        if (!extraction.rows.length) return { source, recognized: null, unknown: false, message: "거래처 목록을 찾지 못했어요. 상호가 보이도록 다시 촬영해주세요." };
        return { source, recognized: { sourceId: source.sourceId, contentHash: prepared.contentHash, extraction } satisfies RegistrationSource, message: "", unknown: false };
      } catch (error) {
        warn("mcp_delivery_photo_failed", photoFailureDiagnostic(stage, error, file.download_url));
        const uncertain = signal.aborted || error instanceof HttpsError && ["unavailable", "deadline-exceeded"].includes(error.code);
        return { source, recognized: null, unknown: uncertain, message: uncertain ? "분석 결과를 확인하지 못했어요. 자동 재분석하지 않았어요." : "사진을 처리하지 못했어요. 다시 첨부해서 새 요청으로 진행해주세요." };
      }
    }));
    const recognized = [...claimed.plan.prepared.sources];
    for (const result of results) {
      if (!result.recognized) continue;
      if (recognized.reduce((count, source) => count + source.extraction.rows.length, 0) + result.recognized.extraction.rows.length > DELIVERY_REGISTRATION_MAX_ROWS
        || Buffer.byteLength(JSON.stringify([...recognized, result.recognized])) > 250_000) {
        result.recognized = null; result.message = "한 번에 최대100곳입니다. 이 사진은 별도로 등록해주세요.";
      } else recognized.push(result.recognized);
    }
    const refreshed = await this.planning.prepareRegistration(recognized, actor, claimed.plan.owner, claimed.plan.date);
    const prepared = { ...refreshed, rows: refreshed.rows.map((row) => {
      const old = claimed.plan.prepared.rows.find((r) => r.rowId === row.rowId);
      return old && ["registered", "skipped"].includes(old.status) ? { ...old, aliasRevision: row.aliasRevision } : row;
    }) };
    const updated = await this.db.runTransaction(async (tx) => {
      const plan = (await tx.get(ref)).data() as Plan | undefined;
      this.validate(plan, actor, authorization, token); await this.authorize(tx, actor, authorization, plan!.owner);
      if (plan!.revision !== revision) throw conflict();
      if (plan!.validUntil <= this.now() || plan!.date !== this.date()) throw expire();
      if (Date.now() >= deadline) throw new HttpsError("deadline-exceeded", "사진 처리 결과를 확인하지 못했어요.");
      const next = { ...plan!, revision: revision + 1, prepared, files: plan!.files.map((f) => {
        const result = results.find((r) => r.source.key === f.key);
        return result ? { ...f, state: result.recognized ? "complete" as const : result.unknown ? "unknown" as const : "failed" as const, message: result.message } : f;
      }) };
      tx.set(ref, storedPlan(next)); return next;
    });
    return this.response(planId, updated, token, files);
  }
  async commit(raw: z.infer<typeof deliveryCommitInput>, actor: McpPrincipal, authorization: InventoryWriteAuthorization): Promise<DeliveryResponse> {
    const input = deliveryCommitInput.parse(raw); const { approvalToken, ...choices } = input;
    const inputHash = hash(choices); const ref = this.db.doc(`mcpPrivate/delivery-plan-${input.planId}`);
    const receiptRef = this.db.doc(`mcpPrivate/delivery-receipt-${input.planId}-${input.revision}`);
    try { return await this.db.runTransaction(async (tx) => {
      const receipt = (await tx.get(receiptRef)).data() as Receipt | undefined;
      if (receipt) {
        if (receipt.binding !== authorization.binding || hash(receipt.actor) !== hash(actor) || !sameToken(approvalToken, receipt.approvalHash)
          || receipt.inputHash !== inputHash) throw new HttpsError("permission-denied", "이미 다른 입력으로 승인한 요청이에요.");
        await this.authorize(tx, actor, authorization, receipt.owner);
        const summary = { ...receipt.result, replayed: true };
        return { summary, approval: { planId: input.planId, revision: summary.revision, approvalToken: nextToken(approvalToken, summary.revision), files: [],
          customers: await this.planning.registrationCustomerChoices(tx, actor, receipt.owner) } };
      }
      const plan = (await tx.get(ref)).data() as Plan | undefined;
      this.validate(plan, actor, authorization, approvalToken); await this.authorize(tx, actor, authorization, plan!.owner);
      if (plan!.revision !== input.revision) throw conflict();
      if (plan!.validUntil <= this.now() || plan!.date !== this.date()) throw expire();
      if (plan!.files.some((f) => ["queued", "processing"].includes(f.state))) throw new HttpsError("failed-precondition", "사진 분석이 끝난 뒤 승인해주세요.");
      const result = await this.planning.approveRegistration(tx, actor, plan!.owner, plan!.date, plan!.prepared, input.decisions,
        plan!.dateConfirmed || input.dateConfirmed, uuid(`${input.planId}:${input.revision}`));
      const token = nextToken(approvalToken, input.revision + 1);
      const next = { ...plan!, revision: input.revision + 1, prepared: result.prepared, dateConfirmed: plan!.dateConfirmed || input.dateConfirmed,
        approvalHash: hash(token), approvalHashes: [hash(token)] };
      const summary = this.result(input.planId, next);
      tx.set(ref, storedPlan(next));
      const newReceipt = { actor, binding: authorization.binding, owner: plan!.owner, approvalHash: hash(approvalToken),
        inputHash, result: summary, createdAt: Timestamp.fromMillis(this.now()) };
      if (Buffer.byteLength(JSON.stringify(newReceipt)) > DELIVERY_PLAN_MAX_BYTES) throw new HttpsError("resource-exhausted", "등록할 항목을 나누어 선택해주세요.");
      tx.create(receiptRef, newReceipt);
      return this.response(input.planId, next, token, []);
    }); } catch (error) {
      if (error instanceof HttpsError && (error.details as { reason?: string } | undefined)?.reason === "mcp-registration-stale") {
        const refreshed = await this.advance(input.planId, input.revision, approvalToken, [], actor, authorization);
        return { ...refreshed, summary: { ...refreshed.summary, note: "거래처 정보가 바뀌어 저장하지 않았어요. 연결 결과를 다시 확인하고 승인해주세요." } };
      }
      throw error;
    }
  }
}
