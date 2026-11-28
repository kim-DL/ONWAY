import type { CameraPoint } from "./capture-focus";

export type LensSettings = { focusMode?: string; pointsOfInterest?: CameraPoint[]; torch?: boolean; zoom?: number };
export type ZoomRange = { min: number; max: number; step?: number };
type Capabilities = { torch?: boolean | boolean[]; focusMode?: string[]; zoom?: ZoomRange };

/** Some drivers use hardware units such as 100–400 instead of magnification. */
export function ratioZoom(range: ZoomRange | undefined) {
  return !!range && range.min > 0 && range.min <= 1 && range.max >= 1;
}

/** Use the active track's capabilities for both its controls and the field report. */
export function cameraOptics(track: MediaStreamTrack) {
  let caps: Capabilities = {};
  try { caps = (track.getCapabilities?.() ?? {}) as Capabilities; } catch { /* Some browsers expose only settings. */ }
  const settings = (track.getSettings?.() ?? {}) as MediaTrackSettings & LensSettings;
  const modes = caps.focusMode ?? [];
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() as { pointsOfInterest?: boolean } | undefined;
  const pointMode = modes.includes("single-shot") ? "single-shot" : modes.includes("continuous") ? "continuous" : undefined;
  const canPoint = !!supported?.pointsOfInterest && (!!pointMode || "pointsOfInterest" in settings);
  return { caps, settings, modes, pointMode, canPoint };
}
