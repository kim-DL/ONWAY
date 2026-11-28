import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { detectFrameGtin } from "./camera-decoder";
import { captureVideoFrame, drawFrame, encodeScanFrame, frameArea, sampleAim, type AimSample, type PhotoRegion } from "./camera-frame";
import type { CameraPoint } from "./capture-focus";
import { useLiveFocus } from "./use-live-focus";
import styles from "./live-read.module.css";

type Locate = ReturnType<typeof import("./package-tracking").trackSelectedPackage>;
type Lock = { box: PhotoRegion; locate?: Locate };

function acquire(video: HTMLVideoElement, box: PhotoRegion): Lock {
  const lock: Lock = { box };
  async function prepare() {
    const frame = drawFrame(video, video.videoWidth, video.videoHeight, 160);
    const { trackSelectedPackage } = await import("./package-tracking");
    lock.locate = trackSelectedPackage(frame, box);
  }
  void prepare().catch(() => { lock.locate = () => null; });
  return lock;
}

const lostHint = "선택한 포장을 찾지 못했어요. 다시 비추거나 범위를 맞춰 주세요.";

export type ReadLivePhoto = (file: File, code?: string, original?: Blob) => Promise<string>;

export type FaceConfirmation = { before: string; after: string; resolve: (sameProduct: boolean) => string };
export type LivePhase = "idle" | "aiming" | "reading" | "done";
export default function LiveRead({ video, target, submit, localOnly, area, onFollow, matchRef, toggleArea, adjusting, nextFaceHint, confirmation, engage, captured, review }: {
  video: RefObject<HTMLVideoElement | null>; target: RefObject<CameraPoint>; submit: ReadLivePhoto;
  localOnly: boolean; area?: PhotoRegion | null; onFollow: (box: PhotoRegion) => void; matchRef: RefObject<Locate | null>; toggleArea?: () => void; adjusting?: boolean; nextFaceHint?: string | undefined; confirmation?: FaceConfirmation | undefined; engage: (value: LivePhase) => void; captured: () => void; review: () => void;
}) {
  const sampling = useLiveFocus();
  const [phase, setPhase] = useState<LivePhase>("idle");
  const [message, setMessage] = useState("");
  const [stillWaiting, setStillWaiting] = useState(false);
  const [lost, setLost] = useState(false);
  const tracking = useRef<Lock | null>(null);
  const scoped = !!area;
  useEffect(() => {
    const feed = video.current;
    tracking.current = area && feed ? acquire(feed, area) : null;
    matchRef.current = area ? frame => tracking.current?.locate?.(frame) ?? null : null;
    return () => { tracking.current = null; matchRef.current = null; };
  }, [area, video, matchRef]);
  const locate = useEffectEvent((feed: HTMLVideoElement) => {
    const lock = tracking.current;
    if (!lock?.locate) return null;
    const next = lock.locate(feed);
    setLost(!next);
    if (next && next !== lock.box) { lock.box = next; onFollow(next); }
    return next;
  });
  useEffect(() => {
    const viewer = video.current?.parentElement;
    if (scoped && lost) viewer?.style.setProperty("--target-border", "2px dashed #ffcb80");
    return () => { viewer?.style.removeProperty("--target-border"); };
  }, [video, scoped, lost]);
  useEffect(() => {
    if (!scoped || phase !== "idle" || adjusting) return;
    const fresh = sampling.newVideoFrame();
    const timer = setInterval(() => {
      const feed = video.current;
      if (feed?.videoWidth && feed.readyState >= 2 && !feed.paused && !document.hidden && fresh(feed)) {
        try { locate(feed); } catch { /* A lens switch may invalidate this frame. */ }
      }
    }, 170);
    return () => clearInterval(timer);
  }, [scoped, phase, adjusting, video, sampling]);
  const current = useRef<AbortController | null>(null);
  const faces = useRef<Uint8ClampedArray[]>([]);
  const discarded = useRef<Uint8ClampedArray | undefined>(undefined);
  const [sameFace, setSameFace] = useState(false);
  const read = useEffectEvent(async (source: HTMLVideoElement, task: AbortController, box?: PhotoRegion) => {
    try {
      // Keep the preview moving. Only this frame, selected while the product was steady, is read.
      const frame = captureVideoFrame(source, box);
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
    const fresh = sampling.newVideoFrame();
    let box = tracking.current?.box;
    let previous: AimSample | undefined, sharpFrames = 0, picked = false, lastWidth = 0;
    const waitingHint = window.setTimeout(() => setStillWaiting(true), 4500);
    const timer = window.setInterval(() => {
      const feed = video.current;
      if (picked || task.signal.aborted || !feed?.videoWidth || feed.readyState < 2 || feed.paused || document.hidden || !fresh(feed)) return;
      if (feed.videoWidth !== lastWidth) { previous = undefined; sharpFrames = 0; lastWidth = feed.videoWidth; }
      try {
        if (scoped) {
          const next = locate(feed);
          if (!next) { sharpFrames = 0; previous = undefined; return; }
          if (next !== box) { box = next; sharpFrames = 0; previous = undefined; }
        }
        const { region, patch, quality } = sampling.sampleLiveLabel(context, feed, target.current, box);
        if (previous && previous.pixels.length !== patch.width * patch.height) { previous = undefined; sharpFrames = 0; }
        previous = sampleAim(patch.data, patch.width, previous);
        sharpFrames = previous.state === "steady" && quality === "clear" ? sharpFrames + 1 : 0;
        if (sharpFrames < 2) { if (previous.state !== "steady") setSameFace(false); return; }
        if (compare && !localOnly) {
          compare.drawImage(feed, ...frameArea(feed.videoWidth, feed.videoHeight, box), 0, 0, 24, 24);
          compare.drawImage(feed, ...region, 24, 0, 24, 24);
          const stamp = compare.getImageData(0, 0, 48, 24).data;
          const seen = faces.current.some(face => sampling.sameFaceSample(face, stamp))
            || (discarded.current && sampling.sameFaceSample(discarded.current, stamp));
          if (seen) { setSameFace(true); return; }
          faces.current.push(stamp);
        }
        picked = true; void read(feed, task, box);
      } catch { previous = undefined; sharpFrames = 0; }
    }, 210);
    return () => { clearInterval(timer); clearTimeout(waitingHint); };
  }, [phase, video, target, localOnly, scoped, sampling]);
  function start() {
    if (current.current && !current.current.signal.aborted && phase !== "done") return;
    current.current?.abort();
    const feed = video.current;
    if (area && feed && (phase === "done" || !tracking.current)) tracking.current = acquire(feed, tracking.current?.box ?? area);
    current.current = new AbortController(); setLost(false); setStillWaiting(false); setSameFace(false); engage("aiming"); setPhase("aiming");
  }
  function cancel() {
    current.current?.abort(); current.current = null;
    if (lost && tracking.current && video.current) {
      tracking.current = acquire(video.current, tracking.current.box);
      setLost(false);
    }
    const next = message ? "done" : "idle";
    setPhase(next); engage(next);
  }
  const choose = toggleArea && <button type="button" aria-pressed={!!area} disabled={adjusting} onClick={toggleArea}>한 제품 선택</button>;
  return <div className={styles.panel}>
    {area && (phase === "idle" || phase === "done" && nextFaceHint) && <small role={lost && phase === "idle" ? "status" : undefined}>{lost && phase === "idle" ? lostHint : "읽을 포장을 누르거나 대각선으로 드래그하세요. 테두리가 포장을 따라가요."}</small>}
    {phase === "idle" ? <div className={styles.actions}><button type="button" disabled={adjusting} onClick={start}>{localOnly ? "비추며 바코드 읽기" : "비추며 AI 인식"}</button>{choose}</div> : <>
      <p role="status">{phase === "aiming" ? (lost ? lostHint : sameFace ? "방금 읽은 화면이에요. 포장을 돌려 다른 표시를 비춰 주세요." : stillWaiting ? "아직 선명한 장면을 찾고 있어요. 기본 카메라로도 촬영할 수 있어요." : (message && nextFaceHint) || "제품을 비추고 잠시 멈춰주세요. 선명해지면 한 장을 읽어요.")
        : phase === "reading" ? (localOnly ? "기기에서 바코드를 읽고 있어요…" : "포착했어요. AI가 제품 표시를 읽고 있어요…") : message}</p>
      {phase === "aiming" && <button type="button" onClick={cancel}>{lost ? "범위 다시 맞추기" : "자동 포착 취소"}</button>}
      {phase === "done" && <>
        {confirmation && <div>
          <small>앞서 읽은 값 ‘{confirmation.before}’ · 새로 읽은 값 ‘{confirmation.after}’</small>
          <div className={styles.actions}><button type="button" onClick={() => setMessage(confirmation.resolve(true))}>같은 제품이에요</button>
            <button type="button" onClick={() => { discarded.current = faces.current.pop(); setMessage(confirmation.resolve(false)); }}>이 사진 제외</button></div>
        </div>}
        {nextFaceHint && !localOnly && <small>{nextFaceHint}</small>}
        <div className={styles.actions}><button type="button" onClick={review}>{localOnly ? "촬영 결과 보기" : "등록 초안 확인"}</button>
          {nextFaceHint && !localOnly && <><button type="button" disabled={adjusting} onClick={start}>다른 면 읽기</button>{choose}</>}</div>
      </>}
    </>}
  </div>;
}
