import { createHash } from "node:crypto";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import type { z } from "zod";
import { invoiceImage } from "../delivery-planning/planning-providers.js";
import { inventoryToday } from "./inventory-calendar.js";
import { verifyInventoryTransactionActor, type InventoryActor } from "./inventory-authorization.js";
import { labelReadingSchema, type LabelReading, type RegistrationOutcome, type scanImageInput } from "./inventory-scan-contract.js";

const company = "companies/onnuri/";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const expires = (now: Date, days: number) => Timestamp.fromMillis(now.getTime() + days * 86_400_000);
export async function analyzeInventoryImage(db: Firestore, input: z.infer<typeof scanImageInput>, actor: InventoryActor,
  analyze: (image: Buffer, reference?: Buffer) => Promise<LabelReading>, now = new Date()): Promise<LabelReading> {
  const ref = db.doc(company + "inventoryScanRequests/" + input.requestId);
  const day = inventoryToday(now);
  const usage = [db.doc(company + "inventoryScanUsage/" + day), db.doc(company + "inventoryScanUsage/" + day + "-" + hash(actor.employeeId))];
  const primary = (input.purpose === "expiry" ? "expiry:" : "") + input.contentType + ":" + input.fileBase64;
  const fingerprint = hash(input.referenceJpeg ? primary + ":" + input.referenceJpeg : primary);
  const [image, reference] = await Promise.all([invoiceImage(input.fileBase64, input.contentType),
    input.referenceJpeg ? invoiceImage(input.referenceJpeg, "image/jpeg", 960) : undefined]);
  const plan = await db.runTransaction(async tx => {
    await verifyInventoryTransactionActor(db, tx, actor, "write");
    const saved = (await tx.get(ref)).data();
    if (saved) {
      const priorSingle = reference && saved.state === "ready" && saved.fingerprint === hash(primary);
      if (saved.uid !== actor.uid || (saved.fingerprint !== fingerprint && !priorSingle)) throw new HttpsError("already-exists", "이 촬영 요청을 확인할 수 없습니다.");
      if (saved.state === "ready") {
        const reading = labelReadingSchema.parse(saved.reading);
        delete reading.faceComparison;
        const mark = labelReadingSchema.shape.expiryMark.safeParse(saved.expiryMark);
        if (mark.success && mark.data && reading.kind === "single" && !reading.expiry) reading.expiryMark = mark.data;
        const comparison = labelReadingSchema.shape.faceComparison.safeParse(saved.faceComparison);
        if (reference && !priorSingle && reading.kind === "single" && comparison.success && comparison.data) reading.faceComparison = comparison.data;
        return { cached: reading } as const;
      }
      if (saved.state === "pending") throw new HttpsError("failed-precondition", "앞선 사진 요청이 처리 중이에요.");
      if (saved.state !== "failed" || !input.retryFailed) throw new HttpsError("failed-precondition", "이 사진의 판독을 마치지 못했어요. 사진 판독을 다시 눌러주세요.");
    }
    const counts = await Promise.all(usage.map(counter => tx.get(counter)));
    const limits = [250, 60];
    if (counts.some((s, index) => Number(s.get("count") ?? 0) >= limits[index]!)) throw new HttpsError("resource-exhausted", "오늘 사진 판독 횟수를 모두 사용했어요. 직접 입력을 이용해주세요.");
    // One model call reads fields. Reserve a second call only when both quotas can cover the photo comparison.
    const compare = !!reference && counts.every((s, index) => Number(s.get("count") ?? 0) + 2 <= limits[index]!);
    counts.forEach((s, index) => tx.set(usage[index]!, { count: Number(s.get("count") ?? 0) + (compare ? 2 : 1), expiresAt: expires(now, 2) }));
    if (saved) tx.update(ref, { state: "pending", expiresAt: expires(now, 1) });
    else tx.create(ref, { uid: actor.uid, fingerprint, state: "pending", expiresAt: expires(now, 1) });
    return { compare } as const;
  });
  if (plan.cached) return plan.cached;
  let reading: LabelReading;
  try {
    reading = labelReadingSchema.parse(await analyze(image, plan.compare ? reference : undefined));
    if (!plan.compare || reading.kind !== "single") delete reading.faceComparison;
  }
  catch (error) { await ref.update({ state: "failed" }); throw error; }
  await db.runTransaction(async tx => {
    await verifyInventoryTransactionActor(db, tx, actor, "write");
    // Previous callable revisions validate the cached reading with a strict schema.
    const { expiryMark, faceComparison, ...compatibleReading } = reading;
    tx.update(ref, { state: "ready", reading: compatibleReading, ...(expiryMark && { expiryMark }), ...(faceComparison && { faceComparison }) });
  });
  return reading;
}
export async function recordRegistrationOutcome(db: Firestore, input: RegistrationOutcome, actor: InventoryActor) {
  const { requestId, ...metrics } = input;
  const ref = db.doc(company + "inventoryRegistrationMetrics/" + hash(actor.uid + ":" + requestId));
  const now = new Date();
  await db.runTransaction(async tx => {
    await verifyInventoryTransactionActor(db, tx, actor, "write");
    if (!(await tx.get(ref)).exists) tx.create(ref, { ...metrics, createdAt: now, expiresAt: expires(now, 90) });
  });
  return { recorded: true };
}
