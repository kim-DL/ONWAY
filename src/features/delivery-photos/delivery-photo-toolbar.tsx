"use client";

import dynamic from "next/dynamic";
import type { ComponentProps, ReactNode } from "react";
import type { Customer } from "@/domain/customer";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { WelcomeGreeting } from "@/features/app-shell/welcome-greeting";
import { useTimeGreeting } from "@/features/app-shell/time-greeting";
import type { CustomerPanel } from "@/features/customers/customer-workspace";
import { SearchField } from "@/components/ui/search-field";
import { LoadingStatus } from "@/components/ui/loading-status";
import type { useDeliveryPhotoUploads } from "./use-delivery-photo-uploads";
import type { useDeliveryPhotoData } from "./use-delivery-photo-data";
import type { useDeliveryPhotoCatalog } from "./use-delivery-photo-catalog";
import photoStyles from "./photo.module.css";
import styles from "./toolbar.module.css";

export const WorkspacePhotoGallery = dynamic(() => import(/* webpackChunkName: "delivery-photo-gallery" */ "./gallery/delivery-photo-gallery"), {
  loading: () => <LoadingStatus label="갤러리 여는 중" />,
});
const PlanningEntry = dynamic(() => import("../delivery-planning/planning-entry"), { ssr: false });

export default function DeliveryPhotoToolbar({ name, status, query, onQueryChange, onFocusChange, children }: {
  name: string; status?: ReactNode; query: string; onQueryChange: (value: string) => void;
  onFocusChange?: ((focused: boolean) => void) | undefined; children?: ReactNode;
}) {
  const greeting = useTimeGreeting();
  return <header className={styles.header}>
    <div className={styles.title}>
      <h1 id="delivery-photo-heading">납품사진</h1>
      <div className={styles.welcome} hidden={!!status}>
        <WelcomeGreeting variant="copy">{`${name}님, ${greeting}.`}</WelcomeGreeting>
      </div>
      {status}
    </div>
    <div className={styles.search} onFocus={event => { if (event.target instanceof HTMLInputElement) onFocusChange?.(true); }}
      onBlur={() => onFocusChange?.(false)}>
      <SearchField value={query} onChange={onQueryChange} label="납품사진 거래처 검색" placeholder="거래처명 · 초성 검색" />
      {children}
    </div>
  </header>;
}

export function WorkspacePhotoToolbar({ session, customers, data, catalog, uploads, targetVisible, onEdit,
  query, onQueryChange, onFocusChange, onQueue, onPanel, onClear }: Pick<ComponentProps<typeof DeliveryPhotoToolbar>, "query" | "onQueryChange" | "onFocusChange"> & {
    session: AuthenticatedSession; customers: readonly Customer[]; uploads: ReturnType<typeof useDeliveryPhotoUploads>;
    data: ReturnType<typeof useDeliveryPhotoData>; catalog: ReturnType<typeof useDeliveryPhotoCatalog>; targetVisible: boolean;
    onEdit: (edit: { mode: "day" | "route"; onDone?: () => void }) => void;
    onQueue: () => void; onPanel: (panel: CustomerPanel) => void; onClear: () => void;
  }) {
  const snapshot = data.snapshot;
  const pending = uploads.jobs.filter(job => job.status !== "completed");
  const failure = pending.some(job => job.status === "failed");
  const wait = pending.some(job => job.status === "paused" || job.status === "queued");
  const label = failure ? "전송 실패" : wait ? "전송 대기" : "전송 중";
  return <>
    <DeliveryPhotoToolbar name={session.displayName} query={query} onQueryChange={onQueryChange} onFocusChange={onFocusChange}
      status={pending.length > 0 && <button type="button" className={styles.status} data-alert={failure || wait || undefined}
        aria-live="polite" onClick={onQueue}>{label} {pending.length}장 ›</button>}>
      <PlanningEntry customers={customers} snapshot={snapshot}
        accept={data.accept} refresh={data.refresh} onEdit={onEdit} onQueue={onQueue} onPanel={onPanel}
        onClear={onClear} catalogReady={catalog.status === "ready"} />
    </DeliveryPhotoToolbar>
    {uploads.storageError ? <p className={photoStyles.notice} role="alert">기기 보관 사진을 확인하지 못했어요. <button type="button" onClick={uploads.retryStorage}>보관함 다시 읽기</button></p>
      : !uploads.ready && !targetVisible ? <p className={photoStyles.freshness} role="status">기기에 보관된 사진을 확인하고 있어요.</p> : null}
    {data.error || catalog.status === "error" || catalog.freshness === "stale-error" ? <div className={photoStyles.notice} role="alert">
      {data.error || catalog.message || "거래처 목록 갱신이 지연되고 있어요."} <button type="button" onClick={() => {
        if (data.error) data.refresh();
        if (catalog.status === "error" || catalog.freshness === "stale-error") catalog.retry();
      }}>다시 시도</button></div> : null}
    {snapshot?.today.truncated ? <p className={photoStyles.notice}>오늘 사진이 많아 기록완료 수가 정확하지 않을 수 있습니다.</p> : null}
  </>;
}
