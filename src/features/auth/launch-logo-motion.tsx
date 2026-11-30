"use client";

import { useEffect, useRef, useState } from "react";
import { launchFilmPath, launchStillPath } from "@/lib/launch-logo-assets";

export function LaunchLogoMotion({ onComplete }: { onComplete: () => void }) {
  const element = useRef<HTMLVideoElement>(null);
  const [staticLogo, setStaticLogo] = useState(false);

  useEffect(() => {
    if (!element.current) return;
    const video = element.current;
    const controller = new AbortController();
    const { signal } = controller;
    const quiet = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
    let url = "";
    let timer: number | undefined;

    function finish(useStill: boolean) {
      if (signal.aborted) return;
      controller.abort();
      clearTimeout(timer);
      if (useStill) {
        video.pause();
        setStaticLogo(true);
      }
      onComplete();
    }
    function watchProgress() {
      clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => finish(true), 12_000);
    }
    function playbackFailed(unsupportedSource: boolean) {
      if (signal.aborted) return;
      if (unsupportedSource && url && video.src === url) {
        // Some WebKit decoders accept this MP4 over HTTP but reject blob video.
        video.src = launchFilmPath;
        watchProgress();
        play();
      } else {
        finish(true);
      }
    }
    function play() {
      if (!document.hidden && !signal.aborted) {
        const source = video.src;
        void video.play().catch(error => {
          if (source === video.src && error?.name !== "AbortError" && !document.hidden) {
            playbackFailed(error?.name === "NotSupportedError");
          }
        });
      }
    }
    async function load() {
      if (signal.aborted) return;
      if (quiet.matches) { finish(true); return; }
      watchProgress();
      try {
        // Cache the entire film so both the blob and the HTTP range path can play offline.
        const response = await fetch(launchFilmPath, { signal });
        if (!response.ok) throw new Error("Logo film unavailable");
        const blob = await response.blob();
        if (signal.aborted) return;
        url = URL.createObjectURL(blob);
        video.src = url;
        watchProgress();
        play();
      } catch { finish(true); }
    }
    video.addEventListener("ended", () => finish(false), { signal });
    video.addEventListener("error", () => {
      const failure = video.error;
      if (failure) playbackFailed(failure.code === failure.MEDIA_ERR_SRC_NOT_SUPPORTED || failure.code === failure.MEDIA_ERR_DECODE);
    }, { signal });
    video.addEventListener("timeupdate", watchProgress, { signal });
    quiet.addEventListener("change", () => { if (quiet.matches) finish(true); }, { signal });
    document.addEventListener("visibilitychange", () => {
      watchProgress();
      if (document.hidden) video.pause();
      else if (url) play();
    }, { signal });
    queueMicrotask(() => { void load(); });
    return () => {
      controller.abort();
      clearTimeout(timer);
      video.pause();
      if (url) URL.revokeObjectURL(url);
    };
  }, [onComplete]);

  // eslint-disable-next-line @next/next/no-img-element -- Offline still taken from the last frame of the film.
  if (staticLogo) return <img className="launch-motion" src={launchStillPath} width={640} height={400} alt="" />;
  return <video className="launch-motion" ref={element} width={1280} height={800} muted playsInline crossOrigin="anonymous" preload="none" disablePictureInPicture aria-hidden="true"
    onPlaying={event => { event.currentTarget.dataset.playing = "true"; }} />;
}
