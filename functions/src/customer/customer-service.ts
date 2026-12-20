import { createHash, randomUUID } from "node:crypto";
import { FieldPath, FieldValue, Timestamp, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";

import { getAdminFirestore } from "../shared/firebase-admin.js";
import { formatPhoneNumber } from "../shared/phone-number.js";
import { z } from "zod";
import { customerNameMatcher } from "./customer-name-search.js";
import { customerMapLocationSchema, type CustomerMapPageInput } from "./customer-map-locations.js";
import { verifyCustomerTransactionActor, type CustomerActor } from "./customer-authorization.js";
import { resolveCustomerPhotoChange } from "./customer-photo-store.js";
import { boundedScan, type ScanOptions } from "../shared/bounded-scan.js";
import { observeRead } from "../shared/read-observation.js";
import {
  CUSTOMER_COLLECTION_PATH, CUSTOMER_COMPANY_ID, customerCatalogVersionSchema, customerDraftSchema, customerSchema,
  getCustomerChoseong, normalizeCustomerName,
  type Customer, type CustomerDraft, type SaveCustomerInput,
} from "./customer-contract.js";

export class CustomerRevisionConflict extends Error {}
export class CustomerRequestCollision extends Error {}
export class CustomerNotFound extends Error {}

const customerCatalogMarkerPath = `companies/${CUSTOMER_COMPANY_ID}/metadata/customerCatalog`;
const customerMapMarkerPath = `companies/${CUSTOMER_COMPANY_ID}/metadata/customerMap`;

// Server-only metadata: preserve the strict PWA wire schema and frontend bundle.
const storedCustomerSchema = customerSchema.safeExtend({ aliases: z.array(z.string().trim().min(1).max(120)).max(50).optional() });
const customerSearchSchema = z.object({ customerId: customerSchema.shape.customerId,
  name: customerSchema.shape.name, normalizedName: customerSchema.shape.normalizedName,
  choseongName: customerSchema.shape.choseongName, status: customerSchema.shape.status,
  district: customerSchema.shape.district, administrativeDong: customerSchema.shape.administrativeDong,
  aliases: storedCustomerSchema.shape.aliases });

export function customerFromDocument(data: DocumentData): Customer {
  return storedCustomerSchema.parse({
    ...data,
    createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : null,
    updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : null,
  });
}

export function customerResponse(customer: Customer, includeOverviewPhoto = false): Customer {
  // Older installed clients validate a strict wire schema. Opt-in keeps their
  // normal list/save flows working without exposing a new unknown field.
  const { aliases: _aliases, ...withoutAliases } = customer;
  void _aliases;
  if (includeOverviewPhoto || !("overviewPhoto" in withoutAliases)) return withoutAliases;
  const { overviewPhoto: _photo, ...legacy } = withoutAliases;
  void _photo;
  return legacy;
}

function primaryContact(draft: Pick<CustomerDraft, "contacts">) {
  const contact = draft.contacts.find((item) => item.isPrimary);
  return contact ? { name: contact.name, role: contact.role, phoneNumber: contact.phoneNumber.replace(/[() .-]/g, "") } : null;
}

export function customerCoreInformationChanged(current: Customer, draft: CustomerDraft): boolean {
  return current.accessPassword !== draft.accessPassword
    || current.accessPasswordState !== draft.accessPasswordState
    || current.deliveryAddress !== draft.deliveryAddress
    || current.deliveryLocationDescription !== draft.deliveryLocationDescription
    || JSON.stringify(current.deliveryPoint) !== JSON.stringify(draft.deliveryPoint)
    || JSON.stringify(primaryContact(current)) !== JSON.stringify(primaryContact(draft));
}

export function customerChangedFields(current: Customer | null, next: Customer): string[] {
  // Audit field names only. Delivery passwords, contact details, addresses and
  // freeform notes belong in the protected customer document, never in logs.
  const changed: string[] = (Object.keys(customerDraftSchema.shape) as Array<keyof CustomerDraft>)
    .filter((field) => !current || JSON.stringify(current[field]) !== JSON.stringify(next[field]));
  if (JSON.stringify(current?.overviewPhoto ?? null) !== JSON.stringify(next.overviewPhoto ?? null)) changed.push("overviewPhoto");
  return changed;
}

export function nextCustomer(current: Customer | null, input: SaveCustomerInput, customerId: string, employeeId: string, now: string): Customer {
  const coreChanged = current !== null && customerCoreInformationChanged(current, input.draft);
  return storedCustomerSchema.parse({
    ...input.draft,
    contacts: input.draft.contacts.map((contact) => ({ ...contact, phoneNumber: formatPhoneNumber(contact.phoneNumber) })),
    ...(current?.overviewPhoto !== undefined ? { overviewPhoto: current.overviewPhoto } : {}),
    ...(current?.aliases !== undefined ? { aliases: current.aliases } : {}),
    accessPassword: input.draft.accessPasswordState === "registered" ? input.draft.accessPassword : "",
    customerId, companyId: CUSTOMER_COMPANY_ID,
    normalizedName: normalizeCustomerName(input.draft.name), choseongName: getCustomerChoseong(input.draft.name),
    noticeType: input.clearNotice ? "none" : current === null ? input.draft.noticeType : coreChanged ? "changed" : input.draft.noticeType,
    revision: (current?.revision ?? 0) + 1,
    createdAt: current?.createdAt ?? now, createdBy: current?.createdBy ?? employeeId,
    updatedAt: now, updatedBy: employeeId,
  });
}

export class CustomerService {
  constructor(private readonly db: Firestore = getAdminFirestore()) {}

  async catalogVersion(transaction?: Transaction) {
    const ref = this.db.doc(customerCatalogMarkerPath);
    const marker = await observeRead("firestore", () => transaction ? transaction.get(ref) : ref.get());
    // Existing installations need no backfill before their first catalog save.
    return marker.exists ? customerCatalogVersionSchema.parse(marker.get("version")) : "initial";
  }

  async list(afterId: string | null, includeOverviewPhoto = false, includeCatalogVersion = false) {
    let query = this.db.collection(CUSTOMER_COLLECTION_PATH).orderBy(FieldPath.documentId()).limit(251);
    if (afterId) query = query.startAfter(afterId);
    const readPage = (tx?: Transaction) => observeRead("firestore", () => tx ? tx.get(query) : query.get(), (value) => value.docs.length);
    // A page and its version must describe the same snapshot, including during a save.
    // Older clients validate a strict two-field response and do not need the marker read.
    const { snapshot, catalogVersion } = includeCatalogVersion
      ? await this.db.runTransaction(async (tx) => ({
        catalogVersion: await this.catalogVersion(tx),
        snapshot: await readPage(tx),
      }), { readOnly: true })
      : { snapshot: await readPage(), catalogVersion: undefined };
    const docs = snapshot.docs.slice(0, 250);
    return {
      customers: docs.map((document) => customerResponse(customerFromDocument(document.data()), includeOverviewPhoto)),
      nextCursor: snapshot.docs.length > 250 ? docs.at(-1)!.id : null,
      ...(catalogVersion !== undefined && { catalogVersion }),
    };
  }

  /** MCP search never downloads contacts, access passwords, addresses or photo fields. */
  async listSearch(afterId: string | null) {
    let query = this.db.collection(CUSTOMER_COLLECTION_PATH).orderBy(FieldPath.documentId()).limit(251)
      .select(...Object.keys(customerSearchSchema.shape));
    if (afterId) query = query.startAfter(afterId);
    const snapshot = await observeRead("firestore", () => query.get(), (value) => value.docs.length);
    const docs = snapshot.docs.slice(0, 250);
    return { customers: docs.map((document) => customerSearchSchema.parse(document.data())),
      nextCursor: snapshot.docs.length > 250 ? docs.at(-1)!.id : null };
  }

  async listMapLocations({ afterId, limit, includeClosed, knownVersion, expectedVersion }: CustomerMapPageInput,
    actor: CustomerActor, reserveDocuments?: () => Promise<void>) {
    // Customer fields are exempt from indexing. Advance by source document even on a closed-only page.
    let query = this.db.collection(CUSTOMER_COLLECTION_PATH).orderBy(FieldPath.documentId()).limit(limit + 1)
      .select("name", "status", "deliveryAddress", "officialAddress", "deliveryPoint");
    if (afterId) query = query.startAfter(afterId);
    return this.db.runTransaction(async (tx) => {
      await verifyCustomerTransactionActor(this.db, tx, actor);
      const marker = await observeRead("firestore", () => tx.get(this.db.doc(customerMapMarkerPath)));
      const stamp = marker.updateTime;
      // Reconcile legacy writers even if they haven't started maintaining the marker.
      const bucket = Math.floor(marker.readTime.seconds / (6 * 60 * 60));
      const version = `${includeClosed ? "all" : "active"}-${bucket}-${stamp ? stamp.seconds + "." + stamp.nanoseconds : "legacy"}`;
      if (expectedVersion && expectedVersion !== version) throw new HttpsError("failed-precondition", "Customer map changed");
      if (knownVersion === version) return { version, unchanged: true, customers: [], nextCursor: null };
      await reserveDocuments?.();
      const snapshot = await observeRead("firestore", () => tx.get(query), (result) => result.size);
      const docs = snapshot.docs.slice(0, limit);
      const customers = docs.flatMap((doc) => {
        const record = doc.data();
        if (record.status === "closed" && !includeClosed) return [];
        const delivery = customerSchema.shape.deliveryAddress.safeParse(record.deliveryAddress);
        const official = customerSchema.shape.officialAddress.safeParse(record.officialAddress);
        const point = customerSchema.shape.deliveryPoint.safeParse(record.deliveryPoint);
        return [customerMapLocationSchema.parse({
          customerId: doc.id, name: record.name, status: record.status,
          address: delivery.data || official.data || null, deliveryPoint: point.data ?? null,
        })];
      });
      return { version, unchanged: false, customers, nextCursor: snapshot.size > limit ? docs.at(-1)!.id : null };
    }, { readOnly: true });
  }

  async search(query: string, options: ScanOptions & { includeClosed?: boolean } = {}) {
    const matches = customerNameMatcher(query);
    return boundedScan(async (cursor) => {
      const page = await this.listSearch(cursor);
      return { items: page.customers, nextCursor: page.nextCursor };
    }, (customer) => customer.customerId, (customer) => (customer.status === "active" || options.includeClosed === true)
      && matches(customer), options);
  }

  async read(customerId: string, actor: CustomerActor, includeClosed = false) {
    return this.db.runTransaction(async (transaction) => {
      await verifyCustomerTransactionActor(this.db, transaction, actor);
      const snapshot = await observeRead("firestore", () => transaction.get(this.db.doc(`${CUSTOMER_COLLECTION_PATH}/${customerId}`)));
      if (!snapshot.exists) return null;
      const customer = customerFromDocument(snapshot.data()!);
      return customer.status === "active" || includeClosed ? customer : null;
    });
  }

  /** Names for an already selected, bounded set of photo records; one transaction, no catalog scan. */
  async readNames(customerIds: string[], actor: CustomerActor) {
    const ids = [...new Set(customerIds)];
    if (ids.length > 100) throw new Error("Customer name batch limit exceeded");
    return this.db.runTransaction(async (transaction) => {
      await verifyCustomerTransactionActor(this.db, transaction, actor);
      if (!ids.length) return [];
      const snapshots = await observeRead("firestore", () => transaction.getAll(...ids.map((id) => this.db.doc(`${CUSTOMER_COLLECTION_PATH}/${id}`))), (value) => value.length);
      return snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => {
        const customer = customerFromDocument(snapshot.data()!);
        return { customerId: customer.customerId, name: customer.name };
      });
    });
  }

  async save(input: SaveCustomerInput, actor: CustomerActor): Promise<Customer> {
    const { includeOverviewPhoto: _capability, ...mutation } = input;
    void _capability;
    const fingerprint = createHash("sha256").update(JSON.stringify(mutation)).digest("hex");
    const customerId = input.customerId ?? this.db.collection(CUSTOMER_COLLECTION_PATH).doc().id;
    const ref = this.db.doc(`${CUSTOMER_COLLECTION_PATH}/${customerId}`);
    const lockRef = this.db.doc(`requestLocks/customer-${input.requestId}`);
    return this.db.runTransaction(async (transaction) => {
      await verifyCustomerTransactionActor(this.db, transaction, actor);
      // Both references are known before the read. A retried creation may
      // generate a different ID, so its receipt still selects the saved row.
      const [lock, snapshot] = await transaction.getAll(lockRef, ref);
      if (!lock || !snapshot) throw new Error("Incomplete customer transaction read");
      if (lock.exists) {
        const stored = lock.data();
        if (stored?.operation !== "saveCustomer" || stored.actorUid !== actor.uid || stored.requestFingerprint !== fingerprint) throw new CustomerRequestCollision();
        const saved = stored.customerId === customerId ? snapshot
          : await transaction.get(this.db.doc(`${CUSTOMER_COLLECTION_PATH}/${stored.customerId}`));
        if (!saved.exists) throw new CustomerNotFound();
        return customerFromDocument(saved.data()!);
      }
      if (input.customerId && !snapshot.exists) throw new CustomerNotFound();
      if (!input.customerId && snapshot.exists) throw new CustomerRequestCollision();
      const current = snapshot.exists ? customerFromDocument(snapshot.data()!) : null;
      if ((current?.revision ?? null) !== input.expectedRevision) throw new CustomerRevisionConflict();
      const now = Timestamp.now();
      const photo = await resolveCustomerPhotoChange(this.db, transaction, input, current, actor, now);
      const customer = nextCustomer(current, input, customerId, actor.employeeId, now.toDate().toISOString());
      if (photo.overviewPhoto !== undefined) customer.overviewPhoto = photo.overviewPhoto;
      transaction.set(ref, { ...customer, createdAt: current ? Timestamp.fromDate(new Date(current.createdAt)) : now, updatedAt: now });
      if (!current || current.name !== customer.name || current.status !== customer.status
        || (current.deliveryAddress || current.officialAddress) !== (customer.deliveryAddress || customer.officialAddress)
        || current.deliveryPoint?.latitude !== customer.deliveryPoint?.latitude
        || current.deliveryPoint?.longitude !== customer.deliveryPoint?.longitude) {
        transaction.set(this.db.doc(customerMapMarkerPath), { updatedAt: FieldValue.serverTimestamp() });
      }
      // A replay returns above. Only an actual document write rotates the shared token.
      transaction.set(this.db.doc(customerCatalogMarkerPath), { version: randomUUID() });
      photo.commit(customerId);
      transaction.create(lockRef, {
        operation: "saveCustomer", actorUid: actor.uid, customerId,
        requestFingerprint: fingerprint, revision: customer.revision, createdAt: now,
      });
      const logId = randomUUID();
      transaction.create(this.db.doc(`auditLogs/${logId}`), {
        logId, eventType: current ? "CUSTOMER_UPDATED" : "CUSTOMER_CREATED",
        actorUid: actor.uid, actorEmployeeId: actor.employeeId,
        targetType: "customer", targetId: customerId, companyId: CUSTOMER_COMPANY_ID,
        revision: customer.revision, status: customer.status, noticeType: customer.noticeType,
        changedFields: customerChangedFields(current, customer),
        requestId: input.requestId, createdAt: now,
      });
      return customer;
    });
  }
}
