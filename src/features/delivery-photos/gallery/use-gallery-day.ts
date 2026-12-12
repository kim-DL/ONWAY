"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DeliveryPhotoGalleryCursor, DeliveryPhotoMetadata } from "@/domain/delivery-photo";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { deliveryPhotoHistoryErrorMessage } from "../delivery-photo-history-repository";
import { deliveryPhotoDateKey } from "../delivery-photo-memory";
import { deliveryPhotoErrorKind } from "../delivery-photo-repository";
import { readGalleryPage } from "./gallery-repository";

export type GalleryDay = { photos: readonly DeliveryPhotoMetadata[]; loading: boolean; error: string; partial?: boolean };
const emptyDay: GalleryDay = { photos: [], loading: true, error: "", partial: true };

// The caller keys the gallery by the authenticated session and the Seoul date.
export function useGalleryDay(session: AuthenticatedSession, today: string, date: string, enabled: boolean,
  revision: number, onDenied: () => void, customerId?: string) {
  const [day, setDay] = useState<GalleryDay>(emptyDay);
  const complete = useRef<{ key: string; version: string; validUntil: number } | null>(null);
  const key = JSON.stringify([session.uid, session.claims.sessionVersion, session.claims.permissionsVersion, date, customerId]);
  useEffect(() => {
    if (!enabled) {
      // A later fallback must not show a customer result older than the live day.
      if (customerId) { complete.current = null; setDay(emptyDay); }
      return;
    }
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && deliveryPhotoDateKey() === today;
    const load = async () => {
      const found = new Map<string, DeliveryPhotoMetadata>();
      let cursor: DeliveryPhotoGalleryCursor | null = null;
      if (current()) setDay((previous) => ({ ...previous, loading: true, error: "" }));
      let version: string | undefined;
      try {
        do {
          const result = await readGalleryPage(session, date, customerId, cursor, controller.signal,
            !cursor && complete.current?.key === key && Date.now() < complete.current.validUntil ? complete.current.version : undefined);
          if (!current()) return;
          if (result.scope === "unchanged") {
            setDay(previous => ({ ...previous, loading: false, error: "" }));
            return;
          }
          if (!cursor) { complete.current = null; version = result.version; }
          for (const photo of result.photos) found.set(photo.photoId, photo);
          const next = result.nextCursor;
          if (cursor && next && cursor.photoId === next.photoId) throw new Error("Gallery cursor did not advance");
          cursor = next;
          const photos = [...found.values()];
          // Keep later pages and their selected card visible until a refresh finishes.
          const ids = next ? new Set(found.keys()) : null;
          setDay((previous) => ({ photos: ids ? [...photos, ...previous.photos.filter((photo) => !ids.has(photo.photoId))] : photos,
            loading: Boolean(next), partial: Boolean(next), error: "" }));
        } while (cursor && current());
        if (current() && version) complete.current = { key, version,
          validUntil: Array.from(found.values()).reduce((first, photo) => Math.min(first, Date.parse(photo.expiresAt)), Infinity) };
      } catch (error) {
        if (!current()) return;
        if (deliveryPhotoErrorKind(error) === "auth") { onDenied(); return; }
        setDay((previous) => ({ ...previous, loading: false, error: deliveryPhotoHistoryErrorMessage(error) }));
      }
    };
    void load();
    return () => controller.abort();
  }, [key, customerId, date, enabled, onDenied, revision, session, today]);
  return day;
}

// A live, complete day already includes every customer. Keep the scoped query for
// an incomplete/failed day so one slow page never blocks opening the comparison.
export function useGalleryCustomerDay(session: AuthenticatedSession, today: string, date: string, all: GalleryDay,
  revision: number, onDenied: () => void, customerId: string) {
  const fallback = Boolean(all.partial || all.error);
  const scoped = useGalleryDay(session, today, date, fallback, revision, onDenied, customerId);
  const photos = useMemo(() => all.photos.filter(photo => photo.customerId === customerId), [all.photos, customerId]);
  if (fallback && (!scoped.loading || scoped.photos.length)) return scoped;
  return { ...(fallback ? scoped : all), photos };
}
