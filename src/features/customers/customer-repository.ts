"use client";

import "client-only";

import { httpsCallable } from "firebase/functions";
import { z } from "zod";

import {
  customerLocationCandidateSchema, customerRegionSchema,
  customerSchema, saveCustomerInputSchema,
  type Customer, type CustomerPoint, type CustomerRegion, type LocationCandidate, type SaveCustomerInput,
} from "@/domain/customer";
import { customerFailure, listCustomerPages, servicesForCustomer } from "./customer-list";
import { getFirebaseClientServices } from "@/lib/firebase/client";

import {
  discardCustomerWorkspaceCatalog, getCustomerWorkspaceSession, isCurrentCustomerWorkspaceSession,
} from "./customer-workspace-snapshot";

export function customerErrorMessage(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code.endsWith("aborted")) return "다른 직원이 먼저 수정했어요. 목록을 새로 확인한 뒤 다시 수정해주세요.";
  if (code.endsWith("permission-denied") || code.endsWith("unauthenticated") || code.endsWith("failed-precondition")) {
    return "사용 권한을 확인하지 못했어요. 다시 로그인하거나 관리자에게 확인해주세요.";
  }
  if (code.endsWith("invalid-argument")) return "입력한 거래처 정보를 다시 확인해주세요.";
  if (code.endsWith("not-found")) return "거래처 정보가 변경되었어요. 목록을 다시 불러와주세요.";
  if (code.endsWith("resource-exhausted")) return "요청이 많아 잠시 쉬고 있어요. 잠시 후 다시 시도해주세요.";
  if (typeof navigator !== "undefined" && !navigator.onLine) return "인터넷 연결 후 다시 시도해주세요. 입력한 내용은 유지됩니다.";
  return "거래처 정보를 불러오거나 저장하지 못했어요. 잠시 후 다시 시도해주세요.";
}

type Subscribe = typeof import("./customer-catalog-watcher").subscribe;
let loadedSubscribe: Subscribe | undefined;

// Editors and import tools also use this repository. Start the shared watcher
// only when a screen first subscribes, preserving the caller's session while it loads.
const subscribe: Subscribe = (...args) => {
  if (loadedSubscribe) return loadedSubscribe(...args);
  const [namespace, , onError] = args;
  const session = getCustomerWorkspaceSession(namespace);
  const uid = getFirebaseClientServices()?.auth.currentUser?.uid;
  let active = true;
  let stop: (() => void) | undefined;
  const current = () => {
    if (!active || !isCurrentCustomerWorkspaceSession(session)) return false;
    if (uid && getFirebaseClientServices()?.auth.currentUser?.uid === uid) return true;
    discardCustomerWorkspaceCatalog(namespace);
    onError(customerFailure("unauthenticated"), false);
    return false;
  };
  void import("./customer-catalog-watcher").then(module => {
    loadedSubscribe = module.subscribe;
    if (current()) stop = module.subscribe(...args);
  }, error => {
    if (current()) onError(error, Boolean(session.snapshot.catalog));
  });
  return () => { active = false; stop?.(); };
};

async function save(input: SaveCustomerInput): Promise<Customer> {
  const services = servicesForCustomer();
  const uid = services.auth.currentUser!.uid;
  const response = await httpsCallable<SaveCustomerInput, unknown>(services.functions, "saveCustomer")(saveCustomerInputSchema.parse({ ...input, includeOverviewPhoto: true }));
  if (services.auth.currentUser?.uid !== uid) throw customerFailure("unauthenticated");
  return customerSchema.parse(response.data);
}

async function searchLocations(query: string): Promise<LocationCandidate[]> {
  const services = servicesForCustomer();
  const response = await httpsCallable<{ query: string }, unknown>(services.functions, "searchCustomerLocations")({ query });
  return z.array(customerLocationCandidateSchema).max(16).parse(response.data);
}

async function reverseLocation(point: CustomerPoint): Promise<CustomerRegion> {
  const services = servicesForCustomer();
  const response = await httpsCallable<CustomerPoint, unknown>(services.functions, "reverseCustomerLocation")(point);
  return customerRegionSchema.parse(response.data);
}

export const customerRepository = { list: listCustomerPages, subscribe, save, searchLocations, reverseLocation };
