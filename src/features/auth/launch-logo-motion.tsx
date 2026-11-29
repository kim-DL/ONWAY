"use client";

import { useEffect, useRef, useState } from "react";

const film = "/brand/onway-motion-v1.1.mp4";
const still = "/brand/onway-motion-v1.1.webp";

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
    function play() {
      if (!document.hidden && !signal.aborted) {
        void video.play().catch(error => {
          if (error?.name !== "AbortError" && !document.hidden) finish(true);
        });
      }
    }
    async function load() {
      if (signal.aborted) return;
      if (quiet.matches) { finish(true); return; }
      watchProgress();
      try {
        // Read the short film once as a complete response. Offline caches and
        // mobile media decoders can then seek without a second HTTP range request.
        const response = await fetch(film, { signal });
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
    video.addEventListener("error", () => finish(true), { signal });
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
  if (staticLogo) return <img className="launch-motion" src={still} width={640} height={400} alt="" />;
  return <video className="launch-motion" ref={element} width={1280} height={800} muted playsInline preload="none" disablePictureInPicture aria-hidden="true"
    onPlaying={event => { event.currentTarget.dataset.playing = "true"; }} />;
}
