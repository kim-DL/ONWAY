"use client";

import { useId, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import type { Customer } from "@/domain/customer";
import { deliveryPhotoCaptureHints, type DeliveryPhotoCaptureBlock } from "./delivery-photo-capture-hint";
import { deliveryPhotoUploadStatusText, type DeliveryPhotoUploadProjection } from "./delivery-photo-upload-state";
import styles from "./photo.module.css";

export function DeliveryPhotoRow({ customer, count = 0, latestAt, job, attention, onShowJob, pendingCount = 0, blocked, inToday, onView, onCapture, onRetry, directions }: {
  customer: Customer; count?: number | undefined; latestAt?: string | undefined; job?: DeliveryPhotoUploadProjection | undefined;
  pendingCount?: number | undefined; blocked: DeliveryPhotoCaptureBlock | null;
  attention?: DeliveryPhotoUploadProjection | undefined; onShowJob?: (id: string) => void; directions?: ReactNode;
  inToday?: boolean | undefined;
  onView: (customer: Customer) => void; onCapture: (customer: Customer) => void; onRetry?: ((jobId: string) => void) | undefined;
}) {
  const closed = customer.status === "closed";
  const password = customer.accessPasswordState === "registered" && customer.accessPassword;
  const time = latestAt ? new Date(Date.parse(latestAt) + 9 * 60 * 60 * 1_000).toISOString().slice(11, 16) : "";
  const hintId = useId();
  const metaId = useId();
  const recordId = useId();
  const status = job && job.status !== "completed" && job.jobId !== attention?.jobId ? deliveryPhotoUploadStatusText(job) : null;

  return <li className={styles.row}>
    <div className={styles.photoMain}>
      <button type="button" className={styles.rowText} aria-label={`${customer.name} 사진 기록`} aria-haspopup="dialog"
        aria-describedby={closed || count > 0 ? `${metaId} ${recordId}` : metaId}
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onView(customer); }}>
        <span className={styles.rowTitle}>
          <strong>{customer.name}</strong>
          {closed ? <span id={recordId}>영업 종료</span> : count > 0 && <span id={recordId} className={styles.photoHistory}>
            <Icon name="check" size={15} strokeWidth={2.7} />{count}장{time && ` · ${time}`}
          </span>}
        </span>
        <span id={metaId} className={styles.rowMeta}>
          {customer.administrativeDong || "행정동 미등록"}
          {!closed && <span> · 출입비번 {password ? <b>{password}</b> : customer.accessPasswordState === "none" ? "없음" : "미등록"}</span>}
          {inToday && <span className={styles.inToday}>오늘 목록</span>}
        </span>
      </button>
      {status && <p className={styles.uploadState}>{status}{pendingCount > 1 && !blocked && ` · 대기 ${pendingCount}장`}</p>}
      {attention && <p className={styles.uploadState}>{deliveryPhotoUploadStatusText(attention)}</p>}
      {blocked && !closed && <p id={hintId} className={styles.captureHint}>{deliveryPhotoCaptureHints[blocked]}</p>}
      {attention && (onRetry ? <button type="button" className={styles.recovery} onClick={() => onRetry(attention.jobId)}
        aria-label={`${customer.name} 사진 업로드 다시 시도`}>다시 시도</button>
        : onShowJob && <button type="button" className={styles.recovery} onClick={() => onShowJob(attention.jobId)}>
          {attention.status === "paused" ? "날짜 확인 필요" : attention.errorCategory === "storage" ? "보관 상태 확인" : "사진 상태 확인"}
        </button>)}
    </div>
    {!closed && <>
      <button type="button" data-camera-customer={customer.customerId} className={styles.photoPrimary}
        data-recorded={count > 0 || undefined} aria-label={`${customer.name} 카메라 촬영`} disabled={Boolean(blocked)}
        aria-describedby={blocked ? hintId : undefined}
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onCapture(customer); }}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="25" height="25" stroke="currentColor" fill="none" strokeWidth="1.95" strokeLinejoin="round">
          <path d="M4.7 6.6h2l1.4-2.1q.6-.9 1.7-.9h4.4q1.1 0 1.7.9l1.4 2.1h2a2.8 2.8 0 0 1 2.8 2.8v8a2.8 2.8 0 0 1-2.8 2.8H4.7a2.8 2.8 0 0 1-2.8-2.8v-8a2.8 2.8 0 0 1 2.8-2.8Z" />
          <circle cx="12" cy="13" r="4" />
        </svg>
      </button>
      {directions}
    </>}
  </li>;
}

export default DeliveryPhotoRow;
