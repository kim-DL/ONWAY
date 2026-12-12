"use client";

import { useEffect, useState } from "react";
import type { Customer } from "@/domain/customer";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import type { useCustomers } from "@/features/customers/use-customers";
import {
  acceptCustomerWorkspaceWrite, discardCustomerWorkspaceCatalog,
  getCustomerWorkspaceSession, isCurrentCustomerWorkspaceSession, readCustomerWorkspaceSnapshot,
} from "@/features/customers/customer-workspace-snapshot";
import { getFirebaseClientServices } from "@/lib/firebase/client";
import { deliveryPhotoErrorKind } from "./delivery-photo-repository";

type State = Omit<ReturnType<typeof useCustomers>, "accept" | "retry">;
function initial(key: string): State {
  const catalog = readCustomerWorkspaceSnapshot(key).catalog;
  return { key, customers: catalog?.customers ?? [], status: catalog ? "ready" : "loading",
    canRetainDraft: !!catalog, freshness: catalog?.freshness ?? "idle", message: "" };
}

/** Subscribe to the same scoped watcher as the directory, without loading the editor and write schemas. */
export function useDeliveryPhotoCatalog(session: AuthenticatedSession, onSensitiveStateCleared: () => void) {
  const key = `${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}`;
  const [state, setState] = useState(() => initial(key));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    const scope = getCustomerWorkspaceSession(key);
    const current = () => active && isCurrentCustomerWorkspaceSession(scope);
    const fail = (error: unknown) => {
      if (!current()) return;
      const sensitive = deliveryPhotoErrorKind(error) === "auth";
      if (sensitive) { discardCustomerWorkspaceCatalog(key); onSensitiveStateCleared(); }
      const cached = initial(key);
      setState({ ...cached, status: cached.canRetainDraft ? "ready" : "error", freshness: "stale-error",
        message: cached.canRetainDraft ? "거래처 정보 갱신이 지연되고 있어요." : "거래처 정보를 불러오지 못했습니다." });
    };
    void import("../customers/customer-catalog-watcher").then(({ subscribe }) => {
      if (!current()) return;
      if (getFirebaseClientServices()?.auth.currentUser?.uid !== session.uid) { fail({ code: "unauthenticated" }); return; }
      unsubscribe = subscribe(key, customers => {
        if (current()) setState({ key, customers, status: "ready", canRetainDraft: true, freshness: "fresh", message: "" });
      }, fail, freshness => {
        if (current()) setState(old => old.key === key ? { ...old, freshness } : old);
      }, { hasData: !!scope.snapshot.catalog, forceInitial: attempt > 0 });
    }, fail);
    return () => { active = false; unsubscribe?.(); };
  }, [session.uid, key, attempt, onSensitiveStateCleared]);
  return { ...(state.key === key ? state : initial(key)), retry: () => setAttempt(n => n + 1),
    accept: (customer: Customer) => { acceptCustomerWorkspaceWrite(key, customer); setState(initial(key)); } };
}
