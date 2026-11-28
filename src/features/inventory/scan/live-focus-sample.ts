import { edgeDetail, focusRegion, sampleFocusPatch, type CameraPoint } from "./capture-focus";
import type { PhotoRegion } from "./camera-frame";
export { sameFaceSample } from "./capture-focus";

/** Focus recovery and automatic capture evaluate the same printed detail. */
export function sampleLiveLabel(context: CanvasRenderingContext2D, video: HTMLVideoElement, point: CameraPoint, area?: PhotoRegion | null) {
  const region = focusRegion(video.videoWidth, video.videoHeight, point, Math.min(.6, 320 / video.videoWidth), area);
  const patch = sampleFocusPatch(context, video, region);
  const { contrast, detail } = edgeDetail(patch.data, patch.width, patch.height);
  let quality: "flat" | "soft" | "clear" = contrast <= 3 ? "flat" : detail < .35 ? "soft" : "clear";
  if (quality !== "flat" && region[2] > context.canvas.width) {
    // A thumbnail can lose fine strokes or hide their blur. Only strong native evidence changes its verdict.
    const nativeRegion = focusRegion(video.videoWidth, video.videoHeight, point, context.canvas.width / video.videoWidth, area);
    const native = sampleFocusPatch(context, video, nativeRegion);
    const edges = edgeDetail(native.data, native.width, native.height);
    if (edges.contrast > 7 && edges.detail >= .5) quality = "clear";
    else if (edges.contrast > 3 && edges.detail < .175) quality = "soft";
  }
  // Keep the same field of view for motion and repeat-face detection at both scales.
  return { region, patch, quality };
}

/** On a live stream the playback clock can advance while the camera has stopped supplying frames. */
export function newVideoFrame() {
  let time = -1, frames = -1;
  return (video: HTMLVideoElement) => {
    const nextTime = video.currentTime, count = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    if (time === nextTime || (count > 0 && count === frames)) return false;
    time = nextTime;
    frames = count;
    return true;
  };
}
