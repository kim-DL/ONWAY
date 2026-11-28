import type { LensSettings } from "./camera-optics";

/** Some drivers resolve applyConstraints before the preview reports the requested setting. */
export async function applyLensSettings(track: MediaStreamTrack, current: LensSettings, change: LensSettings) {
  if (track.readyState === "ended") throw new Error("카메라가 꺼졌어요.");
  const next = { ...current, ...change };
  await track.applyConstraints({ advanced: [next as MediaTrackConstraintSet] });

  function confirmed() {
    const actual = track.getSettings?.() as LensSettings | undefined;
    return (change.zoom === undefined || Math.abs((actual?.zoom ?? NaN) - change.zoom) < .01)
      && (change.torch === undefined || actual?.torch === change.torch)
      && (!change.focusMode || !actual?.focusMode || actual.focusMode === change.focusMode);
  }
  for (const delay of [80, 160, 320]) {
    if (confirmed()) return next;
    await new Promise(resolve => setTimeout(resolve, delay));
  }
  return confirmed() ? next : undefined;
}
