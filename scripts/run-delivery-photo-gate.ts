import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { getApps, initializeApp } from "firebase-admin/app";
import { Timestamp, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import sharp from "sharp";

import type { CustomerActor } from "../functions/src/customer/customer-authorization.js";
import { DeliveryPhotoService } from "../functions/src/delivery-photo/delivery-photo-service.js";
import { GoogleDeliveryPhotoStorage } from "../functions/src/delivery-photo/delivery-photo-store.js";
import type { DeliveryPhotoGalleryCursor } from "../functions/src/delivery-photo/delivery-photo-contract.js";

const projectId = process.env.GCLOUD_PROJECT;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const storageHost = process.env.STORAGE_EMULATOR_HOST;
const deliveryBucket = process.env.DELIVERY_PHOTO_BUCKET;
if (projectId !== "demo-onnuriway") throw new Error("Delivery photo emulator gate requires the demo-onnuriway project.");
if (!firestoreHost || !/^(127\.0\.0\.1|localhost):\d+$/.test(firestoreHost)) throw new Error("Delivery photo gate requires a loopback Firestore Emulator.");
if (!storageHost) throw new Error("Delivery photo gate requires a Storage Emulator.");
const storageUrl = new URL(storageHost);
if (!(["127.0.0.1", "localhost"].includes(storageUrl.hostname)) || !storageUrl.port) throw new Error("Delivery photo gate requires a loopback Storage Emulator.");
if (deliveryBucket !== "demo-onnuriway-delivery-photos.appspot.com") throw new Error("Delivery photo gate requires the dedicated fake bucket.");
if (process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIREBASE_TOKEN) throw new Error("Delivery photo gate refuses production credentials.");
if (process.env.FIREBASE_CONFIG) {
  const config = JSON.parse(process.env.FIREBASE_CONFIG) as { projectId?: string; storageBucket?: string };
  if (config.projectId !== projectId || config.storageBucket !== "demo-onnuriway.appspot.com") throw new Error("Delivery photo gate refused a non-demo Firebase configuration.");
}

const app = getApps()[0] ?? initializeApp({ projectId, storageBucket: deliveryBucket });
const db = getFirestore(app);
const bucket = getStorage(app).bucket(deliveryBucket);
const actor: CustomerActor = {
  uid: "uid-delivery-photo", employeeId: "EMP-DELIVERY-PHOTO", roleScopes: ["delivery"],
  sessionVersion: 1, permissionsVersion: 1, isAdmin: false,
};
const otherActor: CustomerActor = {
  uid: "uid-delivery-photo-other", employeeId: "EMP-DELIVERY-PHOTO-OTHER", roleScopes: ["delivery"],
  sessionVersion: 1, permissionsVersion: 1, isAdmin: false,
};
const adminActor: CustomerActor = {
  uid: "uid-delivery-photo-admin", employeeId: "EMP-DELIVERY-PHOTO-ADMIN", roleScopes: ["admin"],
  sessionVersion: 1, permissionsVersion: 1, isAdmin: true,
};
const now = Timestamp.fromDate(new Date("2026-09-22T00:00:00.000Z"));

await Promise.all([
  db.recursiveDelete(db.collection("companies/onnuri/deliveryPhotoRoutes")),
  db.recursiveDelete(db.collection("companies/onnuri/deliveryPhotoDays")),
  db.recursiveDelete(db.collection("companies/onnuri/deliveryPhotos")),
  db.recursiveDelete(db.collection("deliveryPhotoUploadRates")),
]);
for (const operation of ["createDeliveryPhoto", "deleteDeliveryPhoto"]) {
  const staleLocks = await db.collection("requestLocks").where("operation", "==", operation).get();
  await Promise.all(staleLocks.docs.map((document) => document.ref.delete()));
}
const [files] = await bucket.getFiles({ prefix: "delivery-photos/" });
await Promise.all(files.map((file) => file.delete({ ignoreNotFound: true })));

for (const identity of [actor, otherActor, adminActor]) {
  await db.doc(`authz/${identity.uid}`).set({
    employeeId: identity.employeeId, active: true, sessionVersion: 1, permissionsVersion: 1, roleScopes: identity.roleScopes, updatedAt: now,
  });
  await db.doc(`employees/${identity.employeeId}`).set({
    employeeId: identity.employeeId, firebaseUid: identity.uid, displayName: identity.isAdmin ? "에뮬레이터 관리자" : "에뮬레이터 배송",
    roleScopes: identity.roleScopes, status: "active", sessionVersion: 1, updatedAt: now,
  });
}
for (const customerId of ["delivery-photo-a", "delivery-photo-b"]) {
  await db.doc(`companies/onnuri/customers/${customerId}`).set({ customerId, companyId: "onnuri", name: customerId, status: "active" });
}

const service = new DeliveryPhotoService(db, new GoogleDeliveryPhotoStorage(bucket), () => now);
const route = await service.saveRoute({ requestId: randomUUID(), expectedRevision: null, customerIds: ["delivery-photo-a", "delivery-photo-b"] }, actor, now);
if (route.revision !== 1 || route.customerIds.length !== 2) throw new Error("Route persistence failed.");
const day = await service.saveDay({ requestId: randomUUID(), expectedRevision: null, customerIds: ["delivery-photo-b"] }, actor, now);
if (!day.isOverride || day.customerIds[0] !== "delivery-photo-b") throw new Error("Day override failed.");

const inputBytes = await sharp({ create: { width: 960, height: 640, channels: 3, background: "#5b8da8" } }).jpeg().toBuffer();
const request = {
  requestId: randomUUID(), customerId: "delivery-photo-a", source: "camera" as const,
  contentType: "image/jpeg" as const, fileBase64: inputBytes.toString("base64"),
};
const photo = await service.create(request, actor, now);
const replay = await service.create(request, actor, now);
if (replay.photoId !== photo.photoId) throw new Error("Create replay was not stable.");
const today = await service.list({ scope: "today" }, actor, now);
if (today.scope !== "today" || today.photos.length !== 1 || today.customers[0]?.count !== 1) throw new Error("Today aggregation failed.");
const recent = await service.list({ scope: "customer", customerId: "delivery-photo-a", limit: 30 }, actor, now);
if (recent.scope !== "customer" || recent.photos.length !== 1) throw new Error("Recent customer list failed.");
const daily = await service.list({ scope: "customer", customerId: photo.customerId, limit: 30, deliveryDateKey: photo.deliveryDateKey }, actor, now);
if (daily.scope !== "customer" || daily.photos.length !== 1 || daily.photos[0]?.photoId !== photo.photoId) throw new Error("Seoul day query failed.");
const initialVersion = await service.list({ scope: "today", checkVersion: true }, actor, now);
assert.ok(initialVersion.scope === "today" && initialVersion.version);
const sameDay = await service.list({ scope: "today", checkVersion: true, knownVersion: initialVersion.version }, actor, now);
assert.equal(sameDay.scope, "unchanged");
const download = await service.get({ photoId: photo.photoId, variant: "evidence" }, actor, now, () => now);
if (!download.fileBase64 || download.contentType !== "image/webp") throw new Error("Private relay failed.");

await db.doc(`authz/${actor.uid}`).update({ active: false });
let revoked = false;
try { await service.list({ scope: "customer", customerId: photo.customerId, limit: 30, deliveryDateKey: photo.deliveryDateKey }, actor, now); } catch { revoked = true; }
if (!revoked) throw new Error("Revoked session was accepted.");
await db.doc(`authz/${actor.uid}`).update({ active: true });

let deniedOther = false;
try { await service.delete({ requestId: randomUUID(), photoId: photo.photoId }, otherActor, now); } catch (error) {
  deniedOther = (error as { code?: string }).code === "permission-denied";
}
if (!deniedOther) throw new Error("Another employee deleted the owner's photo.");
const nextDay = Timestamp.fromDate(new Date("2026-09-23T00:00:00.000Z"));
let deniedLateOwner = false;
try { await service.delete({ requestId: randomUUID(), photoId: photo.photoId }, actor, nextDay); } catch (error) {
  deniedLateOwner = (error as { code?: string }).code === "permission-denied";
}
if (!deniedLateOwner) throw new Error("The owner deleted a photo after its Seoul calendar day.");
const adminRequestId = randomUUID();
const adminDelete = await service.delete({ requestId: adminRequestId, photoId: photo.photoId }, adminActor, nextDay);
const changedDay = await service.list({ scope: "gallery", deliveryDateKey: photo.deliveryDateKey,
  checkVersion: true, knownVersion: initialVersion.version }, actor, nextDay);
assert.ok(changedDay.scope === "gallery" && !changedDay.photos.some(item => item.photoId === photo.photoId));

if ((await service.delete({ requestId: adminRequestId, photoId: photo.photoId }, adminActor, nextDay)).deletedAt !== adminDelete.deletedAt) {
  throw new Error("Admin delete replay was not stable.");
}
const owned = await service.create({ ...request, requestId: randomUUID() }, actor, now);
const ownerRequestId = randomUUID();
const ownerDelete = await service.delete({ requestId: ownerRequestId, photoId: owned.photoId }, actor, now);
if ((await service.delete({ requestId: ownerRequestId, photoId: owned.photoId }, actor, now)).deletedAt !== ownerDelete.deletedAt) {
  throw new Error("Owner delete replay was not stable.");
}
const hidden = await service.list({ scope: "today" }, actor, now);
if (hidden.scope !== "today" || hidden.photos.length !== 0) throw new Error("Deleted photo remained visible.");

const expiring = await service.create({ ...request, requestId: randomUUID() }, actor, now);
const cleanup = await service.expire(Timestamp.fromMillis(now.toMillis() + 169 * 60 * 60 * 1000));
if (cleanup.removed < 2 || cleanup.failures !== 0) throw new Error(`Cleanup failed: ${JSON.stringify(cleanup)}`);
if ((await db.doc(`companies/onnuri/deliveryPhotos/${expiring.photoId}`).get()).exists) throw new Error("Expired metadata remained.");

// Identical Firestore timestamps and a completely filtered first page exercise the raw cursor.
const galleryDate = "2026-09-21";
const createdAt = Timestamp.fromDate(new Date(`${galleryDate}T23:59:59.999+09:00`));
const pastService = new DeliveryPhotoService(db, new GoogleDeliveryPhotoStorage(bucket), () => createdAt);
const fixturePhoto = await pastService.create({ ...request, requestId: randomUUID() }, otherActor, createdAt);
const galleryCollection = db.collection("companies/onnuri/deliveryPhotos");
const original = (await galleryCollection.doc(fixturePhoto.photoId).get()).data()!;
const expected = [fixturePhoto.photoId];
for (let start = 0; start < 505; start += 200) {
  const batch = db.batch();
  for (let i = start; i < Math.min(start + 200, 505); i++) {
    const photoId = `ffffffff-ffff-4fff-8fff-${String(i).padStart(12, "0")}`;
    const path = `delivery-photos/${galleryDate}/${photoId}/attempts/${original.evidence.uploadAttemptToken}/`;
    batch.set(galleryCollection.doc(photoId), { ...original, photoId, customerId: i === 0 ? "another-company" : fixturePhoto.customerId,
      createdAt, expiresAt: i >= 405 ? now : original.expiresAt, evidence: { ...original.evidence, objectPath: path + "evidence.webp" },
      thumbnail: { ...original.thumbnail, objectPath: path + "thumbnail.webp" } });
    if (i < 405) expected.push(photoId);
  }
  await batch.commit();
}
for (const customerId of [undefined, fixturePhoto.customerId]) {
  let cursor: DeliveryPhotoGalleryCursor | null = null;
  const seen: string[] = [];
  let pages = 0;
  do {
    const page = await service.list({ scope: "gallery", customerId, deliveryDateKey: galleryDate, ...(cursor && { cursor }) }, actor, now);
    assert.equal(page.scope, "gallery");
    if (pages++ === 0) assert.equal(page.photos.length, 0);
    seen.push(...page.photos.map((item) => item.photoId));
    cursor = page.nextCursor;
  } while (cursor && pages < 10);
  assert.equal(cursor, null);
  assert.deepEqual(seen, expected.filter((id) => !customerId || !id.endsWith("-000000000000")).sort().reverse());
}
await assert.rejects(service.list({ scope: "gallery", deliveryDateKey: "2026-09-20" }, actor, now), { code: "out-of-range" });
await db.doc(`authz/${actor.uid}`).update({ active: false });
await assert.rejects(service.list({ scope: "gallery", deliveryDateKey: galleryDate }, actor, now), { code: "permission-denied" });
console.log("Two-day gallery emulator checks passed: both indexes, equal timestamps, expiry, empty raw page, date range and authorization.");

console.log("Delivery photo emulator gate passed: route/day, create replay, list/get, revocation, owner/other/admin delete authorization, delete replay and expiry cleanup.");
