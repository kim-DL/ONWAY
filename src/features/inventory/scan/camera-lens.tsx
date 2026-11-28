import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import styles from "./camera-lens.module.css";

const FocusGuide = lazy(() => import("./focus-guide"));
type Point = { x: number; y: number };
type LensSettings = { focusMode?: string; pointsOfInterest?: Point[]; torch?: boolean; zoom?: number };
type Capabilities = { torch?: boolean | boolean[]; focusMode?: string[]; zoom?: { min: number; max: number; step?: number } };

export function cameraLens(track: MediaStreamTrack) {
  let caps: Capabilities = {};
  try { caps = (track.getCapabilities?.() ?? {}) as Capabilities; } catch { /* Embedded browsers can hide capabilities. */ }
  const focusModes = caps.focusMode ?? [];
  const hasTorch = Array.isArray(caps.torch) ? caps.torch.includes(true) && caps.torch.includes(false) : caps.torch === true;
  const settings = (track.getSettings?.() ?? {}) as LensSettings;
  const range = caps.zoom;
  const levels: number[] = [];
  if (range && range.max > range.min) {
    const step = range.step ?? 0;
    for (const preset of [1, 2, 3]) {
      const target = Math.max(range.min, Math.min(preset, range.max));
      const last = step > 0 ? Math.floor((range.max - range.min) / step + 1e-6) : 0;
      const ticks = step > 0 ? Math.min(last, Math.round((target - range.min) / step)) : 0;
      const value = Number((step > 0 ? range.min + ticks * step : target).toFixed(4));
      if (value >= 1 && value <= 3 && !levels.includes(value)) levels.push(value);
    }
  }
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() as { pointsOfInterest?: boolean } | undefined;
  const pointMode = focusModes.includes("single-shot") ? "single-shot" : focusModes.includes("continuous") ? "continuous" : undefined;
  const canPoint = !!supported?.pointsOfInterest && (!!pointMode || "pointsOfInterest" in settings);
  function focusRequest(point: Point): LensSettings | undefined {
    if (canPoint) return { ...(pointMode && { focusMode: pointMode }), pointsOfInterest: [point] };
    if (pointMode === "single-shot") return { focusMode: pointMode };
  }
  const resumeFocus: LensSettings = { focusMode: "continuous", ...(canPoint && { pointsOfInterest: [] }) };
  let applied: LensSettings = settings.focusMode === "continuous" ? { focusMode: "continuous" } : {};
  let queue = Promise.resolve();
  // Each applyConstraints replaces the last request. Keep the other successful camera controls.
  function apply(change: LensSettings) {
    const result = queue.then(async () => {
      if (track.readyState === "ended") throw new Error("카메라가 꺼졌어요.");
      const next = { ...applied, ...change };
      await track.applyConstraints({ advanced: [next as MediaTrackConstraintSet] });
      const actual = track.getSettings?.();
      if (change.torch !== undefined && actual?.torch !== change.torch) return false;
      if (change.zoom !== undefined && (actual?.zoom === undefined || Math.abs(actual.zoom - change.zoom) >= 0.01)) return false;
      applied = next;
      return true;
    });
    queue = result.then(() => {}, () => {});
    return result;
  }
  return { hasTorch, torchOn: settings.torch === true, zoom: settings.zoom, levels, canPoint, pointMode, focusRequest, resumeFocus,
    continuous: focusModes.includes("continuous"), apply };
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

export default function CameraLensControls({ track, video, focusTarget: focusTargetRef, disabled, showEdges }: { showEdges: boolean; track: MediaStreamTrack; video: RefObject<HTMLVideoElement | null>; focusTarget: RefObject<Point>; disabled: boolean }) {
  const [lens] = useState(() => cameraLens(track));
  const [torch, setTorch] = useState(lens.torchOn);
  const [zoom, setZoom] = useState(lens.zoom);
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState("");
  const [point, setPoint] = useState<Point | null>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const lastTouch = useRef(-10000);
  useEffect(() => {
    if (!point || disabled) return;
    const draw = () => {
      const image = video.current, canvas = loupe.current;
      if (!image?.videoWidth || !image.videoHeight || image.readyState < 2 || !canvas) return;
      // Use the live camera pixels here, independent of the size of the displayed preview.
      const width = Math.min(image.videoWidth * .18, image.videoHeight * 1.6);
      const height = width / 1.6;
      const x = Math.max(0, Math.min(image.videoWidth - width, point.x * image.videoWidth - width / 2));
      const y = Math.max(0, Math.min(image.videoHeight - height, point.y * image.videoHeight - height / 2));
      canvas.getContext("2d")?.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
    };
    draw();
    const timer = window.setInterval(draw, 100);
    const close = window.setTimeout(() => {
      setPoint(null);
      if (lens.pointMode === "single-shot" && lens.continuous) void lens.apply(lens.resumeFocus).catch(() => {});
    }, 2400);
    return () => { clearInterval(timer); clearTimeout(close); };
  }, [point, disabled, lens, video]);

  useEffect(() => {
    if (!disabled && lens.continuous && (track.getSettings?.() as LensSettings | undefined)?.focusMode !== "continuous") void lens.apply(lens.resumeFocus).catch(() => {});
  }, [disabled, lens, track]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 3000);
    return () => clearTimeout(timer);
  }, [message]);
  async function change(next: LensSettings, success: () => void, failure: string) {
    if (waiting || disabled) return;
    setWaiting(true);
    setMessage("");
    try {
      const confirmed = await lens.apply(next);
      if (confirmed) success();
      else setMessage("전환을 요청했어요. 카메라 화면에서 확인해 주세요.");
    }
    catch { setMessage(failure); }
    finally { setWaiting(false); }
  }
  function focus(event: MouseEvent<HTMLButtonElement>) {
    if (!video.current) return;
    const point = event.detail ? focusPoint(video.current, event.clientX, event.clientY) : { x: 0.5, y: 0.5 };
    if (!point) return;
    lastTouch.current = performance.now();
    focusTargetRef.current = point;
    setPoint(point);
    const request = lens.focusRequest(point);
    if (request) void change(request,
      () => setMessage("자동 초점을 요청했어요."), "조금 물러나거나 다른 촬영 렌즈를 선택해 주세요.");
  }
  return <>
    {!disabled && <Suspense fallback={null}><FocusGuide video={video} target={focusTargetRef} showEdges={showEdges} lens={lens} lastTouchRef={lastTouch} /></Suspense>}
    <button type="button" className={styles.focusPad} aria-label={lens.canPoint ? "누른 곳에 초점 맞추기" : "누른 곳의 글씨 확대 보기"}
      disabled={disabled || waiting} onClick={focus}><span className={styles.focusHint}>{lens.canPoint ? "글씨를 눌러 초점" : "글씨를 눌러 확대 보기"}</span>
      {point && !disabled && <span className={styles.imageBounds} aria-hidden="true"><i className={styles.focusRing} style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }} /></span>}
    </button>
    {point && !disabled && <canvas ref={loupe} width={256} height={160} aria-label="누른 곳의 실시간 확대 보기" className={styles.loupe} />}
    <div className={styles.lensTools}>
      {lens.hasTorch && <button type="button" aria-label="손전등" aria-pressed={torch} disabled={disabled || waiting}
        onClick={() => void change({ torch: !torch }, () => setTorch(!torch), "손전등을 전환하지 못했어요. 기기 카메라를 이용해 주세요.")}>손전등 {torch ? "끄기" : "켜기"}</button>}
    </div>
    {lens.levels.length > 1 && <div className={styles.zoom} role="group" aria-label="카메라 배율">
      {lens.levels.map(level => <button key={level} type="button" aria-label={level + "배 줌"} aria-pressed={zoom !== undefined && Math.abs(zoom - level) < 0.01}
        disabled={disabled || waiting} onClick={() => void change({ zoom: level }, () => setZoom(level), "이 카메라에서는 배율을 바꾸지 못했어요.")}>{level}×</button>)}
    </div>}
    {message && <span className={styles.lensMessage} role="status">{message}</span>}
  </>;
}
