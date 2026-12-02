// Keep foreground audio independent of the OS notification and its settings.
export function createNoticeSound() {
  let context: AudioContext | undefined;
  let lastPlayed = -Infinity;

  function unlock() {
    try {
      context ??= new AudioContext();
      if (context.state === "suspended") void context.resume().catch(() => {});
    } catch {
      // Unsupported or blocked audio must not affect the notice itself.
    }
  }

  function play() {
    const audio = context;
    if (document.visibilityState !== "visible" || !document.hasFocus() || audio?.state !== "running") return;
    if (audio.currentTime - lastPlayed < 0.4) return;
    const now = audio.currentTime;
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.setValueAtTime(740, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    tone.connect(gain);
    gain.connect(audio.destination);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(now);
    tone.stop(now + 0.23);
    lastPlayed = now;
  }

  return {
    unlock,
    play() {
      try { play(); } catch { /* The visual notice still works. */ }
    },
    dispose() {
      if (context && context.state !== "closed") void context.close().catch(() => {});
      context = undefined;
    },
  };
}
