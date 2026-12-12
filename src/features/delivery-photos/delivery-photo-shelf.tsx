"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Icon } from "@/components/ui/icon";
import type { Customer } from "@/domain/customer";
import type { DeliveryPhotoMetadata } from "@/domain/delivery-photo";
import type { AuthenticatedSession } from "@/features/auth/auth-context";

import { DeliveryPhotoHistoryLoader } from "./delivery-photo-history-loader";
import { newestDeliveryPhotos } from "./delivery-photo-history-model";
import { deliveryPhotoDateKey, type DeliveryPhotoSnapshot } from "./delivery-photo-memory";
import { GalleryThumbnails } from "./gallery/gallery-thumbnails";
import styles from "./delivery-photo-shelf.module.css";

type ShelfProps = {
  session: AuthenticatedSession;
  snapshot: DeliveryPhotoSnapshot | null;
  names: ReadonlyMap<string, Pick<Customer, "name">>;
  compact: boolean;
  onOpenGallery: () => void;
  onDenied: () => void;
};

const clock = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function Thumbnail({ photo, name, pool, index, onOpen }: {
  photo: DeliveryPhotoMetadata; name: string; pool: GalleryThumbnails; index: number;
  onOpen: (origin: HTMLElement) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<{ url: string } | { error: string } | null>(null);
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver === "undefined") return;
    let active = true;
    let visible = false;
    let stop: (() => void) | undefined;
    const update = () => {
      if (visible && document.visibilityState === "visible") {
        stop ??= pool.watch(photo.photoId, index, setPreview);
      } else if (stop) {
        stop();
        stop = undefined;
        setPreview(null);
      }
    };
    const observer = new IntersectionObserver(entries => {
      if (!active) return;
      const entry = entries.at(-1);
      visible = !!entry?.isIntersecting && entry.intersectionRatio > 0;
      update();
    }, { threshold: 0.01 });
    observer.observe(button.current);
    document.addEventListener("visibilitychange", update);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", update);
      observer.disconnect();
      stop?.();
    };
  }, [index, photo.photoId, pool]);

  const time = clock.format(new Date(photo.createdAt));
  return <button ref={button} type="button" className={styles.thumbnail} aria-label={`${name} ${time} ${photo.createdByName} 사진 크게 보기`}
    onClick={event => onOpen(event.currentTarget)}>
    {preview && "url" in preview ?
      // eslint-disable-next-line @next/next/no-img-element -- Only private, revocable thumbnail blobs are displayed.
      <img src={preview.url} alt="" decoding="async" draggable={false} onError={() => setPreview({ error: "미리보기 불가" })} />
      : <Icon name="images" size={22} />}
    <time dateTime={photo.createdAt}>{time}</time>
  </button>;
}

function Strip({ session, today, names, compact, onDenied }: Omit<ShelfProps, "snapshot" | "onOpenGallery"> & {
  today: DeliveryPhotoSnapshot["today"];
}) {
  const [viewer, setViewer] = useState<{ photo: DeliveryPhotoMetadata; origin: HTMLElement } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const pool = useMemo(() => new GalleryThumbnails(session, today.deliveryDateKey, onDenied), [session, today.deliveryDateKey, onDenied]);
  useLayoutEffect(() => () => pool.clear(), [pool]);
  const photos = useMemo(() => newestDeliveryPhotos(today.photos).slice(0, 12), [today.photos]);
  const first = photos[0]?.photoId;
  useLayoutEffect(() => { if (strip.current) strip.current.scrollLeft = 0; }, [first]);
  const name = (photo: DeliveryPhotoMetadata) => names.get(photo.customerId)?.name ?? "거래처명 확인 불가";
  return <>
    {!compact && <div ref={strip} className={styles.strip}>
      {photos.map((photo, index) => <Thumbnail key={photo.photoId} photo={photo} name={name(photo)} pool={pool}
        index={index} onOpen={origin => setViewer({ photo, origin })} />)}
    </div>}
    {viewer && today.photos.some(photo => photo.photoId === viewer.photo.photoId) &&
      <DeliveryPhotoHistoryLoader key={viewer.photo.photoId} inspection={viewer} session={session}
        customer={{ customerId: viewer.photo.customerId, name: name(viewer.photo) }} onClose={() => setViewer(null)} />}
  </>;
}

export default function DeliveryPhotoShelf({ session, snapshot, names, compact, onOpenGallery, onDenied }: ShelfProps) {
  const today = snapshot?.today.deliveryDateKey === deliveryPhotoDateKey() ? snapshot.today : null;
  const start = useRef<{ x: number; y: number } | null>(null);
  return <section className={styles.shelf} aria-label="오늘 갤러리" data-compact={compact || !today?.photos.length || undefined}
    onTouchStart={event => {
      const point = event.touches[0];
      start.current = point && event.touches.length === 1 && event.currentTarget.contains(event.target as Node)
        ? { x: point.clientX, y: point.clientY } : null;
    }}
    onTouchCancel={() => { start.current = null; }}
    onTouchEnd={event => {
      const from = start.current;
      const to = event.changedTouches[0];
      start.current = null;
      if (from && to && from.y - to.clientY > Math.max(54, Math.abs(from.x - to.clientX))) onOpenGallery();
    }}>
    <button type="button" className={styles.heading} onClick={onOpenGallery} aria-label="갤러리" data-photo-gallery-trigger>
      <strong>갤러리</strong>
      {today && <small>오늘 {today.photos.length}장{today.truncated && " 이상"}</small>}
      <span>전체보기<Icon name="chevron-right" size={16} /></span>
    </button>
    {today && today.photos.length > 0 && <Strip key={`${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}:${today.deliveryDateKey}`}
      session={session} today={today} names={names} compact={compact} onDenied={onDenied} />}
  </section>;
}
