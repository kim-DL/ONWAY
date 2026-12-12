"use client";
import "client-only";
import { httpsCallable } from "firebase/functions";
import { z } from "zod";
import { customerLocationCandidateSchema, type CustomerPoint } from "@/domain/customer";
import { getFirebaseClientServices } from "@/lib/firebase/client";
import { registerPrivateClientCleanup } from "@/features/auth/private-client-cleanup-registry";
import { renderDirectionsLoading } from "./customer-directions-loading";
import { deliverCustomerRoute } from "./customer-directions-navigation";

type Selection = { customerId: string; revision: number };
export async function navigateToCustomer(customer: Selection & { name: string }, address: string, popup: Window | null, mobile: boolean, current: () => boolean,
  resolve?: (address: string, popup: Window | null) => Promise<CustomerPoint | null>) {
  if (!current()) { popup?.close(); return; }
  if (!resolve && popup && !popup.closed) renderDirectionsLoading(popup);
  const point = await (resolve ? resolve(address, popup) : resolveDirectionsPoint(address, customer));
  await deliverCustomerRoute(customer.name, point, popup, mobile, current);
}
type Lookup = { user: object; expires: number; point: Promise<CustomerPoint | null> };
const lookups = new Map<string, Lookup>();
const queued = new Map<Element, () => Promise<unknown>>();
let starts: number[] = [];
let preparing = 0;
let generation = 0;
registerPrivateClientCleanup(() => { lookups.clear(); queued.clear(); starts = []; generation++; });

// A scrolled list can contain hundreds of customers. Only prepare settled,
// visible links. Taps bypass both the queue and its speculative request limit.
function prepareVisible() {
  while (preparing < 2 && queued.size) {
    const [element, prepare] = queued.entries().next().value!;
    queued.delete(element);
    if (document.hidden || !element.isConnected || !navigator.onLine) continue;
    preparing++;
    void prepare().catch(() => undefined).finally(() => { preparing--; prepareVisible(); });
  }
}

export function watchDestination(anchor: HTMLAnchorElement, query: string, selection: Selection, onDetach: () => void) {
  const epoch = generation;
  let timer: number | undefined;
  const cancel = () => { window.clearTimeout(timer); queued.delete(anchor); };
  let disposed = false;
  const observer = new IntersectionObserver((entries) => {
    if (disposed) return;
    const entry = entries.at(-1);
    cancel();
    if (!entry || entry.intersectionRatio < .75) return;
    timer = window.setTimeout(() => {
      if (generation !== epoch) return;
      queued.set(anchor, () => resolveDirectionsPoint(query, selection, true));
      prepareVisible();
    }, 250);
  }, { threshold: .75 });
  observer.observe(anchor);
  return () => {
    disposed = true;
    cancel();
    observer.disconnect();
    // React also detaches callback refs on ordinary re-renders. Check after
    // commit so those don't dismiss a navigation still on screen.
    if (anchor.ariaBusy === "true") queueMicrotask(() => {
      if (!anchor.isConnected && anchor.ariaBusy === "true") onDetach();
    });
  };
}

export async function resolveDirectionsPoint(query: string, selection?: Selection, background = false): Promise<CustomerPoint | null> {
  const services = getFirebaseClientServices(); const user = services?.auth.currentUser;
  if (!services || !user || !navigator.onLine) throw new Error("Directions unavailable");
  const epoch = generation;
  const identity = async () => {
    const { claims } = await user.getIdTokenResult();
    if (epoch !== generation || services.auth.currentUser !== user || !navigator.onLine) throw new Error("Directions session changed");
    return JSON.stringify([user.uid, claims.employeeId, claims.sessionVersion, claims.permissionsVersion, selection?.customerId, selection?.revision, query]);
  };
  const key = await identity();
  const now = Date.now();
  for (const [id, entry] of lookups) {
    if (entry.expires <= now || entry.user !== user) lookups.delete(id);
  }
  let lookup = lookups.get(key);
  if (!lookup) {
    if (background) {
      starts = starts.filter(time => time > now - 60_000);
      if (starts.length >= 8) return null;
      starts.push(now);
    }
    // Never evict an outstanding click while preparing the next destination.
    if (lookups.size >= 24) {
      for (const [id, entry] of lookups) {
        if (entry.expires !== Infinity) { lookups.delete(id); break; }
      }
    }
    const point = httpsCallable<{ query: string; addressOnly: boolean }, unknown>(services.functions, "searchCustomerLocations", { timeout: 15_000 })({ query, addressOnly: true }).then((response) => {
      const candidates = z.array(customerLocationCandidateSchema).max(1).parse(response.data);
      return candidates[0]?.id === "address" ? candidates[0].point : null;
    });
    lookup = { user, expires: Infinity, point };
    lookups.set(key, lookup);
  }
  try {
    const point = await lookup.point;
    if (await identity() !== key || lookups.get(key) !== lookup) throw new Error("Directions session changed");
    if (!point) lookups.delete(key);
    else if (lookup.expires === Infinity) lookup.expires = Date.now() + 60_000;
    return point;
  } catch (error) {
    if (lookups.get(key) === lookup) lookups.delete(key);
    throw error;
  }
}
