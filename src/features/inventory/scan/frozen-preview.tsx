import { useEffect, useRef, useState } from "react";
import { BottomSheet, BottomSheetActions } from "@/components/ui/bottom-sheet";
import { GlassButton } from "@/components/ui/glass-button";
import { forgetPrivateBlobUrl, registerPrivateBlobUrl } from "@/features/auth/private-client-state";
import { cameraOptics, ratioZoom } from "./camera-optics";
import styles from "./frozen-preview.module.css";

export default function FrozenPreview({ frame, track, checkTarget, onRead, onClose }: { frame: HTMLCanvasElement; checkTarget?: boolean; track?: MediaStreamTrack | undefined; onRead: () => void; onClose: () => void }) {
  const optics = track && cameraOptics(track);
  const settings = optics?.settings;
  const focus = settings?.focusMode === "continuous" ? "연속 초점 설정" : settings?.focusMode === "single-shot" ? "단일 초점 설정" : "";
  const zoom = settings?.zoom;
  const cameraInfo = [track?.label, zoom !== undefined && (ratioZoom(optics?.caps.zoom) ? zoom + "×" : "줌 설정값 " + zoom), focus].filter(Boolean).join(" · ");
  const container = useRef<HTMLDivElement>(null);
  const [download, setDownload] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const holder = container.current;
    holder?.replaceChildren(frame);
    let active = true, url = "";
    frame.toBlob(blob => {
      if (!active) return;
      if (!blob) { setFailed(true); return; }
      url = URL.createObjectURL(blob);
      registerPrivateBlobUrl(url);
      setDownload(url);
    }, "image/jpeg", 0.95);
    return () => { active = false; if (url) forgetPrivateBlobUrl(url); holder?.replaceChildren(); };
  }, [frame]);
  return <BottomSheet open title="멈춘 화면 확인" onClose={onClose}>
    <div className={styles.body}>
      <div ref={container} role="img" aria-label="버튼을 누른 순간의 카메라 원본 화면" />
      <p>{frame.width} × {frame.height} · {checkTarget ? "선택한 포장을 찾지 못했어요. 읽으려던 제품인지 확인해 주세요." : "글씨가 보이면 이 화면으로 판독하세요."}</p>
      {cameraInfo && <small>{cameraInfo}</small>}
      {download && <a href={download} download="급식길-촬영화면.jpg">기기에 사진 저장</a>}
      {failed && <span role="status">사진 파일을 준비하지 못했어요. 이 화면으로 판독할 수 있어요.</span>}
    </div>
    <BottomSheetActions><GlassButton onClick={onClose}>다시 비추기</GlassButton><GlassButton variant="primary" onClick={onRead}>이 화면으로 판독</GlassButton></BottomSheetActions>
  </BottomSheet>;
}
