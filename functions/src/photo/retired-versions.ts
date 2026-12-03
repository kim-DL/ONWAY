import { FieldPath, Timestamp, type Firestore } from "firebase-admin/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { getAdminFirestore, getAdminPhotoBucket } from "../shared/firebase-admin.js";

const retentionMs = 90 * 86_400_000;
const versionPattern = /^v-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// A finalized upload and its slot pointer are committed together. Walk that
// immutable history up to the retention horizon; seeing a successor proves
// that the previous version has already spent 90 days out of use.
export async function expireRetiredVersions(db: Firestore, bucket: ReturnType<typeof getAdminPhotoBucket>, now: number) {
  const checkpoint = db.doc("maintenance/schoolPhotoRetention");
  const cursor = await checkpoint.get();
  let query = db.collection("photoUploadSessions")
    .where("finalizedAt", ">", Timestamp.fromMillis(0))
    .where("finalizedAt", "<=", Timestamp.fromMillis(now - retentionMs))
    .orderBy("finalizedAt").orderBy(FieldPath.documentId());
  if (cursor.exists) query = query.startAfter(cursor.get("time"), cursor.get("id"));
  const page = await query.limit(100).get();
  let precondition = cursor.updateTime;
  for (const item of page.docs) {
    const { schoolId, slotId, versionId, result, status, finalizedAt } = item.data();
    const batch = db.batch();
    if (status === "finalized" && typeof schoolId === "string" && /^[^/]+$/.test(schoolId)
      && ["01", "02", "03"].includes(slotId) && versionPattern.test(versionId)
      && result?.schoolId === schoolId && result?.slotId === slotId && result?.versionId === versionId
      && Number.isSafeInteger(result.revision) && result.revision > 0) {
      const slot = db.doc(`schools/${schoolId}/photos/${slotId}`);
      const history = checkpoint.collection("schools").doc(schoolId).collection("slots").doc(slotId);
      const [current, previous] = await db.getAll(slot, history);
      const newer = result.revision > (previous?.get("revision") ?? 0);
      const retired = newer ? previous?.get("versionId") : versionId;
      if (retired && versionPattern.test(retired) && current?.exists && versionPattern.test(current.get("currentVersionId"))
        && current.get("photoRevision") >= result.revision && current.get("currentVersionId") !== retired
        && (newer || previous?.get("revision") > result.revision)) {
        for (const variant of ["thumbnail", "preview", "original"]) {
          await bucket.file(`${slot.path}/${retired}/${variant}.webp`).delete({ ignoreNotFound: true });
        }
      }
      if (newer) batch.set(history, { versionId, revision: result.revision });
    }
    const next = { time: finalizedAt, id: item.id };
    if (precondition) batch.update(checkpoint, next, { lastUpdateTime: precondition });
    else batch.create(checkpoint, next);
    const writes = await batch.commit();
    precondition = writes.at(-1)!.writeTime;
  }
  return page.size;
}

export const expireSchoolPhotoVersions = onSchedule({
  schedule: "every 60 minutes", timeZone: "Asia/Seoul", region: "asia-northeast3",
  timeoutSeconds: 300, maxInstances: 1, concurrency: 1,
}, async () => { await expireRetiredVersions(getAdminFirestore(), getAdminPhotoBucket(), Date.now()); });
