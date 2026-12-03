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
  const photosOnly = useRef(false);
  const gallery = useRef(galleryOpen);
  useEffect(() => { gallery.current = galleryOpen; }, [galleryOpen]);
  const [attempt, setAttempt] = useState(0);
  const current = state.key === key ? state : { key, snapshot: readDeliveryPhotoSnapshot(key), loading: true, error: "" };

  useEffect(() => {
    const onlyPhotos = photosOnly.current;
    photosOnly.current = false;
    let active = true;
    let pending = false;
    const publish = (snapshot: DeliveryPhotoSnapshot | null, error = "", loading = false, denied = false) => {
      if (active) setState((previous) => ({ key, snapshot, loading, error,
        authBlocked: denied || (!snapshot && previous.key === key && Boolean(previous.authBlocked)) }));
    };
    const load = async (force = false) => {
      if (!active || pending) return;
      const cached = readDeliveryPhotoSnapshot(key);
      pending = force || !cached || Date.now() - cached.refreshedAt >= FRESH_MS;
      queueMicrotask(() => publish(cached, "", pending));
      if (!pending) return;
      const generation = beginDeliveryPhotoRead(key);
      try {
        const [route, day, today] = await Promise.all([onlyPhotos && cached ? cached.route : deliveryPhotoRepository.getRoute(), onlyPhotos && cached ? cached.day : deliveryPhotoRepository.getDay(), deliveryPhotoRepository.listToday(cached?.today ?? null)]);
        if (!active) return;
        if (day.deliveryDateKey !== today.deliveryDateKey || day.deliveryDateKey !== dateKey || dateKey !== deliveryPhotoDateKey()) throw new Error("Delivery photo date changed.");
        publish(commitDeliveryPhotoRead(key, generation, { route, day, today, refreshedAt: onlyPhotos && cached ? cached.refreshedAt : Date.now() }));
      } catch (error) {
        if (!active) return;
        const auth = deliveryPhotoErrorKind(error) === "auth";
        if (auth) clearDeliveryPhotoSnapshot(key);
        publish(auth ? null : readDeliveryPhotoSnapshot(key), auth
          ? "사용 권한을 확인하지 못했습니다. 다시 로그인해주세요."
          : "최신 정보를 불러오지 못했습니다.", false, auth);
      } finally { pending = false; }
    };
    const resume = () => {
      if (document.visibilityState !== "visible" || navigator.onLine === false) return;
      if (dateKey !== deliveryPhotoDateKey()) setAttempt((value) => value + 1);
      else if (!gallery.current) void load();
    };
    void load(attempt > 0);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    document.addEventListener("resume", resume);
    const midnight = Date.parse(`${dateKey}T00:00:00+09:00`) + 86_400_000;
    const rollover = window.setTimeout(resume, Math.max(0, midnight - Date.now()));
    return () => {
      active = false;
      window.clearTimeout(rollover);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      document.removeEventListener("resume", resume);
    };
  }, [key, dateKey, attempt]);

  const refresh = useCallback(() => { photosOnly.current = false; setAttempt(value => value + 1); }, []);
  const refreshPhotos = useCallback(() => { photosOnly.current = true; setAttempt(value => value + 1); }, []);
  const wasGallery = useRef(galleryOpen);
  useEffect(() => {
    if (wasGallery.current && !galleryOpen) refresh();
    wasGallery.current = galleryOpen;
  }, [galleryOpen, refresh]);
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
