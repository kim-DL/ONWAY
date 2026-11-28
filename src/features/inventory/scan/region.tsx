import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { BottomSheet, BottomSheetActions } from "@/components/ui/bottom-sheet";
import { GlassButton } from "@/components/ui/glass-button";
import { detectFrameGtin } from "./camera-decoder";
import { frameFromFile, frameToFile } from "./camera-frame";
import { Thumbnail, type ScanPhoto } from "./photo-strip";
import type { RegionFields } from "./review-model";
import styles from "./region.module.css";

type Box = { left: number; top: number; width: number; height: number };
type Point = { x: number; y: number };
const initial: Box = { left: .15, top: .32, width: .7, height: .36 };
const bound = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));
function center(box: Box, x: number, y: number): Box {
  return { ...box, left: bound(x - box.width / 2, 0, 1 - box.width), top: bound(y - box.height / 2, 0, 1 - box.height) };
}
function point(event: PointerEvent<HTMLButtonElement>): Point {
  const box = event.currentTarget.getBoundingClientRect();
  return { x: bound((event.clientX - box.left) / box.width), y: bound((event.clientY - box.top) / box.height) };
}
function selection(a: Point, b: Point, previous: Box): Box {
  const width = Math.abs(a.x - b.x), height = Math.abs(a.y - b.y);
  if (width < .04 && height < .04) return center(previous, b.x, b.y);
  return center({ ...previous, width: Math.max(.05, width), height: Math.max(.05, height) }, (a.x + b.x) / 2, (a.y + b.y) / 2);
}

export default function ScanRegion({ mode, photos, initialFields, onClose, onRead, onBarcode }: {
  mode: "label" | "barcode"; onBarcode: (code: string) => void;
  photos: ScanPhoto[]; initialFields: RegionFields; onClose: () => void; onRead: (photo: ScanPhoto, file: File, fields: RegionFields) => void;
}) {
  const [id, setId] = useState(photos.at(-1)!.id);
  const photo = photos.find(item => item.id === id)!;
  const [fields, setFields] = useState(initialFields);
  const [box, setBox] = useState(initial);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const task = useRef<AbortController | null>(null);
  const drag = useRef<{ id: number; start: Point; previous: Box } | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  function close() { task.current?.abort(); onClose(); }
  function size(factor: number) {
    setBox(old => center({ ...old, width: bound(old.width * factor, .05), height: bound(old.height * factor, .05) }, old.left + old.width / 2, old.top + old.height / 2));
  }
  function key(event: KeyboardEvent<HTMLButtonElement>) {
    const moves: Record<string, [number, number]> = { ArrowLeft: [-.04, 0], ArrowRight: [.04, 0], ArrowUp: [0, -.04], ArrowDown: [0, .04] };
    const step = moves[event.key];
    if (step) { event.preventDefault(); setBox(old => center(old, old.left + old.width / 2 + step[0], old.top + old.height / 2 + step[1])); }
  }
  async function read() {
    if (task.current) return;
    const controller = new AbortController(); task.current = controller;
    setPreparing(true); setError("");
    try {
      const canvas = await frameFromFile(photo.original ?? photo.file, controller.signal, box);
      if (mode === "barcode") {
        const code = await detectFrameGtin(canvas, controller.signal);
        if (controller.signal.aborted) return;
        if (code) onBarcode(code);
        else setError("한 개의 바코드를 읽지 못했어요. 양옆의 흰 여백까지 포함해 다시 선택해 주세요.");
        return;
      }
      const file = await frameToFile(canvas);
      if (!controller.signal.aborted) onRead(photo, file, fields);
    } catch { if (!controller.signal.aborted) setError("사진을 열지 못했어요. 다시 선택해 주세요."); }
    finally { if (!controller.signal.aborted) { task.current = null; setPreparing(false); } }
  }
  return <BottomSheet open title={mode === "barcode" ? "바코드 영역 선택" : "사진 글씨 확대 판독"} onClose={close}>
    <div className={styles.body}>
      {photos.length > 1 && <label>촬영 사진 <select value={id} disabled={preparing} onChange={event => { setId(event.target.value); setBox(initial); }}>
        {photos.map(item => <option key={item.id} value={item.id}>{item.ordinal}번 사진</option>)}</select></label>}
      {mode === "label" && <label>읽을 항목 <select disabled={preparing} value={fields} onChange={event => setFields(event.target.value as RegionFields)}>
        <option value="all">제품 표시 전체</option><option value="package">규격·박스 입수만</option><option value="lot">소비·유통기한과 원산지만</option>
      </select></label>}
      <p>{mode === "barcode" ? "등록할 포장의 바코드 하나와 양옆 흰 여백을 드래그해 주세요." : "제품의 표시 제목과 값이 함께 들어오도록 사진을 누르거나 드래그해 주세요."}</p>
      <button type="button" className={styles.image} aria-label="판독 영역 위치, 방향키로 이동" disabled={preparing} onKeyDown={key}
        onPointerDown={event => { if (!event.isPrimary || event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: event.pointerId, start: point(event), previous: box }; }}
        onPointerMove={event => { const move = drag.current; if (move?.id === event.pointerId) setBox(selection(move.start, point(event), move.previous)); }}
        onPointerUp={event => { const move = drag.current; if (move?.id === event.pointerId) { setBox(selection(move.start, point(event), move.previous)); drag.current = null; } }}
        onLostPointerCapture={() => { if (drag.current) { setBox(drag.current.previous); drag.current = null; } }}>
        <Thumbnail file={photo.file} label="표시를 선택할 원본 사진" />
        <span aria-hidden="true" style={{ left: box.left * 100 + "%", top: box.top * 100 + "%", width: box.width * 100 + "%", height: box.height * 100 + "%" }} />
      </button>
      <div className={styles.sizes}><GlassButton compact disabled={preparing} onClick={() => size(.75)}>범위 좁히기</GlassButton>
        <GlassButton compact disabled={preparing} onClick={() => size(1.35)}>범위 넓히기</GlassButton></div>
      {error && <p role="alert">{error}</p>}
    </div>
    <BottomSheetActions><GlassButton onClick={close}>취소</GlassButton>
      <GlassButton variant="primary" disabled={preparing} onClick={() => void read()}>{preparing ? "사진 준비 중" : mode === "barcode" ? "선택한 바코드 읽기" : "이 영역 읽기"}</GlassButton></BottomSheetActions>
  </BottomSheet>;
}
