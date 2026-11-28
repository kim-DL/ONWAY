import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { detectFrameGtin } from "./camera-decoder";
import { captureVideoFrame, encodeScanFrame, frameArea, sampleAim, type AimSample, type PhotoRegion } from "./camera-frame";
import { edgeDetail, focusRegion, sameFaceSample, sampleFocusPatch, type CameraPoint } from "./capture-focus";
import styles from "./live-read.module.css";

export type ReadLivePhoto = (file: File, code?: string, original?: Blob) => Promise<string>;

export type FaceConfirmation = { before: string; after: string; resolve: (sameProduct: boolean) => string };
export type LivePhase = "idle" | "aiming" | "reading" | "done";
export default function LiveRead({ video, target, submit, localOnly, area, toggleArea, adjusting, nextFaceHint, confirmation, engage, captured, review }: {
  video: RefObject<HTMLVideoElement | null>; target: RefObject<CameraPoint>; submit: ReadLivePhoto;
  localOnly: boolean; area?: PhotoRegion | null; toggleArea?: () => void; adjusting?: boolean; nextFaceHint?: string | undefined; confirmation?: FaceConfirmation | undefined; engage: (value: LivePhase) => void; captured: () => void; review: () => void;
}) {
  const [phase, setPhase] = useState<LivePhase>("idle");
  const [message, setMessage] = useState("");
  const [stillWaiting, setStillWaiting] = useState(false);
  const current = useRef<AbortController | null>(null);
  const faces = useRef<Uint8ClampedArray[]>([]);
  const [sameFace, setSameFace] = useState(false);
  const read = useEffectEvent(async (source: HTMLVideoElement, task: AbortController) => {
    try {
      // Keep the preview moving. Only this frame, selected while the product was steady, is read.
      const frame = captureVideoFrame(source, area);
      captured();
      setPhase("reading"); engage("reading");
      const photo = await encodeScanFrame(frame);
      if (task.signal.aborted) return;
      const code = await detectFrameGtin(frame, task.signal);
      if (task.signal.aborted) return;
      const result = await submit(photo.file, code, photo.original);
      if (!task.signal.aborted) { setMessage(result); setPhase("done"); engage("done"); }
    } catch {
      if (!task.signal.aborted) { setMessage("이번 화면을 읽지 못했어요. 촬영 결과에서 다시 확인해 주세요."); setPhase("done"); engage("done"); }
    }
  });
  useEffect(() => () => { current.current?.abort(); engage("idle"); }, [engage]);
  useEffect(() => {
    if (phase !== "aiming") return;
    const task = current.current;
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const compare = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!context || !task) return;
    if (compare) { compare.canvas.width = 48; compare.canvas.height = 24; }
    context.canvas.width = 128; context.canvas.height = 96;
    let previous: AimSample | undefined, sharpFrames = 0, picked = false, lastFrameTime = -1, lastWidth = 0;
    const waitingHint = window.setTimeout(() => setStillWaiting(true), 4500);
    const timer = window.setInterval(() => {
      const feed = video.current;
      if (picked || task.signal.aborted || !feed?.videoWidth || feed.readyState < 2 || feed.paused || document.hidden || feed.currentTime === lastFrameTime) return;
      lastFrameTime = feed.currentTime;
      if (feed.videoWidth !== lastWidth) { previous = undefined; sharpFrames = 0; lastWidth = feed.videoWidth; }
      try {
        const region = focusRegion(feed.videoWidth, feed.videoHeight, target.current, Math.min(.6, 320 / feed.videoWidth), area);
        const patch = sampleFocusPatch(context, feed, region);
        if (previous && previous.pixels.length !== patch.width * patch.height) { previous = undefined; sharpFrames = 0; }
        previous = sampleAim(patch.data, patch.width, previous);
        const clarity = edgeDetail(patch.data, patch.width, patch.height);
        sharpFrames = previous.state === "steady" && clarity.contrast > 3 && clarity.detail >= .35 ? sharpFrames + 1 : 0;
        if (sharpFrames < 2) { if (previous.state !== "steady") setSameFace(false); return; }
        if (compare && !localOnly) {
          compare.drawImage(feed, ...frameArea(feed.videoWidth, feed.videoHeight, area), 0, 0, 24, 24);
          compare.drawImage(feed, ...region, 24, 0, 24, 24);
          const stamp = compare.getImageData(0, 0, 48, 24).data;
          if (faces.current.some(face => sameFaceSample(face, stamp))) { setSameFace(true); return; }
          faces.current.push(stamp);
        }
        picked = true; void read(feed, task);
      } catch { previous = undefined; sharpFrames = 0; }
    }, 210);
    return () => { clearInterval(timer); clearTimeout(waitingHint); };
  }, [phase, video, target, localOnly, area]);
  function start() {
    if (current.current && !current.current.signal.aborted && phase !== "done") return;
    current.current?.abort();
    current.current = new AbortController(); setStillWaiting(false); setSameFace(false); engage("aiming"); setPhase("aiming");
  }
  function cancel() {
    current.current?.abort(); current.current = null;
    const next = message ? "done" : "idle";
    setPhase(next); engage(next);
  }
  const choose = toggleArea && <button type="button" aria-pressed={!!area} disabled={adjusting} onClick={toggleArea}>한 제품 선택</button>;
  return <div className={styles.panel}>
    {area && (phase === "idle" || phase === "done" && nextFaceHint) && <small>테두리 안만 읽어요. 제품을 누르거나 대각선으로 드래그해 범위를 맞춰 주세요.</small>}
    {phase === "idle" ? <div className={styles.actions}><button type="button" disabled={adjusting} onClick={start}>{localOnly ? "비추며 바코드 읽기" : "비추며 AI 인식"}</button>{choose}</div> : <>
      <p role="status">{phase === "aiming" ? (sameFace ? "방금 읽은 화면이에요. 포장을 돌려 다른 표시를 비춰 주세요." : stillWaiting ? "아직 선명한 장면을 찾고 있어요. 기본 카메라로도 촬영할 수 있어요." : (message && nextFaceHint) || "제품을 비추고 잠시 멈춰주세요. 선명해지면 한 장을 읽어요.")
        : phase === "reading" ? (localOnly ? "기기에서 바코드를 읽고 있어요…" : "포착했어요. AI가 제품 표시를 읽고 있어요…") : message}</p>
      {phase === "aiming" && <button type="button" onClick={cancel}>자동 포착 취소</button>}
      {phase === "done" && <>
        {confirmation && <div>
          <small>앞서 읽은 값 ‘{confirmation.before}’ · 새로 읽은 값 ‘{confirmation.after}’</small>
          <div className={styles.actions}><button type="button" onClick={() => setMessage(confirmation.resolve(true))}>같은 제품이에요</button>
            <button type="button" onClick={() => setMessage(confirmation.resolve(false))}>이 면의 값 제외</button></div>
        </div>}
        {nextFaceHint && !localOnly && <small>{nextFaceHint}</small>}
        <div className={styles.actions}><button type="button" onClick={review}>{localOnly ? "촬영 결과 보기" : "등록 초안 확인"}</button>
          {nextFaceHint && !localOnly && <><button type="button" disabled={adjusting} onClick={start}>다른 면 읽기</button>{choose}</>}</div>
      </>}
    </>}
  </div>;
}
