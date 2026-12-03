"use client";

import "client-only";

import { onAuthStateChanged } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { z } from "zod";

import {
  customerCatalogVersionSchema, customerListPageSchema, customerLocationCandidateSchema, customerRegionSchema,
  customerSchema, saveCustomerInputSchema,
  type Customer, type CustomerPoint, type CustomerRegion, type LocationCandidate, type SaveCustomerInput,
} from "@/domain/customer";
import { getFirebaseClientServices } from "@/lib/firebase/client";
import { REVALIDATION_TTL_MS, type RevalidationFreshness } from "@/lib/revalidation-coordinator";

import {
  beginCustomerCatalogRead, commitCustomerCatalogRead, discardCustomerWorkspaceCatalog,
  getCustomerWorkspaceSession, isCurrentCustomerWorkspaceSession, updateCustomerCatalogFreshness,
} from "./customer-workspace-snapshot";

function customerFailure(code: "unauthenticated" | "unavailable" | "resource-exhausted") {
  return Object.assign(new Error(code), { code });
}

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

function servicesForCustomer() {
  const services = getFirebaseClientServices();
  if (!services?.auth.currentUser) throw customerFailure("unauthenticated");
  if (navigator.onLine === false) throw customerFailure("unavailable");
  return services;
}

async function list(assertCurrent?: () => void): Promise<Customer[]> {
  const services = servicesForCustomer();
  const uid = services.auth.currentUser!.uid;
  const callable = httpsCallable<{ afterId: string | null; includeOverviewPhoto: boolean }, unknown>(services.functions, "listCustomers");
  const customers: Customer[] = [];
  let afterId: string | null = null;
  const seen = new Set<string>();
  do {
    assertCurrent?.();
    const result = customerListPageSchema.parse((await callable({ afterId, includeOverviewPhoto: true })).data);
    if (services.auth.currentUser?.uid !== uid) throw customerFailure("unauthenticated");
    assertCurrent?.();
    for (const customer of result.customers) {
      if (!seen.has(customer.customerId)) {
        customers.push(customer);
        seen.add(customer.customerId);
      }
    }
    if (result.nextCursor === afterId && afterId !== null) throw new Error("Invalid cursor");
    afterId = result.nextCursor;
    // Internal company scale is hundreds. Reject rather than silently truncate
    // an unexpectedly unbounded response or retain megabytes of sensitive data.
    if (afterId && customers.length >= 5_000) throw customerFailure("resource-exhausted");
  } while (afterId);
  return customers;
}

type CatalogObserver = {
  onData: (customers: Customer[]) => void;
  onError: (error: unknown, hadData: boolean) => void;
  onFreshness: (status: RevalidationFreshness) => void;
};

type CatalogSession = ReturnType<typeof getCustomerWorkspaceSession>;
const subscriptions = new WeakMap<CatalogSession, ReturnType<typeof watchCatalog>>();

function watchCatalog(session: CatalogSession, services: ReturnType<typeof servicesForCustomer>, uid: string) {
  const { namespace, coordinator } = session;
  const observers = new Set<CatalogObserver>();
  const onData = (customers: Customer[]) => observers.forEach((observer) => observer.onData(customers));
  const onError = (error: unknown, hadData: boolean) => observers.forEach((observer) => observer.onError(error, hadData));
  const onFreshness = (status: RevalidationFreshness) => observers.forEach((observer) => observer.onFreshness(status));
  let closed = false;
  let terminalError: unknown;
  let pending = false;
  let loaded = session.snapshot.catalog !== null;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    generation += 1;
    loaded = false;
    discardCustomerWorkspaceCatalog(namespace);
    if (!closed) { onData([]); onFreshness("idle"); }
    clearTimeout(timer);
  };
  const schedule = () => {
    clearTimeout(timer);
    const remaining = coordinator.remainingTtl(loaded);
    timer = setTimeout(() => void refresh(), remaining > 0 ? remaining : REVALIDATION_TTL_MS);
  };
  const refresh = async (force = false) => {
    if (closed || terminalError || pending || !isCurrentCustomerWorkspaceSession(session) || document.visibilityState === "hidden" || !navigator.onLine) return;
    const isCurrent = coordinator.guardCurrentGeneration();
    const assertCurrent = () => {
      if (!isCurrent() || services.auth.currentUser?.uid !== uid) throw customerFailure("unavailable");
    };
    const run = coordinator.run(async () => {
      const writeGeneration = beginCustomerCatalogRead(namespace);
      const cached = session.snapshot.catalog;
      const check = httpsCallable<Record<string, never>, unknown>(services.functions, "getCustomerCatalogVersion");
      const version = async () => {
        assertCurrent();
        const response = await check({});
        assertCurrent();
        return customerCatalogVersionSchema.parse(response.data);
      };
      let before = await version();
      if (cached?.version === before) return { customers: cached.customers, version: before, writeGeneration };
      // Fence the entire page walk. Retry from page one if any write committed
      // between the two checks. Under sustained writes retain the last good list.
      for (let attempt = 0; attempt < 3; attempt++) {
        const customers = await list(assertCurrent);
        const after = await version();
        if (before === after) return { customers, version: after, writeGeneration };
        before = after;
      }
      throw customerFailure("unavailable");
    }, { force, hasData: loaded });
    if (run.kind === "skipped") { schedule(); return; }
    pending = true;
    const requestGeneration = generation;
    clearTimeout(timer);
    if (loaded && run.kind === "started") {
      updateCustomerCatalogFreshness(namespace, "refreshing");
      onFreshness("refreshing");
    }
    try {
      const result = await run.promise;
      if (generation === requestGeneration && isCurrent() && services.auth.currentUser?.uid === uid) {
        const customers = commitCustomerCatalogRead(namespace, result.customers, result.writeGeneration, result.version);
        loaded = customers !== null;
        // A local save can supersede the first read before any snapshot exists.
        if (!loaded) generation += 1;
        if (!closed && customers) {
          onData(customers);
          onFreshness("fresh");
        }
      }
    } catch (error) {
      if ((!closed || !subscriptions.has(session)) && isCurrent() && generation === requestGeneration) {
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        const invalidSession = ["permission-denied", "unauthenticated", "failed-precondition"].some((reason) => code.endsWith(reason));
        if (invalidSession) { terminalError = error; clear(); }
        else {
          updateCustomerCatalogFreshness(namespace, loaded ? "stale-error" : "idle");
          onFreshness(loaded ? "stale-error" : "idle");
        }
        onError(error, loaded && !invalidSession);
      }
    } finally {
      pending = false;
      if (!closed && requestGeneration !== generation && services.auth.currentUser?.uid === uid
        && navigator.onLine && document.visibilityState === "visible") {
        // A reconnect can occur while the previous request is still settling.
        // Revalidate immediately instead of leaving an empty view for a minute.
        void refresh();
      } else if (!closed && !terminalError) schedule();
    }
  };
  const onVisibility = () => { if (document.visibilityState === "visible") void refresh(); };
  const onOffline = () => {
    // Suspension and mobile network handoffs are not authorization changes.
    // Keep only this authenticated session's memory; discard in-flight results
    // and force a fresh read on reconnect without blanking the current screen.
    if (terminalError || !isCurrentCustomerWorkspaceSession(session)) return;
    generation += 1;
    coordinator.invalidate();
    clearTimeout(timer);
    if (!loaded) onData([]);
    const status = loaded ? "stale-error" : "idle";
    updateCustomerCatalogFreshness(namespace, status);
    onFreshness(status);
    onError(customerFailure("unavailable"), loaded);
  };
  const onOnline = () => void refresh();
  const stopAuth = onAuthStateChanged(services.auth, (user) => {
    if (user?.uid !== uid && isCurrentCustomerWorkspaceSession(session)) { terminalError = customerFailure("unauthenticated"); clear(); }
  });
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onOnline);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  return {
    add(observer: CatalogObserver, hasData: boolean, force: boolean) {
      observers.add(observer);
      if (terminalError) { observer.onError(terminalError, false); return; }
      const cached = session.snapshot.catalog;
      if (!hasData && cached) observer.onData(cached.customers);
      if (navigator.onLine) void refresh(force);
      else queueMicrotask(() => { if (observers.has(observer)) onOffline(); });
    },
    remove(observer: CatalogObserver) {
      if (!observers.delete(observer) || observers.size) return;
      closed = true;
      clearTimeout(timer);
      stopAuth();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onOnline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      subscriptions.delete(session);
    },
  };
}

function subscribe(namespace: string, onData: CatalogObserver["onData"], onError: CatalogObserver["onError"],
  onFreshness: CatalogObserver["onFreshness"] = () => undefined,
  options: { hasData?: boolean; forceInitial?: boolean } = {}): () => void {
  const services = getFirebaseClientServices();
  if (!services?.auth.currentUser) {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) onError(customerFailure("unauthenticated"), false); });
    return () => { cancelled = true; };
  }
  const session = getCustomerWorkspaceSession(namespace);
  const subscription = subscriptions.get(session) ?? watchCatalog(session, services, services.auth.currentUser.uid);
  subscriptions.set(session, subscription);
  const observer = { onData, onError, onFreshness };
  subscription.add(observer, options.hasData === true, options.forceInitial === true);
  return () => subscription.remove(observer);
}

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

export const customerRepository = { list, subscribe, save, searchLocations, reverseLocation };
