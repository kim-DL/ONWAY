import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { detectFrameGtin } from "./camera-decoder";
import { drawFrame, encodeScanFrame, sampleAim, type AimSample } from "./camera-frame";
import { edgeDetail, focusRegion, type CameraPoint } from "./capture-focus";
import styles from "./live-read.module.css";

export type ReadLivePhoto = (file: File, code?: string, original?: Blob) => Promise<string>;

export default function LiveRead({ video, target, submit, localOnly, engage, captured, review }: {
  video: RefObject<HTMLVideoElement | null>; target: RefObject<CameraPoint>; submit: ReadLivePhoto;
  localOnly: boolean; engage: (value: "idle" | "aiming" | "reading") => void; captured: () => void; review: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "aiming" | "reading" | "done">("idle");
  const [message, setMessage] = useState("");
  const [stillWaiting, setStillWaiting] = useState(false);
  const current = useRef<AbortController | null>(null);
  const read = useEffectEvent(async (source: HTMLVideoElement, task: AbortController) => {
    try {
      // Keep the preview moving. Only this frame, selected while the product was steady, is read.
      const frame = drawFrame(source, source.videoWidth, source.videoHeight, Math.max(source.videoWidth, source.videoHeight));
      captured();
      setPhase("reading"); engage("reading");
      const photo = await encodeScanFrame(frame);
      if (task.signal.aborted) return;
      const code = await detectFrameGtin(frame, task.signal);
      if (task.signal.aborted) return;
      const result = await submit(photo.file, code, photo.original);
      if (!task.signal.aborted) { setMessage(result); setPhase("done"); }
    } catch {
      if (!task.signal.aborted) { setMessage("이번 화면을 읽지 못했어요. 촬영 결과에서 다시 확인해 주세요."); setPhase("done"); }
    }
  });
  useEffect(() => () => { current.current?.abort(); engage("idle"); }, [engage]);
  useEffect(() => {
    if (phase !== "aiming") return;
    const task = current.current;
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!context || !task) return;
    const width = 128, height = 96;
    context.canvas.width = width; context.canvas.height = height;
    let previous: AimSample | undefined, sharpFrames = 0, picked = false, lastFrameTime = -1;
    const waitingHint = window.setTimeout(() => setStillWaiting(true), 4500);
    const timer = window.setInterval(() => {
      const feed = video.current;
      if (picked || task.signal.aborted || !feed?.videoWidth || feed.readyState < 2 || feed.paused || document.hidden || feed.currentTime === lastFrameTime) return;
      lastFrameTime = feed.currentTime;
      try {
        const region = focusRegion(feed.videoWidth, feed.videoHeight, target.current, Math.min(.6, 320 / feed.videoWidth));
        context.drawImage(feed, ...region, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        previous = sampleAim(pixels, width, previous);
        const clarity = edgeDetail(pixels, width, height);
        sharpFrames = previous.state === "steady" && clarity.contrast > 3 && clarity.detail >= .35 ? sharpFrames + 1 : 0;
        if (sharpFrames >= 2) { picked = true; void read(feed, task); }
      } catch { previous = undefined; sharpFrames = 0; }
    }, 210);
    return () => { clearInterval(timer); clearTimeout(waitingHint); };
  }, [phase, video, target]);
  function cancel() { current.current?.abort(); current.current = null; setPhase("idle"); engage("idle"); }
  return <div className={styles.panel}>
    {phase === "idle" ? <button type="button" onClick={() => {
      current.current = new AbortController(); setStillWaiting(false); engage("aiming"); setPhase("aiming");
    }}>{localOnly ? "비추며 바코드 읽기" : "비추며 AI 인식"}</button> : <>
      <p role="status">{phase === "aiming" ? (stillWaiting ? "아직 선명한 장면을 찾고 있어요. 기본 카메라로도 촬영할 수 있어요." : "제품을 비추고 잠시 멈춰주세요. 선명해지면 한 장을 읽어요.")
        : phase === "reading" ? (localOnly ? "기기에서 바코드를 읽고 있어요…" : "포착했어요. AI가 제품 표시를 읽고 있어요…") : message}</p>
      {phase === "aiming" && <button type="button" onClick={cancel}>자동 포착 취소</button>}
      {phase === "done" && <button type="button" onClick={review}>{localOnly ? "촬영 결과 보기" : "등록 초안 확인"}</button>}
    </>}
  </div>;
}
