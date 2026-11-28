import { lazy, Suspense, useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import type { PhotoRegion } from "./camera-frame";
import { cameraOptics, type LensSettings } from "./camera-optics";
import styles from "./camera-lens.module.css";

const LiveTarget = lazy(() => import("./live-target"));
const CameraZoom = lazy(() => import("./camera-zoom"));
const FocusGuide = lazy(() => import("./focus-guide"));
type Point = { x: number; y: number };

function readLens(track: MediaStreamTrack, continuousPoint: boolean) {
  const { caps, settings, modes, pointMode: reportedMode, canPoint } = cameraOptics(track);
  const pointMode = continuousPoint && canPoint && modes.includes("continuous") ? "continuous" : reportedMode;
  const hasTorch = Array.isArray(caps.torch) ? caps.torch.includes(true) && caps.torch.includes(false) : caps.torch === true;
  const range = caps.zoom && Number.isFinite(caps.zoom.min) && Number.isFinite(caps.zoom.max) && caps.zoom.max > caps.zoom.min ? caps.zoom : undefined;
  function focusRequest(point: Point): LensSettings | undefined {
    if (canPoint) return { ...(pointMode && { focusMode: pointMode }), pointsOfInterest: [point] };
    if (pointMode === "single-shot") return { focusMode: pointMode };
  }
  const resumeFocus: LensSettings = { focusMode: "continuous" };
  return { hasTorch, torchOn: settings.torch === true, zoom: settings.zoom, range, canPoint, pointMode, focusRequest, resumeFocus,
    continuous: modes.includes("continuous") };
}

export function cameraLens(track: MediaStreamTrack) {
  let continuousPoint = false;
  const read = () => readLens(track, continuousPoint);
  let applied: LensSettings = (track.getSettings?.() as LensSettings | undefined)?.focusMode === "continuous" ? { focusMode: "continuous" } : {};
  let queue = Promise.resolve();
  // Each request replaces the previous one. Keep the accepted metering point when the zoom changes.
  async function set(change: LensSettings) {
    const { applyLensSettings } = await import("./apply-lens-settings");
    const next = await applyLensSettings(track, applied, change);
    if (!next) return false;
    applied = next;
    return true;
  }
  function apply(change: LensSettings) {
    const result = queue.then(async () => {
      if (change.focusMode !== "single-shot" || !change.pointsOfInterest?.length || !read().continuous) return set(change);
      if (!continuousPoint) {
        try { if (await set(change)) return true; }
        catch (error) {
          if (!(error instanceof DOMException && ["OverconstrainedError", "NotSupportedError"].includes(error.name))) throw error;
        }
      }
      // Some preview streams keep reporting continuous AF until a still photo is taken.
      continuousPoint = await set({ ...change, focusMode: "continuous" });
      return continuousPoint;
    });
    queue = result.then(() => {}, () => {});
    return result;
  }
  return { ...read(), read, apply };
}

/** Video uses object-fit: contain. Ignore the bars around the image. */
export function focusPoint(video: HTMLVideoElement, x: number, y: number): Point | null {
  const rect = video.getBoundingClientRect();
  const scale = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight);
  const width = video.videoWidth * scale, height = video.videoHeight * scale;
  if (!width || !height) return null;
  const point = { x: (x - rect.left - (rect.width - width) / 2) / width, y: (y - rect.top - (rect.height - height) / 2) / height };
  return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 ? point : null;
}

export default function CameraLensControls({ track, video, focusTarget: focusTargetRef, disabled, showEdges, area, onArea, onAreaDrag, areaLocked, onNative }: { area: PhotoRegion | null; onArea: (box: PhotoRegion) => void; onAreaDrag: (active: boolean) => void; areaLocked: boolean; onNative: (() => void) | undefined; showEdges: boolean; track: MediaStreamTrack; video: RefObject<HTMLVideoElement | null>; focusTarget: RefObject<Point>; disabled: boolean }) {
  const [control] = useState(() => cameraLens(track));
  const [lens, setLens] = useState(control);
  const { torchOn: torch, zoom } = lens;
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState("");
  const [point, setPoint] = useState<Point | null>(null);
  const lastTouch = useRef(-10000);
  const refresh = useCallback(() => setLens({ ...control, ...control.read() }), [control]);
  useEffect(() => {
    const media = video.current;
    media?.addEventListener("loadeddata", refresh);
    const timers = [250, 1100, 2400].map(delay => window.setTimeout(refresh, delay));
    return () => { media?.removeEventListener("loadeddata", refresh); timers.forEach(clearTimeout); };
  }, [refresh, video]);
  useEffect(() => {
    if (!point || disabled) return;
    const close = window.setTimeout(() => setPoint(null), 2400);
    return () => clearTimeout(close);
  }, [point, disabled]);

  useEffect(() => {
    if (!disabled && !point && lens.continuous && (track.getSettings?.() as LensSettings | undefined)?.focusMode !== "continuous") void lens.apply(lens.resumeFocus).catch(() => {});
  }, [disabled, lens, track, point]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 3000);
    return () => clearTimeout(timer);
  }, [message]);
  async function change(next: LensSettings, failure: string) {
    if (waiting || disabled) return;
    setWaiting(true);
    setMessage("");
    try {
      const confirmed = await lens.apply(next);
      if (confirmed) {
        refresh();
        if (next.focusMode || next.pointsOfInterest) setMessage("자동 초점을 요청했어요.");
      } else setMessage("설정을 확인할 수 없어요. 기본 카메라를 이용해 주세요.");
    }
    catch { setMessage(failure); }
    finally { setWaiting(false); }
  }
  function focusAt(point: Point) {
    lastTouch.current = performance.now();
    focusTargetRef.current = point;
    setPoint(point);
    const request = lens.focusRequest(point);
    if (request) void change(request, "조금 물러나거나 다른 촬영 렌즈를 선택해 주세요.");
  }
  function focus(event: MouseEvent<HTMLButtonElement>) {
    if (!video.current) return;
    const point = event.detail ? focusPoint(video.current, event.clientX, event.clientY) : { x: .5, y: .5 };
    if (point) focusAt(point);
  }
  function scope(box: PhotoRegion) {
    onArea(box);
    const target = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    if (target.x !== focusTargetRef.current.x || target.y !== focusTargetRef.current.y) focusAt(target);
  }
  return <>
    {!disabled && <Suspense fallback={null}><FocusGuide video={video} target={focusTargetRef} showEdges={showEdges} area={area} lens={lens} lastTouchRef={lastTouch} /></Suspense>}
    {area ? <Suspense fallback={null}><LiveTarget box={area} locked={areaLocked || disabled} onChange={scope} onDrag={onAreaDrag} /></Suspense>
      : <button type="button" className={styles.focusPad} aria-label={lens.canPoint ? "누른 곳에 초점 맞추기" : lens.pointMode === "single-shot" ? "자동 초점 다시 맞추기" : "선명도를 확인할 글씨 위치 선택"}
      disabled={disabled || waiting} onClick={focus}><span className={styles.focusHint}>{lens.canPoint ? "글씨를 눌러 초점" : lens.pointMode === "single-shot" ? "눌러서 자동 초점" : "읽을 글씨를 눌러 선택"}</span>
      {point && !disabled && <span className={styles.imageBounds} aria-hidden="true"><i className={styles.focusRing} style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }} /></span>}
    </button>}
    {!disabled && !area && onNative && (!lens.range || !lens.canPoint && lens.pointMode !== "single-shot") && <button type="button" className={styles.nativeLens} onClick={onNative}>기본 카메라에서 줌·초점</button>}
    <div className={styles.lensTools}>
      {lens.hasTorch && <button type="button" aria-label="손전등" aria-pressed={torch} disabled={disabled || waiting}
        onClick={() => void change({ torch: !torch }, "손전등을 켜거나 끌 수 없어요.")}>손전등 {torch ? "끄기" : "켜기"}</button>}
    </div>
    {lens.range && <Suspense fallback={null}><CameraZoom range={lens.range} value={zoom}
      disabled={disabled} waiting={waiting} onZoom={value => void change({ zoom: value }, "배율을 바꿀 수 없어요.")} /></Suspense>}
    {message && <span className={styles.lensMessage} role="status">{message}</span>}
  </>;
}
