import { useRef, useState } from "react";
import dynamic from "next/dynamic";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import type { ReadFace } from "./face-identity";
import type { LabelReading } from "@/domain/inventory-scan";
import { Thumbnail } from "./photo-thumbnail";
import styles from "./review.module.css";
const PhotoPanZoom = dynamic(() => import("@/components/ui/photo-pan-zoom").then(module => module.PhotoPanZoom), { ssr: false });
export type ScanPhoto = ReadFace & { id: string; ordinal: number; file: File; barcode?: string; original?: Blob; expiryMark?: LabelReading["expiryMark"] };
export function ScanPhotos({ photos, cover, disabled, onCover, onRemove }: { photos: ScanPhoto[]; cover: string | null;
  disabled: boolean; onCover: (shot: ScanPhoto) => void; onRemove: (shot: ScanPhoto) => void }) {
  const [view, setView] = useState<{ photo: ScanPhoto; origin: HTMLButtonElement } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  if (!photos.length) return null;
  return <details className={styles.photos}><summary>촬영 사진 {photos.length}장 · {cover ? "대표 사진 선택됨" : "대표 사진 선택"}</summary>
    <div>{photos.map(shot => <div key={shot.id} className={styles.shot}>
      <button type="button" onClick={event => setView({ photo: shot, origin: event.currentTarget })} aria-label={shot.ordinal + "번 사진 확대"}><Thumbnail file={shot.file} label={"촬영 " + shot.ordinal} /></button>
      <button type="button" aria-pressed={cover === shot.id} disabled={disabled} onClick={() => onCover(shot)}>
        {cover === shot.id ? "대표 사진 해제" : shot.ordinal + "번 대표로 선택"}</button></div>)}</div>
    <small>선택한 한 장만 품목 사진으로 저장해요.</small>
    {view && <BottomSheet open title={"촬영 사진 " + view.photo.ordinal} onClose={() => setView(null)}>
      <div ref={stage} className={styles.enlarged} role="region" aria-label="포장 원본 사진" tabIndex={0} data-photo-morph-state="open">
        <Thumbnail {...view.photo} label="포장 글자 확인" />
      </div>
      <PhotoPanZoom stageRef={stage} origin={view.origin} sourceLabel="촬영 사진 기준" />
      <div className={styles.shot}><button type="button" disabled={disabled} onClick={() => { onRemove(view.photo); setView(null); }}>이 사진 제외</button></div></BottomSheet>}
    </details>;
}
