import { lazy, Suspense, useState } from "react";
import type { CameraQuality, CameraStatus } from "./camera-stream";
import styles from "./camera.module.css";

const LensDetails = lazy(() => import("./lens-details"));

export default function CameraOptions({ camera, resolution, edges, onEdges, onSwitch, busy, chooseSource }: {
  camera: Extract<CameraStatus, { kind: "ready" }>; resolution: string; edges: boolean; busy: boolean;
  chooseSource?: (() => void) | undefined;
  onEdges: (value: boolean) => void; onSwitch: (id?: string, quality?: CameraQuality) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = camera.track.getSettings?.().deviceId;
  return <details className={styles.permissionHelp} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>카메라 설정{resolution && " · " + resolution}</summary>
    {open && <Suspense fallback={null}><LensDetails track={camera.track} choices={camera.choices.length} resolution={resolution} buttonClass={styles.nativeHelp} /></Suspense>}
    {camera.choices.length > 1 && <label className={styles.cameraChoice}>촬영 렌즈
      <select disabled={busy} value={selected || ""} onChange={event => onSwitch(event.target.value)}>
        {!selected && <option value="">현재 카메라</option>}
        {camera.choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
      </select></label>}
    <label className={styles.cameraChoice}><input type="checkbox" checked={edges} onChange={event => onEdges(event.target.checked)} />글씨·포장 윤곽 표시</label>
    <label className={styles.cameraChoice}>미리보기 화질
      <select disabled={busy} value={camera.quality} onChange={event => onSwitch(selected, event.target.value === "fhd" ? "fhd" : "detail")}>
        <option value="detail">고해상도 우선 (4K 요청)</option><option value="fhd">끊길 때 (FHD 요청)</option>
      </select></label>
    {chooseSource && <button type="button" className={styles.nativeHelp} disabled={busy} onClick={chooseSource}>촬영 앱·파일 선택</button>}
  </details>;
}
