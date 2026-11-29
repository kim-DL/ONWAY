import { useEffect, useRef, useState } from "react";
import { BottomSheet, BottomSheetActions } from "@/components/ui/bottom-sheet";
import { GlassButton } from "@/components/ui/glass-button";
import { RegionControl } from "./region-control";
import { resizeRegion } from "./region-geometry";
import type { ScanPhoto } from "./photo-strip";
import { Thumbnail } from "./photo-thumbnail";
import type { RegionFields } from "./review-model";
import styles from "./region.module.css";

const initial = { left: .15, top: .32, width: .7, height: .36 };

export default function ScanRegion({ mode, photos, onClose, onRead, onBarcode }: {
  mode: "label" | "barcode"; onBarcode: (code: string) => void;
  photos: ScanPhoto[]; onClose: () => void; onRead: (photo: ScanPhoto, file: File, fields: RegionFields) => void;
}) {
  const barcode = mode === "barcode";
  const [id, setId] = useState(photos.at(-1)!.id);
  const photo = photos.find(item => item.id === id)!;
  const [fields, setFields] = useState<RegionFields>("all");
  const [box, setBox] = useState(initial);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  function close() { task.current?.abort(); onClose(); }
  function size(factor: number) { setBox(old => resizeRegion(old, factor)); }
  async function read() {
    if (task.current) return;
    const controller = new AbortController(); task.current = controller;
    setPreparing(true); setError("");
    try {
      const { frameFromFile, frameToFile } = await import("./photo-frame");
      const canvas = await frameFromFile(photo.original ?? photo.file, controller.signal, box);
      if (barcode) {
        const { detectFrameGtin } = await import("./camera-decoder");
        const code = await detectFrameGtin(canvas, controller.signal);
        if (controller.signal.aborted) return;
        if (code) onBarcode(code);
        else setError("바코드를 읽지 못했어요. 범위를 다시 선택해 주세요.");
        return;
      }
      const file = await frameToFile(canvas);
      if (!controller.signal.aborted) onRead(photo, file, fields);
    } catch { if (!controller.signal.aborted) setError("사진을 열지 못했어요. 다시 선택해 주세요."); }
    finally { if (!controller.signal.aborted) { task.current = null; setPreparing(false); } }
  }
  return <BottomSheet open title={barcode ? "바코드 영역 선택" : "사진 글씨 확대 판독"} onClose={close}>
    <div className={styles.body}>
      {photos.length > 1 && <label>촬영 사진 <select value={id} disabled={preparing} onChange={event => { setId(event.target.value); setBox(initial); }}>
        {photos.map(item => <option key={item.id} value={item.id}>{item.ordinal}번 사진</option>)}</select></label>}
      {!barcode && <label>읽을 항목 <select disabled={preparing} value={fields} onChange={event => setFields(event.target.value as RegionFields)}>
        <option value="all">제품 표시 전체</option><option value="package">규격·박스 입수만</option><option value="origin">원산지만</option>
      </select></label>}
      <p>{barcode ? "바코드 하나와 양옆 흰 여백을 선택해 주세요." : "사진을 누르거나 끌어 항목 이름과 값을 함께 선택해 주세요."}</p>
      <RegionControl box={box} onChange={setBox} disabled={preparing} className={styles.image} label="판독 영역 위치, 방향키로 이동">
        <Thumbnail {...photo} label="표시를 선택할 원본 사진" />
      </RegionControl>
      <div className={styles.sizes}><GlassButton compact disabled={preparing} onClick={() => size(.75)}>범위 좁히기</GlassButton>
        <GlassButton compact disabled={preparing} onClick={() => size(1.35)}>범위 넓히기</GlassButton></div>
      {error && <p role="alert">{error}</p>}
    </div>
    <BottomSheetActions><GlassButton onClick={close}>취소</GlassButton>
      <GlassButton variant="primary" disabled={preparing} onClick={() => void read()}>{preparing ? "사진 준비 중" : barcode ? "선택한 바코드 읽기" : "이 영역 읽기"}</GlassButton></BottomSheetActions>
  </BottomSheet>;
}
