import "client-only";
import { onAuthStateChanged } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { customerCatalogVersionSchema, customerListPageSchema, type Customer } from "@/domain/customer";
import { getFirebaseClientServices } from "@/lib/firebase/client";
import { REVALIDATION_TTL_MS, type RevalidationFreshness } from "@/lib/revalidation-coordinator";
import {
  beginCustomerCatalogRead, commitCustomerCatalogRead, discardCustomerWorkspaceCatalog,
  getCustomerWorkspaceSession, isCurrentCustomerWorkspaceSession, updateCustomerCatalogFreshness,
} from "./customer-workspace-snapshot";
import { customerFailure, listCustomerPages } from "./customer-list";

type CatalogObserver = {
  onData: (customers: Customer[]) => void;
  onError: (error: unknown, hadData: boolean) => void;
  onFreshness: (status: RevalidationFreshness) => void;
};

type CatalogSession = ReturnType<typeof getCustomerWorkspaceSession>;
const subscriptions = new WeakMap<CatalogSession, ReturnType<typeof watchCatalog>>();
const customerCatalogPageSchema = customerListPageSchema.extend({ catalogVersion: customerCatalogVersionSchema });

async function loadInitialCustomerCatalog(assertCurrent: () => void) {
  const changed = new Error("Customer catalog changed during pagination");
  for (let attempt = 0; attempt < 3; attempt++) {
    let version: string | undefined;
    try {
      const customers = await listCustomerPages(assertCurrent, {
        input: { includeCatalogVersion: true },
        parse(data) {
          const page = customerCatalogPageSchema.parse(data);
          version ??= page.catalogVersion;
          if (version !== page.catalogVersion) throw changed;
          return page;
        },
      });
      if (version === undefined) throw customerFailure("unavailable");
      return { customers, version };
    } catch (error) {
      // A writer changed an earlier page. Discard the entire walk before retrying.
      if (error === changed) continue;
      // An older strict handler can reject the new field on the first page.
      if (version === undefined && (error as { code?: string })?.code === "functions/invalid-argument") return null;
      throw error;
    }
  }
  throw customerFailure("unavailable");
}

function watchCatalog(session: CatalogSession, services: NonNullable<ReturnType<typeof getFirebaseClientServices>>, uid: string) {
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
      if (!cached) {
        const initial = await loadInitialCustomerCatalog(assertCurrent);
        if (initial) return { ...initial, writeGeneration };
      }
      // Warm sessions keep the inexpensive version-only check. This also
      // supports a new client reaching an older, strict listCustomers handler.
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
        const customers = await listCustomerPages(assertCurrent);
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

export function subscribe(namespace: string, onData: CatalogObserver["onData"], onError: CatalogObserver["onError"],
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
