"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { BottomSheet } from "@/components/ui/bottom-sheet";
import { LoadingStatus } from "@/components/ui/loading-status";
import type { DeliveryPhotoMetadata } from "@/domain/delivery-photo";
import type { Customer } from "@/domain/customer";
import type { AuthenticatedSession } from "@/features/auth/auth-context";

import type { DeliveryPhotoDeleteUpdate } from "./delivery-photo-delete-model";
import type { HistoryProps } from "./delivery-photo-history-loader";
import { deliveryPhotoHistoryErrorMessage, deliveryPhotoHistoryRepository, type DeliveryPhotoHistoryResult } from "./delivery-photo-history-repository";
import { newestDeliveryPhotos } from "./delivery-photo-history-model";
import styles from "./delivery-photo-history.module.css";

const DeliveryPhotoHistoryDates = dynamic(() => import("./delivery-photo-history-dates").then((module) => module.DeliveryPhotoHistoryDates), { ssr: false });
const DeliveryPhotoViewer = dynamic(() => import("./delivery-photo-history-dates").then((module) => module.DeliveryPhotoViewer), { ssr: false });

type HistoryState = { status: "loading"; photos: DeliveryPhotoMetadata[] }
  | { status: "ready"; photos: DeliveryPhotoMetadata[]; fromDateKey: string }
  | { status: "error"; photos: DeliveryPhotoMetadata[]; message: string };

export function DeliveryPhotoHistory({ customer, session, onClose, sync, initialResult, onResult, actions }: {
  customer: Pick<Customer, "customerId" | "name">;
  session: AuthenticatedSession;
  onClose: () => void;
  actions?: React.ReactNode;
  sync: (update: DeliveryPhotoDeleteUpdate) => void;
  initialResult?: DeliveryPhotoHistoryResult | undefined;
  onResult?: ((result: DeliveryPhotoHistoryResult) => void) | undefined;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<HistoryState>(initialResult
    ? { status: "ready", photos: newestDeliveryPhotos(initialResult.photos), fromDateKey: initialResult.fromDateKey }
    : { status: "loading", photos: [] });
  const sessionKey = `${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}`;

  useEffect(() => {
    if (initialResult && attempt === 0) return;
    let active = true;
    const controller = new AbortController();
    queueMicrotask(() => { if (active) setState({ status: "loading", photos: [] }); });
    void deliveryPhotoHistoryRepository.list(customer.customerId, session, controller.signal).then((result) => {
      if (active && !controller.signal.aborted) {
        setState({ status: "ready", photos: newestDeliveryPhotos(result.photos), fromDateKey: result.fromDateKey });
        onResult?.(result);
      }
    }).catch((error: unknown) => {
      if (active && !controller.signal.aborted) setState({ status: "error", photos: [], message: deliveryPhotoHistoryErrorMessage(error) });
    });
    return () => { active = false; controller.abort(); };
  }, [attempt, customer.customerId, initialResult, onResult, session, sessionKey]);

  return <BottomSheet open title={`${customer.name} 납품사진`} onClose={onClose}>
    {actions}
    <section className={styles.history} aria-label={`${customer.name} 최근 납품사진`}>
      {state.status === "loading" ? <LoadingStatus className={styles.status} label="최근 납품사진 불러오는 중" detail="등록된 사진과 최근 납품 기록을 확인하고 있습니다." /> : null}
      {state.status === "error" ? <div className={styles.error} role="alert"><p>{state.message}</p><button type="button" onClick={() => setAttempt((value) => value + 1)}>다시 시도</button></div> : null}
      {state.status === "ready" ? <DeliveryPhotoHistoryDates customerId={customer.customerId} customerName={customer.name} session={session}
        photos={state.photos} fromDateKey={state.fromDateKey} onDeleted={(photoId, update) => {
          sync(update); setState((current) => ({ ...current, photos: current.photos.filter((photo) => photo.photoId !== photoId) }));
          setAttempt((value) => value + 1);
        }} /> : null}
    </section>
  </BottomSheet>;
}

export default function DeliveryPhotoInspection(props: HistoryProps) {
  if ("inspection" in props) return <DeliveryPhotoViewer customerName={props.customer.name} session={props.session}
    photos={[props.inspection.photo]} initialIndex={0} origin={props.inspection.origin} onClose={props.onClose} />;
  return <DeliveryPhotoHistory {...props} />;
}
