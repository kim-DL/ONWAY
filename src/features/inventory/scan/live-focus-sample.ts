import { edgeDetail, focusRegion, sampleFocusPatch, type CameraPoint } from "./capture-focus";
import type { PhotoRegion } from "./camera-frame";
export { sameFaceSample } from "./capture-focus";

/** Focus recovery and automatic capture evaluate the same printed detail. */
export function sampleLiveLabel(context: CanvasRenderingContext2D, video: HTMLVideoElement, point: CameraPoint, area?: PhotoRegion | null) {
  const region = focusRegion(video.videoWidth, video.videoHeight, point, Math.min(.6, 320 / video.videoWidth), area);
  const patch = sampleFocusPatch(context, video, region);
  const { contrast, detail } = edgeDetail(patch.data, patch.width, patch.height);
  const quality = contrast <= 3 ? "flat" : detail < .35 ? "soft" : "clear";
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
