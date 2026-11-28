import type { CameraPoint } from "./capture-focus";

export type LensSettings = { focusMode?: string; pointsOfInterest?: CameraPoint[]; torch?: boolean; zoom?: number };
type Capabilities = { torch?: boolean | boolean[]; focusMode?: string[]; zoom?: { min: number; max: number; step?: number } };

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
