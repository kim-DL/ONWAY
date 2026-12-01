"use client";

/* eslint-disable @next/next/no-img-element -- Reuse authenticated in-memory bytes, never a public image proxy. */

import dynamic from "next/dynamic";
import { useState } from "react";
import { createPortal } from "react-dom";

import { BottomSheet } from "@/components/ui/bottom-sheet";
import { LoadingStatus } from "@/components/ui/loading-status";
import { usePhotoMorph } from "@/components/ui/photo-morph";
import morphStyles from "@/components/ui/photo-morph.module.css";
import styles from "./customer-overview-photo.module.css";

const PhotoPanZoom = dynamic(() => import("@/components/ui/photo-pan-zoom").then((module) => module.PhotoPanZoom), {
  ssr: false, loading: () => <LoadingStatus label="사진 확대 준비 중" />,
});

export function CustomerPhotoViewer({ url, name, origin = null, onClose, onImageError }: {
  url: string; name: string; origin?: HTMLElement | null; onClose: () => void; onImageError: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const { stageRef, requestClose, beforeClose } = usePhotoMorph({ origin, identity: url, onClose, canReturn: !zoomed });
  // Keep the top-layer dialog outside the parent sheet's keyboard focus trap.
  return createPortal(<div className={styles.viewer} onKeyDown={(event) => event.stopPropagation()}><BottomSheet open title={`${name} 전경사진`} onClose={requestClose} beforeClose={beforeClose}>
    <div ref={stageRef} className={`${styles.viewerStage} ${morphStyles.stage}`} data-photo-morph-stage data-photo-morph-state="open" data-zoomed={zoomed} tabIndex={0} aria-label="전경사진 보기" role="region">
      <img src={url} alt={`${name} 전경 사진 확대`} draggable={false} decoding="async" onError={onImageError} />
    </div>
    <PhotoPanZoom stageRef={stageRef} origin={origin} onZoomedChange={setZoomed} />
  </BottomSheet></div>, document.body);
}

export default CustomerPhotoViewer;
