import { useState } from "react";
import type { CameraQuality, CameraStatus } from "./camera-stream";
import styles from "./camera.module.css";

export default function CameraOptions({ camera, resolution, edges, onEdges, onSwitch, busy }: {
  camera: Extract<CameraStatus, { kind: "ready" }>; resolution: string; edges: boolean; busy: boolean;
  onEdges: (value: boolean) => void; onSwitch: (id?: string, quality?: CameraQuality) => void;
}) {
  const [info, setInfo] = useState("");
  const selected = camera.track.getSettings?.().deviceId;
  function describe() {
    const track = camera.track;
    const settings = track.getSettings?.() ?? {};
    let caps: { zoom?: { min?: number; max?: number }; focusMode?: string[] } = {};
    try { caps = (track.getCapabilities?.() ?? {}) as typeof caps; } catch { /* Some browsers expose only settings. */ }
    const range = caps.zoom;
    const zoom = range?.min !== undefined && range.max !== undefined && range.max > range.min
      ? `줌 ${range.min}~${range.max}배${settings.zoom !== undefined ? " · 현재 " + settings.zoom + "배" : ""}` : "조절 가능한 줌 미제공";
    const focus = caps.focusMode?.includes("continuous") ? "연속 초점 지원" : caps.focusMode?.includes("single-shot") ? "단일 초점 지원" : "초점 모드 미제공";
    setInfo([track.label, zoom, focus].filter(Boolean).join(" · "));
  }
  return <details className={styles.permissionHelp} onToggle={e => { if (e.currentTarget.open) describe(); }}>
    <summary>카메라 설정{resolution && " · " + resolution}</summary>
    {info && <p>{info}</p>}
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
  </details>;
}
