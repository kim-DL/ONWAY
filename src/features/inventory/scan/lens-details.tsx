import { useState } from "react";
import { cameraOptics, ratioZoom } from "./camera-optics";

const modeNames: Record<string, string> = { manual: "수동", continuous: "연속", "single-shot": "단일", none: "고정" };

export function lensReport(track: MediaStreamTrack, choices: number, resolution: string) {
  const { caps, settings, modes, canPoint } = cameraOptics(track);
  const range = caps.zoom;
  const size = resolution || (settings.width && settings.height ? settings.width + " × " + settings.height : "확인 불가");
  const ratio = ratioZoom(range);
  const zoom = range && range.max > range.min ? (ratio ? `줌 ${range.min}~${range.max}배` : `줌 설정값 ${range.min}~${range.max}`) : "조절 가능한 줌 미제공";
  return [track.label, "영상 " + size, zoom + (settings.zoom !== undefined ? " · 현재 " + settings.zoom + (ratio ? "배" : "") : ""),
    "초점 " + (modes.map(mode => modeNames[mode]).filter(Boolean).join("/") || "모드 미제공")
    + (settings.focusMode && modeNames[settings.focusMode] ? " · 현재 " + modeNames[settings.focusMode] : ""),
    "지점 지정 " + (canPoint ? "요청 가능" : "미제공"), choices > 0 ? "선택 가능한 카메라 " + choices + "개" : "렌즈 목록 미제공"].filter(Boolean).join(" · ");
}

export default function LensDetails({ track, choices, resolution, buttonClass }: {
  track: MediaStreamTrack; choices: number; resolution: string; buttonClass?: string | undefined;
}) {
  const [snapshot, setSnapshot] = useState<{ report: string; notice: string } | null>(null);
  async function copy() {
    const report = lensReport(track, choices, resolution);
    try {
      await navigator.clipboard.writeText(report);
      setSnapshot({ report, notice: "렌즈 정보를 복사했어요." });
    } catch { setSnapshot({ report, notice: "위의 렌즈 정보를 길게 눌러 복사해 주세요." }); }
  }
  return <><p>{snapshot?.report ?? lensReport(track, choices, resolution)}</p><button type="button" className={buttonClass} onClick={() => void copy()}>렌즈 정보 복사</button>
    {snapshot && <span role="status">{snapshot.notice}</span>}</>;
}
