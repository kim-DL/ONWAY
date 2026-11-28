/* eslint-disable @next/next/no-img-element -- Camera photos are private blobs in this offline HTML page. */
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { InventoryScanCamera } from "@/features/inventory/scan/camera";
import { primeScanSound } from "@/features/inventory/scan/audio-gesture";
import { FocusComparison } from "./comparison";
import "./style.css";

function PhotoView({ source, fallback }: { source: Blob; fallback: File }) {
  const [failed, setFailed] = useState<Blob>();
  const display = failed === source ? fallback : source;
  const image = useRef<HTMLImageElement>(null);
  const download = useRef<HTMLAnchorElement>(null);
  const [size, setSize] = useState<{ file: Blob; text: string }>();
  useEffect(() => {
    const url = URL.createObjectURL(display);
    if (image.current) image.current.src = url;
    if (download.current) download.current.href = url;
    return () => URL.revokeObjectURL(url);
  }, [display]);
  const extension = display.type === "image/jpeg" ? "jpg" : display.type.split("/")[1] || "jpg";
  return <section><h2>촬영한 화면</h2>
    <img ref={image} alt="촬영한 제품" onError={() => setFailed(source)}
      onLoad={event => setSize({ file: display, text: event.currentTarget.naturalWidth + " × " + event.currentTarget.naturalHeight })} />
    <p>{size?.file === display ? size.text : ""}</p><a ref={download} download={"급식길-확인사진." + extension}>이 사진 저장</a></section>;
}

function FieldCheck() {
  const [camera, open] = useState(false);
  const [compare, setCompare] = useState(false);
  const [photo, setPhoto] = useState<{ source: Blob; fallback: File } | null>(null);
  const [code, setCode] = useState("");
  function keep(file: File, digits?: string, original?: Blob) {
    setPhoto({ source: original ?? file, fallback: file }); setCode(digits ?? "");
  }
  return <main className="field-check">{compare ? <FocusComparison onClose={() => setCompare(false)} /> : <>
    <h1>제품 스캔 카메라 확인</h1>
    <p>같은 포장을 급식길과 휴대전화 카메라로 비춰 보세요. 사진과 바코드는 이 기기에서만 처리해요.</p>
    <div className="field-actions">
      <button type="button" className="launch" onClick={() => { setPhoto(null); setCode(""); setCompare(true); }}>같은 글씨 초점 비교</button>
      <button type="button" onClick={() => { primeScanSound(); open(true); }}>{photo || code ? "다시 비추기" : "카메라 열기"}</button>
    </div>
    {photo && <PhotoView {...photo} />}
    {code && <p>읽은 바코드 {code}</p>}
    {camera && <InventoryScanCamera localOnly onLiveRead={async (file, digits, original) => {
      keep(file, digits, original);
      return digits ? "읽은 바코드 " + digits : "화면을 포착했어요. 읽을 수 있는 바코드가 없어요.";
    }} onClose={() => open(false)} onCode={value => { setPhoto(null); setCode(value); open(false); }}
      onCapture={(file, digits, original) => { keep(file, digits, original); open(false); }} />}
  </>}</main>;
}

createRoot(document.getElementById("root")!).render(<FieldCheck />);
