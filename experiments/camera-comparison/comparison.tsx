import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { InventoryScanCamera } from "@/features/inventory/scan/camera";
import { primeScanSound } from "@/features/inventory/scan/audio-gesture";
import { fitFrame } from "@/features/inventory/scan/camera-frame";
import { lensReport } from "@/features/inventory/scan/lens-details";
import { photoPreparationErrorMessage, readCustomerPhotoSource, validateCustomerPhotoFile } from "@/features/customers/customer-photo-preparation";
import { centre, cropHeight, cropWidth, drawCrop, openDeviceShot, type Point, type Shot } from "./pixels";

type Source = "web" | "device";
type Shots = Partial<Record<Source, Shot>>;
const names = { web: "급식길 미리보기", device: "휴대전화 사진" };
const sources: Source[] = ["web", "device"];

function Overview({ shot, source, onPoint }: { shot: Shot; source: Source; onPoint: (p: Point) => void }) {
  const surface = useRef<HTMLCanvasElement>(null);
  const size = fitFrame(shot.width, shot.height, 720);
  useEffect(() => {
    surface.current?.getContext("2d")?.drawImage(shot.image, 0, 0, size.width, size.height);
  }, [shot.image, size.width, size.height]);
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return <button type="button" className="comparison-overview" aria-label={names[source] + "에서 비교할 글씨 선택, 방향키로 이동"}
    onClick={event => {
      if (!event.detail) return;
      const rect = surface.current!.getBoundingClientRect();
      onPoint({ x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) });
    }} onKeyDown={event => {
      const delta: Record<string, Point> = { ArrowLeft: { x: -.02, y: 0 }, ArrowRight: { x: .02, y: 0 },
        ArrowUp: { x: 0, y: -.02 }, ArrowDown: { x: 0, y: .02 } };
      const move = delta[event.key];
      if (!move) return;
      event.preventDefault(); onPoint({ x: clamp(shot.point.x + move.x), y: clamp(shot.point.y + move.y) });
    }}>
    <canvas ref={surface} width={size.width} height={size.height} />
    <span aria-hidden="true" style={{ left: shot.point.x * 100 + "%", top: shot.point.y * 100 + "%" }} />
  </button>;
}

function Detail({ shot, source }: { shot: Shot; source: Source }) {
  const element = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = element.current?.getContext("2d");
    if (context) drawCrop(context, shot);
  }, [shot]);
  return <figure className="comparison-detail"><figcaption><strong>{names[source]}</strong> {shot.width} × {shot.height}</figcaption>
    <canvas ref={element} width={cropWidth} height={cropHeight} role="img" aria-label={names[source] + "의 선택한 원본 글씨"} /></figure>;
}

function PairDownload({ web, device }: { web: Shot; device: Shot }) {
  const [download, setDownload] = useState<{ web: Shot; device: Shot; url: string }>();
  useEffect(() => {
    const sheet = document.createElement("canvas");
    sheet.width = cropWidth + 32; sheet.height = 2 * (cropHeight + 42) + 12;
    const context = sheet.getContext("2d");
    if (!context) return;
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, sheet.width, sheet.height);
    [web, device].forEach((shot, index) => {
      const y = 12 + index * (cropHeight + 42);
      context.font = "14px sans-serif"; context.fillStyle = "#20374b";
      context.fillText((index ? names.device : names.web) + " · " + shot.width + " × " + shot.height, 16, y + 17);
      drawCrop(context, shot, 16, y + 25);
    });
    let active = true, local = "";
    sheet.toBlob(blob => {
      if (active && blob) { local = URL.createObjectURL(blob); setDownload({ web, device, url: local }); }
    }, "image/png");
    return () => { active = false; if (local) URL.revokeObjectURL(local); };
  }, [web, device]);
  return download?.web === web && download.device === device ? <a className="comparison-link" href={download.url} download="급식길-같은글씨-초점비교.png">글씨 두 부분만 사진으로 저장</a> : null;
}

export function FocusComparison({ onClose }: { onClose: () => void }) {
  const [shots, setShots] = useState<Shots>({});
  const [source, setSource] = useState<Source>("web");
  const [camera, setCamera] = useState(false);
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState("");
  const [answer, setAnswer] = useState("");
  const [manualCopy, setManualCopy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => { job.current?.abort(); job.current = null; }, []);
  const current = shots[source];

  function keep(key: Source, shot: Shot) {
    setShots(previous => ({ ...previous, [key]: shot })); setSource(key);
    setAnswer(""); setManualCopy(false); setMessage(""); setCamera(false);
  }
  function keepPreview(frame: HTMLCanvasElement, track: MediaStreamTrack, count: number) {
    const size = frame.width + " × " + frame.height;
    let lens = "영상 " + size;
    try { lens = lensReport(track, count, size); } catch { /* Report the frame size if camera details are unavailable. */ }
    keep("web", { image: frame, width: frame.width, height: frame.height, point: centre, lens: names.web + " · " + lens });
  }
  async function devicePhoto(file: File, original?: Blob) {
    job.current?.abort();
    const controller = new AbortController(); job.current = controller;
    setReading(true); setMessage("");
    try {
      const error = validateCustomerPhotoFile(file);
      if (error) throw new Error(error);
      const owned = original ?? await readCustomerPhotoSource(file, controller.signal);
      const shot = await openDeviceShot(owned);
      if (!controller.signal.aborted) keep("device", shot);
    } catch (cause) {
      if (!controller.signal.aborted) setMessage(photoPreparationErrorMessage(cause) ?? (cause instanceof Error ? cause.message : "사진을 다시 선택해 주세요."));
    } finally {
      if (job.current === controller) { job.current = null; setReading(false); }
    }
  }
  async function selectDevicePhoto(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget, file = input.files?.[0];
    if (!file) return;
    await devicePhoto(file);
    if (input.files?.[0] === file) input.value = "";
  }
  function setPoint(point: Point) {
    if (!current) return;
    setShots(previous => ({ ...previous, [source]: { ...current, point } }));
    setAnswer(""); setManualCopy(false); setMessage("");
  }
  const report = ["급식길 같은 글씨 초점 비교", shots.web?.lens,
    shots.device && "휴대전화 사진 " + shots.device.width + " × " + shots.device.height, answer && "읽힌 쪽 " + answer].filter(Boolean).join("\n");
  async function copyResult() {
    try { await navigator.clipboard.writeText(report); setMessage("비교 결과를 복사했어요."); }
    catch { setManualCopy(true); setMessage("아래 결과를 길게 눌러 복사해 주세요."); }
  }
  return <section className="focus-comparison">
    <button type="button" className="comparison-back" onClick={onClose}>카메라 확인으로 돌아가기</button>
    <h1>같은 글씨 초점 비교</h1>
    <p>포장을 같은 거리와 조명에 두고 ‘내용량’처럼 작은 글씨를 두 카메라로 찍어 보세요. 사진은 휴대전화 안에서 비교해요. 이 화면을 닫으면 비교 기록이 지워져요.</p>
    <div className="comparison-actions">
      <button type="button" disabled={reading} onClick={() => { primeScanSound(); setCamera(true); }}>
        {shots.web ? "급식길 화면 다시 포착" : "급식길 화면 포착"}</button>
      <button type="button" disabled={reading} onClick={() => picker.current?.click()}>
        {shots.device ? "기본 카메라로 다시 촬영" : "기본 카메라로 촬영"}</button>
    </div>
    <input ref={picker} type="file" accept="image/*" capture="environment" hidden onChange={event => void selectDevicePhoto(event)} />
    {reading && <p role="status">휴대전화 사진 여는 중…</p>}
    {current && <section className="comparison-selection">
      <h2>같은 글씨 선택</h2>
      <p>각 사진에서 같은 글씨를 누르면 아래에 원본의 같은 크기 영역이 표시돼요.</p>
      <div className="comparison-tabs" role="group" aria-label="글씨를 선택할 사진">
        {sources.map(key => <button type="button" key={key} disabled={!shots[key]} aria-pressed={source === key}
          onClick={() => setSource(key)}>{names[key]}</button>)}</div>
      <Overview shot={current} source={source} onPoint={setPoint} />
      <div className="comparison-pair">
        {sources.map(key => shots[key] && <Detail key={key} source={key} shot={shots[key]} />)}
      </div>
    </section>}
    {shots.web?.lens && <details><summary>급식길 카메라 촬영 정보</summary><pre>{shots.web.lens}</pre></details>}
    {shots.web && shots.device && <>
      <label className="comparison-answer">어느 사진에서 글씨가 읽히나요?
        <select value={answer} onChange={event => { setAnswer(event.target.value); setManualCopy(false); setMessage(""); }}>
          <option value="">선택해 주세요</option><option>둘 다 읽힘</option><option>휴대전화 사진만 읽힘</option>
          <option>급식길 미리보기만 읽힘</option><option>둘 다 흐림</option></select>
      </label>
      <div className="comparison-share"><PairDownload web={shots.web} device={shots.device} />
        <button type="button" onClick={() => void copyResult()}>비교 결과 복사</button></div>
      {manualCopy && <pre>{report}</pre>}
    </>}
    {message && <p role="status">{message}</p>}
    {camera && <InventoryScanCamera localOnly hint="같은 글씨가 보일 때 촬영하거나 화면 멈춤을 눌러주세요."
      onPreviewFrame={keepPreview}
      onCapture={(file, _code, original) => { setCamera(false); void devicePhoto(file, original); }}
      onCode={() => { setCamera(false); setMessage("비교할 글씨가 보이는 화면을 촬영해 주세요."); }}
      onClose={() => setCamera(false)} />}
  </section>;
}
