import { useEffect, useRef, useState, type RefObject } from "react";

type CameraChoice = { id: string; label: string };
let preferredCamera = "";
let preferredQuality: CameraQuality = "detail";

export async function cameraChoices(media: MediaDevices, track: MediaStreamTrack) {
  const active = track.getSettings?.().deviceId || "";
  const inputs = await media.enumerateDevices();
  return inputs.filter(input => {
    if (input.kind !== "videoinput" || !input.deviceId) return false;
    if (input.deviceId === active) return true;
    if (/front|facetime|user.facing|전면|셀피/i.test(input.label)) return false;
    try {
      const facing = (input as InputDeviceInfo).getCapabilities?.().facingMode;
      return !facing?.includes("user") || facing.includes("environment");
    } catch { return true; }
  }).map((input, index) => ({ id: input.deviceId, label: input.label || `카메라 ${index + 1}` }));
}

export type CameraQuality = "detail" | "fhd";

/** An ideal size may negotiate down successfully. Only a constraint rejection needs a retry. */
export async function openCamera(media: MediaDevices, deviceId: string, quality: CameraQuality, active: () => boolean) {
  const supported = media.getSupportedConstraints?.() as { focusMode?: boolean; zoom?: boolean } | undefined;
  let requestZoom = supported?.zoom === true;
  const sizes = quality === "detail" ? [[3840, 2160], [1920, 1080], []] : [[1920, 1080], []];
  for (const [width, height] of sizes) {
    if (!active()) throw new DOMException("촬영을 닫았어요.", "AbortError");
    const video: MediaTrackConstraints & { focusMode?: { ideal: string } } = { facingMode: { ideal: "environment" } };
    if (deviceId) video.deviceId = { exact: deviceId };
    if (width && height) {
      video.width = { ideal: width };
      video.height = { ideal: height };
      if (supported?.focusMode) video.focusMode = { ideal: "continuous" };
    }
    try {
      if (requestZoom) {
        try { return await media.getUserMedia({ audio: false, video: { ...video, zoom: true } as MediaTrackConstraints }); }
        catch (error) {
          if (!(error instanceof DOMException) || (error.name !== "NotAllowedError" && !(error.name === "OverconstrainedError" && "constraint" in error && error.constraint === "zoom"))) throw error;
          // A browser can grant camera access while withholding the extra zoom permission.
          if (error.name === "NotAllowedError" && (await navigator.permissions?.query({ name: "camera" }).catch(() => null))?.state !== "granted") throw error;
          if (!active()) throw new DOMException("촬영을 닫았어요.", "AbortError");
          requestZoom = false;
        }
      }
      return await media.getUserMedia({ audio: false, video });
    } catch (error) {
      if (!width || !(error instanceof DOMException) || error.name !== "OverconstrainedError" || ("constraint" in error && error.constraint === "deviceId")) throw error;
    }
  }
  throw new Error("카메라를 열 수 없어요.");
}

export type CameraStatus =
  | { kind: "opening" | "paused" }
  | { kind: "ready"; track: MediaStreamTrack; choices: CameraChoice[]; quality: CameraQuality }
  | { kind: "permission" | "unavailable"; message: string };

function cameraErrorStatus(error: unknown): CameraStatus {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return { kind: "permission", message: "촬영하려면 카메라 사용을 허용해주세요." };
  }
  return { kind: "unavailable", message: name === "NotReadableError"
    ? "다른 앱이 카메라를 사용 중이에요. 앱을 닫고 다시 열어주세요."
    : "카메라를 열 수 없어요. 기기 카메라나 앨범을 이용해주세요." };
}

export function useCameraStream(videoRef: RefObject<HTMLVideoElement | null>, onSuspend: () => void, startOnOpen: boolean) {
  const [status, setStatus] = useState<CameraStatus>({ kind: startOnOpen ? "opening" : "paused" });
  const start = useRef<(deviceId?: string, quality?: CameraQuality) => void>(() => {});
  const stop = useRef<() => void>(() => {});
  const pauseStream = useRef<() => void>(() => {});
  useEffect(() => {
    let version = 0;
    let stream: MediaStream | null = null;
    const video = videoRef.current;
    function release() {
      version += 1;
      if (stream) {
        for (const track of stream.getTracks()) { track.onended = null; track.stop(); }
        stream = null;
      }
      if (video) { video.pause(); video.srcObject = null; }
    }
    function pause() {
      release();
      onSuspend();
      setStatus(current => current.kind === "permission" ? current : { kind: "paused" });
    }
    async function open(deviceId = preferredCamera, requestedQuality = preferredQuality) {
      release();
      if (document.hidden) { setStatus({ kind: "paused" }); return; }
      if (!video || !navigator.mediaDevices?.getUserMedia) {
        setStatus({ kind: "unavailable", message: "기기 카메라로 촬영하거나 앨범에서 사진을 선택해주세요." });
        return;
      }
      const requested = version;
      setStatus({ kind: "opening" });
      try {
        const media = navigator.mediaDevices;
        const request = (id: string) => openCamera(media, id, requestedQuality, () => requested === version);
        let camera: MediaStream;
        let selected = deviceId;
        try { camera = await request(selected); }
        catch (error) {
          if (!selected || requested !== version || !(error instanceof DOMException)
            || !["NotFoundError", "OverconstrainedError", "NotReadableError"].includes(error.name)) throw error;
          selected = preferredCamera !== selected ? preferredCamera : "";
          camera = await request(selected);
        }
        if (requested !== version) { camera.getTracks().forEach((track) => track.stop()); return; }
        stream = camera;
        const [track] = camera.getVideoTracks();
        if (!track) throw new Error("영상 트랙이 없어요.");
        track.onended = pause;
        video.srcObject = camera;
        await video.play();
        if (requested !== version) return;
        preferredCamera = selected;
        preferredQuality = requestedQuality;
        setStatus({ kind: "ready", track, quality: requestedQuality, choices: [] });
        if (typeof media.enumerateDevices === "function") {
          void cameraChoices(media, track).then(choices => {
            if (requested === version) setStatus({ kind: "ready", track, quality: requestedQuality, choices });
          }).catch(() => {});
        }
      } catch (error) {
        if (requested !== version) return;
        release();
        setStatus(cameraErrorStatus(error));
      }
    }
    const hide = () => { if (document.hidden) pause(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", pause);
    start.current = (deviceId, nextQuality) => { onSuspend(); void open(deviceId, nextQuality); };
    stop.current = release;
    pauseStream.current = pause;
    if (startOnOpen) void open();
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", pause);
      start.current = () => {};
      stop.current = () => {};
      pauseStream.current = () => {};
      release();
    };
  }, [videoRef, onSuspend, startOnOpen]);
  return { status, start, stop, pause: pauseStream };
}
