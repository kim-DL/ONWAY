"use client";

import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { Icon } from "@/components/ui/icon";
import { canonicalGtin } from "@/domain/inventory-gtin";
import { readCustomerPhotoSource, validateCustomerPhotoFile } from "@/features/customers/customer-photo-preparation";
import { detectFrameGtin } from "./camera-decoder";
import { ScanFeedback } from "./camera-feedback";
import { readScanMuted, writeScanMuted } from "./audio-gesture";
import { captureLabelFrame, captureVideoFrame, encodeScanFrame, fitFrame, frameArea, frameFromFile, sampleAim, type AimSample, type AimState, type PhotoRegion } from "./camera-frame";
import { ScanShutter } from "./scan-shutter";
import { useCameraStream } from "./camera-stream";
import styles from "./camera.module.css";

let preferLivePreview = true;
const LiveRead = lazy(() => import("./live-read"));
const CameraOptions = lazy(() => import("./camera-options"));
const CameraPermissionHelp = lazy(() => import("./camera-permission-help"));
const FrozenPreview = lazy(() => import("./frozen-preview"));
const CameraLensControls = lazy(() => import("./camera-lens"));

interface CameraProps {
  onCapture: (source: File, barcode?: string, original?: Blob) => void;
  onLiveRead?: import("./live-read").ReadLivePhoto;
  localOnly?: boolean;
  onPreviewFrame?: (frame: HTMLCanvasElement, track: MediaStreamTrack, cameraCount: number) => void;
  nextFaceHint?: string | undefined;
  confirmation?: import("./live-read").FaceConfirmation | undefined;
  onCode: (code: string) => void;
  onClose: () => void;
  hint?: string;
}
const aimText: Record<AimState, string> = {
  searching: "작은 글씨가 흐리면 조금 물러나세요",
  moving: "잠시 멈춰서 글씨를 맞춰주세요",
  steady: "탭해서 촬영 · 길게 눌러 포착",
  dark: "글씨가 잘 보이도록 빛을 비춰주세요",
  glare: "빛이 반사되면 각도를 조금 바꿔주세요",
};

export function InventoryScanCamera({ onCapture, onLiveRead, onPreviewFrame, localOnly = false, nextFaceHint, confirmation, onCode, onClose, hint }: CameraProps) {
  const video = useRef<HTMLVideoElement>(null);
  const focusTarget = useRef({ x: .5, y: .5 });
  const still = useRef<HTMLCanvasElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const nativeCamera = useRef<HTMLInputElement>(null);
  const numberInput = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [feedback] = useState(() => new ScanFeedback());
  const [muted, setMuted] = useState(readScanMuted);
  const [aim, setAim] = useState<AimState>("searching");
  const [resolution, setResolution] = useState("");
  const [showEdges, setShowEdges] = useState(false);
  const [area, setArea] = useState<PhotoRegion | null>(null);
  const [selection, setSelection] = useState<PhotoRegion | null>(null);
  const matchRef = useRef<((video: HTMLVideoElement) => PhotoRegion | null) | null>(null);
  const [draggingArea, setDraggingArea] = useState(false);
  const [frozen, setFrozen] = useState<{ frame: HTMLCanvasElement; checkTarget?: boolean } | null>(null);
  const [work, setWork] = useState<"idle" | "openingFile" | "captured">("idle");
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [livePhase, setLivePhase] = useState<import("./live-read").LivePhase>("idle");
  const [code, setCode] = useState("");
  const [invalidCode, setInvalidCode] = useState(false);
  const codeId = useId();
  const suspend = useCallback(() => {
    operation.current?.abort();
    operation.current = null;
    feedback.release();
    setWork("idle");
    setAim("searching");
    setResolution(""); setArea(null); setSelection(null); setDraggingArea(false);
    focusTarget.current = { x: .5, y: .5 };
    setFrozen(null);
  }, [feedback]);
  const [startLive] = useState(() => !!onPreviewFrame || preferLivePreview);
  const [showLive, setShowLive] = useState(startLive);
  const stream = useCameraStream(video, suspend, startLive);
  const live = stream.status.kind === "ready";
  const occupied = work !== "idle" || !!frozen;
  const lensBusy = occupied || livePhase === "reading";
  const guidePaused = lensBusy || livePhase === "done";
  const busy = guidePaused || livePhase === "aiming" || draggingArea;

  useEffect(() => {
    if (!readScanMuted()) feedback.unlock();
    return () => { operation.current?.abort(); feedback.release(); };
  }, [feedback]);
  useEffect(() => {
    if (manual) numberInput.current?.focus();
  }, [manual]);
  const aimArea = useEffectEvent(() => area);
  useEffect(() => {
    if (!live || guidePaused || manual) return;
    if (!muted) { feedback.unlock(); feedback.ready(); }
    const sample = document.createElement("canvas");
    sample.width = 48;
    sample.height = 32;
    const context = sample.getContext("2d", { willReadFrequently: true, alpha: false });
    if (!context) return;
    let previous: AimSample | undefined;
    const interval = window.setInterval(() => {
      const camera = video.current;
      if (!camera?.videoWidth || camera.readyState < 2 || document.hidden) return;
      try {
        const w = camera.videoWidth;
        const h = camera.videoHeight;
        const [x, y, width, height] = frameArea(w, h, aimArea() ?? { left: .18, top: .25, width: .64, height: .5 });
        context.drawImage(camera, x, y, width, height, 0, 0, sample.width, sample.height);
        const reading = sampleAim(context.getImageData(0, 0, sample.width, sample.height).data, sample.width, previous);
        camera.parentElement?.style.setProperty("--aim-strength", reading.aimStrength.toFixed(2));
        camera.parentElement?.style.setProperty("--guide-position", `${reading.focusX - 50}% ${reading.focusY - 50}%`);
        if (!muted && reading.state !== "steady" && !operation.current) feedback.pulse(reading.aimStrength);
        if (reading.state !== previous?.state) {
          setAim(reading.state);
          if (reading.state === "steady" && !muted) feedback.settled();
        }
        previous = reading;
      } catch { /* Some cameras suppress sampling during a display or orientation change. */ }
    }, 220);
    return () => window.clearInterval(interval);
  }, [live, guidePaused, manual, muted, feedback]);

  function unlockSound() { if (!muted) feedback.unlock(); }
  function toggleSound() {
    const next = !muted;
    setMuted(next);
    writeScanMuted(next);
    if (next) feedback.release();
    else { feedback.unlock(); feedback.ready(); }
  }
  function close() {
    suspend();
    stream.stop.current();
    onClose();
  }
  function begin() {
    if (operation.current) return;
    const task = new AbortController();
    operation.current = task;
    setError("");
    setManual(false);
    setWork("openingFile");
    return task;
  }
  function failed(task: AbortController, cause: unknown) {
    if (task.signal.aborted || operation.current !== task) return;
    operation.current = null;
    setWork("idle");
    setError(cause instanceof Error ? cause.message : "사진을 준비하지 못했어요. 다시 촬영해주세요.");
  }
  function showShutter(frame: HTMLCanvasElement) {
    if (still.current) {
      const fitted = fitFrame(frame.width, frame.height, 900);
      still.current.width = fitted.width;
      still.current.height = fitted.height;
      still.current.getContext("2d")?.drawImage(frame, 0, 0, fitted.width, fitted.height);
    }
    setWork("captured");
    if (!muted) feedback.captured();
  }
  async function acceptFrame(frame: HTMLCanvasElement, task: AbortController, original?: Blob, shown = false) {
    if (task.signal.aborted) return;
    if (!shown) showShutter(frame);
    const photo = await encodeScanFrame(frame);
    if (task.signal.aborted) return;
    const digits = await detectFrameGtin(frame, task.signal);
    if (task.signal.aborted || operation.current !== task) return;
    feedback.finishCapture();
    onCapture(photo.file, digits, original ?? photo.original);
    if (task.signal.aborted || operation.current !== task) return;
    operation.current = null;
    setWork("idle");
  }
  function followArea(box: PhotoRegion) {
    focusTarget.current = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    setArea(box);
  }
  function selectArea(box: PhotoRegion | null) { setSelection(box); setArea(box); }
  function toggleArea() {
    const point = focusTarget.current;
    if (area) { selectArea(null); focusTarget.current = { x: .5, y: .5 }; return; }
    const box = { left: Math.max(0, Math.min(.44, point.x - .28)), top: Math.max(0, Math.min(.30, point.y - .35)), width: .56, height: .70 };
    setSelection(box); followArea(box);
  }
  function openGallery(allFiles = false) {
    const input = album.current;
    if (!input) return;
    if (allFiles) input.removeAttribute("accept");
    else input.accept = "image/*";
    input.click();
  }
  function openExternal(chooseApp: boolean) {
    preferLivePreview = false;
    stream.pause.current();
    setShowLive(false);
    if (chooseApp) openGallery(true);
    else nativeCamera.current?.click();
  }
  const openNative = () => openExternal(false);
  const canChooseSource = !localOnly && typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  const chooseSource = () => openExternal(true);
  function openLive() {
    preferLivePreview = true;
    setShowLive(true);
    stream.start.current();
  }
  function freeze() {
    const camera = video.current;
    if (!camera?.videoWidth || camera.readyState < 2 || busy) return;
    try {
      if (onPreviewFrame && stream.status.kind === "ready") {
        onPreviewFrame(captureVideoFrame(camera), stream.status.track, stream.status.choices.length);
      } else setFrozen({ frame: captureVideoFrame(camera, area && (matchRef.current?.(camera) ?? area)) });
    }
    catch { setError("화면을 멈추지 못했어요. 다시 눌러 주세요."); }
  }
  function readFrozen() {
    if (!frozen) return;
    const task = begin();
    if (!task) return;
    setFrozen(null);
    void acceptFrame(frozen.frame, task).catch(cause => failed(task, cause));
  }
  async function takePhoto() {
    const camera = video.current;
    if (stream.status.kind !== "ready" || !camera?.videoWidth || camera.readyState < 2) { setError("카메라 화면이 보이면 다시 촬영해주세요."); return; }
    if (onPreviewFrame) { freeze(); return; }
    const task = begin();
    if (!task) return;
    try {
      if (area) {
        const matched = matchRef.current?.(camera);
        const frame = captureVideoFrame(camera, matched ?? area);
        if (matched) await acceptFrame(frame, task);
        else {
          operation.current = null; setWork("idle");
          setFrozen({ frame, checkTarget: true });
        }
        return;
      }
      const { frame, original } = await captureLabelFrame(camera, stream.status.track, task.signal, focusTarget.current, showShutter);
      await acceptFrame(frame, task, original, true);
    }
    catch (cause) { failed(task, cause); }
  }
  async function selectPhoto(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const task = begin();
    if (!task) return;
    try {
      const message = validateCustomerPhotoFile(file);
      if (message) throw new Error(message);
      // Keep the native picker value until the provider's bytes have been copied.
      const source = await readCustomerPhotoSource(file, task.signal).catch(() => {
        throw new Error("사진 원본을 읽지 못했어요. 기기에 내려받은 사진을 다시 선택해주세요.");
      });
      const frame = await frameFromFile(source, task.signal);
      await acceptFrame(frame, task, source);
    } catch (cause) { failed(task, cause); }
    finally { if (input.files?.[0] === file) input.value = ""; }
  }
  function submitCode() {
    const digits = code.trim().replace(/[\s-]/g, "");
    if (!canonicalGtin(digits)) { setInvalidCode(true); numberInput.current?.focus(); return; }
    onCode(digits);
  }
  const statusText = "message" in stream.status ? stream.status.message
    : stream.status.kind === "paused" ? "카메라가 잠시 꺼졌어요."
    : "카메라를 여는 중이에요";
  function showResolution(event: SyntheticEvent<HTMLVideoElement>) {
    const media = event.currentTarget;
    if (!media.videoWidth || !media.videoHeight) return;
    const ratio = media.videoWidth / media.videoHeight;
    // Selection coordinates are relative to the contained video and stay inside it after rotation.
    media.parentElement?.style.setProperty("--camera-ratio", String(ratio));
    const settings = (media.srcObject as MediaStream | null)?.getVideoTracks()[0]?.getSettings?.();
    setResolution(`${settings?.width || media.videoWidth} × ${settings?.height || media.videoHeight}`);
  }
  const captured = work === "captured";
  const numberButton = <button type="button" className={live ? styles.nativeHelp : styles.sideAction} disabled={busy}
    aria-expanded={manual} aria-controls={codeId} onClick={() => { setManual(!manual); setInvalidCode(false); }}>
    {!live && <BarcodeGlyph />}<span>번호 입력</span></button>;
  return (
    <BottomSheet open title="제품 스캔" onClose={close}>
      <div className={styles.scanner} data-show-live={showLive} onPointerDownCapture={unlockSound} onClickCapture={unlockSound} onKeyDownCapture={unlockSound}>
        {!showLive && <p className={styles.hint}>{hint || "포장이나 박스에서 제품명이 보이는 면을 비춰주세요."}</p>}
        <div className={styles.viewer} hidden={!showLive && !captured} data-live={live || captured} data-captured={captured} data-aim={aim}>
          <video ref={video} autoPlay muted playsInline aria-hidden="true" className={styles.video} onLoadedMetadata={showResolution} onResize={showResolution} />
          <canvas ref={still} aria-hidden="true" className={styles.still} />
          {stream.status.kind === "ready" && <Suspense fallback={null}><CameraLensControls key={stream.status.track.id} track={stream.status.track} video={video} focusTarget={focusTarget} showEdges={showEdges} area={occupied ? null : area} onArea={selectArea} onAreaDrag={setDraggingArea} areaLocked={livePhase === "aiming" || (livePhase === "done" && !nextFaceHint)} disabled={lensBusy} onNative={livePhase === "done" ? undefined : openNative} /></Suspense>}
          <button type="button" className={styles.sound} aria-label="효과음" aria-pressed={!muted} onClick={toggleSound}>
            <SoundGlyph muted={muted} />효과음 {muted ? "꺼짐" : "켜짐"}
          </button>
          {live && !busy && <button type="button" className={styles.sound + " " + styles.freeze} aria-label="지금 화면 멈춰 보기" onClick={freeze}>화면 멈춤</button>}
          {live && !captured && !area ? <div className={styles.guide} aria-hidden="true"><i /><i /><i /><i /></div> : null}
          {!live && !captured ? <div className={styles.fallback}>
            <Icon name="camera" size={32} /><span role="status">{statusText}</span>
            {stream.status.kind !== "opening" ? <button type="button" disabled={busy} onClick={() => stream.start.current()}>카메라 다시 열기</button> : null}
          </div> : null}
          {live && !busy && !area ? <p className={styles.aim}>{aimText[aim]}</p> : null}
          {work !== "idle" ? <p className={styles.acquired} role="status">{captured ? "촬영했어요 · 사진 확인 중" : "사진 여는 중"}</p> : null}
        </div>
        {!showLive && !busy && <p className={styles.hint}>휴대폰 기본 카메라에서 글씨에 초점을 맞춰 찍어주세요.</p>}
        {live && onLiveRead && !occupied && !manual && <Suspense fallback={null}><LiveRead video={video} target={focusTarget} submit={onLiveRead}
          localOnly={localOnly} area={selection} onFollow={followArea} matchRef={matchRef} toggleArea={toggleArea} adjusting={draggingArea} nextFaceHint={nextFaceHint} confirmation={confirmation} engage={setLivePhase} captured={() => { if (!muted) feedback.captured(); }} review={close} /></Suspense>}
        <div className={styles.controls}>
          <button type="button" className={styles.sideAction} disabled={busy} onClick={() => openGallery()}><Icon name="images" size={22} /><span>앨범</span></button>
          <ScanShutter live={live} disabled={busy} onHold={progress => { if (!muted) feedback.pulse(progress, true); }}
            onCapture={() => { unlockSound(); if (live) void takePhoto(); else openNative(); }} />
          {live ? <button type="button" className={styles.sideAction} aria-label="기본 카메라로 촬영" disabled={guidePaused || draggingArea} onClick={openNative}>
            <Icon name="camera" size={22} /><span>기본 카메라</span></button> : numberButton}
        </div>
        {stream.status.kind === "ready" && <>
          <p className={styles.hint}>{livePhase === "idle" && hint && hint.replace(/[.!?]$/u, "") + ". "}글씨가 흐리면 20~30cm 떨어져 비춰 보세요. 기본 카메라에서도 찍을 수 있어요.</p>
          <Suspense fallback={null}><CameraOptions camera={stream.status} resolution={resolution} edges={showEdges}
            onEdges={setShowEdges} busy={busy} chooseSource={canChooseSource ? chooseSource : undefined} onSwitch={(id, quality) => stream.start.current(id, quality)} /></Suspense>
        </>}
        {live && numberButton}
        {!live && canChooseSource && <button type="button" className={styles.nativeHelp} disabled={busy} onClick={chooseSource}>촬영 앱·파일 선택</button>}
        {!busy && !showLive && <button type="button" className={styles.nativeHelp} onClick={openLive}>급식길 카메라 열기</button>}
        <input ref={album} type="file" accept="image/*" hidden onChange={(event) => { void selectPhoto(event); }} />
        <input ref={nativeCamera} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { void selectPhoto(event); }} />
        {showLive && stream.status.kind === "permission" && <Suspense fallback={null}><CameraPermissionHelp /></Suspense>}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <div id={codeId} hidden={!manual} className={styles.manual}>
          <label htmlFor={codeId + "-input"}>바코드 아래 숫자</label>
          <div><input id={codeId + "-input"} ref={numberInput} type="text" inputMode="numeric" autoComplete="off" maxLength={30} value={code} aria-invalid={invalidCode} aria-describedby={invalidCode ? codeId + "-error" : undefined} onChange={(event) => { setCode(event.target.value); setInvalidCode(false); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); submitCode(); } }} />
            <button type="button" onClick={submitCode}>조회</button></div>
          {invalidCode ? <p id={codeId + "-error"} role="alert" className={styles.error}>바코드 숫자와 마지막 검증 숫자를 확인해주세요.</p> : null}
        </div>
      </div>
      {frozen && <Suspense fallback={<p role="status">멈춘 화면 여는 중…</p>}><FrozenPreview frame={frozen.frame} checkTarget={!!frozen.checkTarget} track={stream.status.kind === "ready" ? stream.status.track : undefined} onClose={() => setFrozen(null)} onRead={readFrozen} /></Suspense>}
    </BottomSheet>
  );
}

function BarcodeGlyph() {
  return <svg width="23" height="22" viewBox="0 0 24 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M2 6V3h3m14 0h3v3M2 16v3h3m14 0h3v-3M6 6v10m3-10v10m4-10v10m2-10v10m3-10v10" /></svg>;
}

function SoundGlyph({ muted }: { muted: boolean }) {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h3l4-4v12l-4-4H3z" />{muted ? <path d="m14 8 4 4m0-4-4 4" /> : <path d="M13 7a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12" />}</svg>;
}
