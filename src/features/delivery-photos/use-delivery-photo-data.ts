"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { AuthenticatedSession } from "@/features/auth/auth-context";

import {
  acceptDeliveryPhotoWrite, beginDeliveryPhotoRead, clearDeliveryPhotoSnapshot,
  commitDeliveryPhotoRead, deliveryPhotoDateKey, readDeliveryPhotoSnapshot,
  type DeliveryPhotoSnapshot,
} from "./delivery-photo-memory";
import { deliveryPhotoErrorKind, deliveryPhotoRepository } from "./delivery-photo-repository";

const FRESH_MS = 60_000;

export function useDeliveryPhotoData(session: AuthenticatedSession, galleryOpen = false) {
  const dateKey = deliveryPhotoDateKey();
  const key = `${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}:${dateKey}`;
  const [state, setState] = useState<{ key: string; snapshot: DeliveryPhotoSnapshot | null; loading: boolean; error: string; authBlocked?: boolean }>(() => ({
    key, snapshot: readDeliveryPhotoSnapshot(key), loading: true, error: "",
  }));
  const gallery = useRef(galleryOpen);
  const [request, setRequest] = useState<{ photos?: boolean } | null>(null);
  const refresh = useCallback(() => setRequest({}), []);
  const refreshPhotos = useCallback(() => setRequest({ photos: true }), []);
  useEffect(() => {
    if (gallery.current && !galleryOpen) refreshPhotos();
    gallery.current = galleryOpen;
  }, [galleryOpen, refreshPhotos]);
  const current = state.key === key ? state : { key, snapshot: readDeliveryPhotoSnapshot(key), loading: true, error: "" };

  useEffect(() => {
    let active = true;
    let pending = false;
    const publish = (snapshot: DeliveryPhotoSnapshot | null, error = "", loading = false, denied = false) => {
      if (active) setState((previous) => ({ key, snapshot, loading, error,
        authBlocked: denied || (!snapshot && previous.key === key && Boolean(previous.authBlocked)) }));
    };
    const load = async (next: typeof request) => {
      if (!active || pending) return;
      const cached = readDeliveryPhotoSnapshot(key);
      const fresh = cached && Date.now() - cached.refreshedAt < FRESH_MS;
      pending = !!next || !fresh;
      queueMicrotask(() => { if (active) publish(readDeliveryPhotoSnapshot(key), "", pending); });
      if (!pending) return;
      const generation = beginDeliveryPhotoRead(key);
      try {
        // Always revalidate other employees' photos on return. Only reuse the driver's
        // plan during gallery polling or within the ordinary one-minute freshness window.
        const plan = next?.photos && (gallery.current || fresh) && cached;
        const [route, day, today] = await Promise.all([plan ? plan.route : deliveryPhotoRepository.getRoute(), plan ? plan.day : deliveryPhotoRepository.getDay(), deliveryPhotoRepository.listToday(cached?.today ?? null)]);
        if (!active) return;
        if (day.deliveryDateKey !== today.deliveryDateKey || day.deliveryDateKey !== dateKey || dateKey !== deliveryPhotoDateKey()) throw new Error("Delivery photo date changed.");
        publish(commitDeliveryPhotoRead(key, generation, { route, day, today, refreshedAt: plan ? plan.refreshedAt : Date.now() }));
      } catch (error) {
        if (!active) return;
        const auth = deliveryPhotoErrorKind(error) === "auth";
        if (auth) clearDeliveryPhotoSnapshot(key);
        publish(auth ? null : readDeliveryPhotoSnapshot(key), auth
          ? "사용 권한을 확인하지 못했습니다. 다시 로그인해주세요."
          : "최신 정보를 불러오지 못했습니다.", false, auth);
      } finally { pending = false; }
    };
    // Foreground events can arrive together. Only a real offline interval
    // forces revalidation of a fresh snapshot, even if it ended while hidden.
    let offline = navigator.onLine === false;
    const resume = () => {
      if (navigator.onLine === false) { offline = true; return; }
      if (document.visibilityState !== "visible") return;
      if (dateKey !== deliveryPhotoDateKey()) refresh();
      else if (!gallery.current) void load(offline ? { photos: true } : null);
      offline = false;
    };
    void load(request);
    const events = ["focus", "online", "offline"];
    for (const event of events) window.addEventListener(event, resume);
    document.addEventListener("visibilitychange", resume);
    document.addEventListener("resume", resume);
    const midnight = Date.parse(`${dateKey}T00:00:00+09:00`) + 86_400_000;
    const rollover = window.setTimeout(resume, Math.max(0, midnight - Date.now()));
    return () => {
      active = false;
      window.clearTimeout(rollover);
      for (const event of events) window.removeEventListener(event, resume);
      document.removeEventListener("visibilitychange", resume);
      document.removeEventListener("resume", resume);
    };
  }, [key, dateKey, request, refresh]);
  const accept = useCallback((update: (current: DeliveryPhotoSnapshot) => DeliveryPhotoSnapshot) => {
    const snapshot = acceptDeliveryPhotoWrite(key, update);
    if (snapshot) setState({ key, snapshot, loading: false, error: "" });
  }, [key]);
  const clear = useCallback(() => {
    clearDeliveryPhotoSnapshot(key);
    setState({ key, snapshot: null, loading: false, error: "", authBlocked: true });
  }, [key]);
  return { ...current, refresh, refreshPhotos, accept, clear };
}
