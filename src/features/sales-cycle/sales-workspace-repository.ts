"use client";

import "client-only";

import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs, onSnapshot, type Query, type DocumentData,
  limit,
  orderBy,
  query,
  where,
} from "firebase/firestore";

import type { AuthenticatedSession } from "@/features/auth/auth-context";
import type { School } from "@/domain/school";
import { getFirebaseClientServices } from "@/lib/firebase/client";
import { recordFirestoreReads } from "@/lib/performance/performance-monitor";
import {
  employeeDirectoryConverter,
  publicAppSettingsConverter,
  salesAssignmentConverter,
  salesCycleConverter,
  salesZoneConverter,
  schoolConverter,
} from "@/lib/firebase/firestore-converters";
import {
  cachedSalesWorkspaceSchema,
  createSalesWorkspaceCacheKey,
  type CachedSalesWorkspace,
} from "./sales-workspace-cache";

import { keepSalesTarget, pruneSalesTargets } from "./sales-query-session";

function readSalesQuery<T, D extends DocumentData>(session: string, key: string, target: Query<T, D>) {
  keepSalesTarget(session, key, onError => onSnapshot(target, () => {}, onError));
  return getDocs(target);
}

export class SalesWorkspaceSetupRequiredError extends Error {
  constructor() {
    super("An active sales cycle has not been prepared.");
    this.name = "SalesWorkspaceSetupRequiredError";
  }
}

export function createSalesSessionNamespace(session: AuthenticatedSession) {
  return `onnuriway:${session.claims.employeeId}:sales:${session.claims.sessionVersion}:${session.claims.permissionsVersion}`;
}

export async function loadSalesWorkspaceSchools(schoolIds: readonly string[], namespace = "") {
  const services = getFirebaseClientServices();
  if (!services) throw new Error("Firebase is not configured.");
  const schools = new Map<string, School>();
  const reference = collection(services.firestore, "schools").withConverter(schoolConverter);
  const groups: string[][] = [];
  for (let offset = 0; offset < schoolIds.length; offset += 30) {
    groups.push(schoolIds.slice(offset, offset + 30));
  }
  for (let offset = 0; offset < groups.length; offset += 4) {
    await Promise.all(groups.slice(offset, offset + 4).map(async ids => {
      const result = await readSalesQuery(namespace, JSON.stringify(ids), query(reference, where(documentId(), "in", ids)));
      for (const school of result.docs) schools.set(school.id, school.data());
      recordFirestoreReads("sales", Math.max(1, result.size));
      // An offline query can omit an uncached school. Preserve the individual
      // read's distinction between a known deletion and an unavailable document.
      if (result.metadata.fromCache && result.size < ids.length) {
        await Promise.all(ids.filter(id => !schools.has(id)).map(async id => {
          const school = await getDoc(doc(reference, id));
          if (school.exists()) schools.set(school.id, school.data());
          recordFirestoreReads("sales", 1);
        }));
      }
    }));
  }
  return schoolIds.flatMap(id => {
    const school = schools.get(id);
    return school ? [school] : [];
  });
}

export async function loadSalesWorkspace(
  sessionNamespace: string,
  requestedCycleId?: string | null,
): Promise<CachedSalesWorkspace> {
  const services = getFirebaseClientServices();
  if (!services) throw new Error("Firebase is not configured.");

  const [settingsSnapshot, cyclesSnapshot, zonesSnapshot, employeesSnapshot] = await Promise.all([
    getDoc(doc(services.firestore, "appSettings", "public").withConverter(publicAppSettingsConverter)),
    getDocs(query(
      collection(services.firestore, "salesCycles").withConverter(salesCycleConverter),
      orderBy("cycleId", "desc"),
      limit(18),
    )),
    getDocs(query(
      collection(services.firestore, "zones").withConverter(salesZoneConverter),
      orderBy("displayOrder", "asc"),
    )),
    getDocs(query(
      collection(services.firestore, "employeeDirectory").withConverter(employeeDirectoryConverter),
      orderBy("displayOrder", "asc"),
    )),
  ]);
  recordFirestoreReads(
    "sales",
    1 + cyclesSnapshot.size + zonesSnapshot.size + employeesSnapshot.size,
  );
  if (!settingsSnapshot.exists()) throw new SalesWorkspaceSetupRequiredError();
  const settings = settingsSnapshot.data();
  const cycles = cyclesSnapshot.docs.map((snapshot) => snapshot.data());
  const selectedCycleId = requestedCycleId ?? settings.currentSalesCycleId;
  const cycle = cycles.find((candidate) => candidate.cycleId === selectedCycleId);
  if (!cycle) {
    if (cycles.length === 0 && requestedCycleId == null) throw new SalesWorkspaceSetupRequiredError();
    throw new Error("Selected sales cycle is unavailable.");
  }

  const assignmentsSnapshot = await readSalesQuery(sessionNamespace, "assignments/" + selectedCycleId,
    collection(services.firestore, "salesCycles", selectedCycleId, "assignments")
      .withConverter(salesAssignmentConverter),
  );
  recordFirestoreReads("sales", assignmentsSnapshot.size);
  const assignments = assignmentsSnapshot.docs.map((snapshot) => snapshot.data());
  const schoolIds = [...new Set(assignments.map((assignment) => assignment.schoolId))];
  const schools = await loadSalesWorkspaceSchools(schoolIds, sessionNamespace);
  const activeKeys = new Set(["assignments/" + selectedCycleId]);
  for (let offset = 0; offset < schoolIds.length; offset += 30) activeKeys.add(JSON.stringify(schoolIds.slice(offset, offset + 30)));
  pruneSalesTargets(sessionNamespace, activeKeys);

  return cachedSalesWorkspaceSchema.parse({
    cacheKey: createSalesWorkspaceCacheKey(sessionNamespace, selectedCycleId),
    sessionNamespace,
    currentCycleId: settings.currentSalesCycleId,
    selectedCycleId,
    cycles,
    cycle,
    assignments,
    schools,
    zones: zonesSnapshot.docs.map((snapshot) => snapshot.data()).filter((zone) => zone.active),
    employees: employeesSnapshot.docs.map((snapshot) => snapshot.data()).filter((employee) => employee.active),
    cachedAt: Date.now(),
  });
}
