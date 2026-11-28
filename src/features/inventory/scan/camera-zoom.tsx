import { useEffect, useEffectEvent, useRef } from "react";
import { ratioZoom, type ZoomRange } from "./camera-optics";
import styles from "./camera-lens.module.css";

export function zoomLevels(range: ZoomRange | undefined) {
  const levels: number[] = [];
  if (range && ratioZoom(range)) {
    const step = range.step ?? 0;
    for (const preset of [1, 2, 3]) {
      const target = Math.max(range.min, Math.min(preset, range.max));
      const last = step > 0 ? Math.floor((range.max - range.min) / step + 1e-6) : 0;
      const ticks = step > 0 ? Math.min(last, Math.round((target - range.min) / step)) : 0;
      const value = Number((step > 0 ? range.min + ticks * step : target).toFixed(4));
      if (value >= 1 && value <= 3 && !levels.includes(value)) levels.push(value);
    }
  }
  return levels;
}

export default function CameraZoom({ range, value, disabled, waiting, onZoom }: {
  range: ZoomRange; value: number | undefined; disabled: boolean; waiting: boolean; onZoom: (value: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const queued = useRef<number | null>(null);
  const commit = useEffectEvent((requested: number) => {
    if (disabled) return;
    if (waiting) queued.current = requested;
    else onZoom(requested);
  });
  const levels = zoomLevels(range);
  const slider = levels.length < 2;
  useEffect(() => {
    const node = input.current;
    if (!node) return;
    // Native change commits a pointer drag on release and also handles keyboard and assistive input.
    const released = () => commit(node.valueAsNumber);
    node.addEventListener("change", released);
    return () => node.removeEventListener("change", released);
  }, [slider]);
  const syncValue = useEffectEvent(() => {
    const node = input.current;
    if (!node || disabled) {
      queued.current = null;
      return;
    }
    if (waiting) return;
    const next = queued.current;
    queued.current = null;
    if (next !== null && next !== value) onZoom(next);
    else node.value = String(value ?? range.min);
  });
  useEffect(() => { syncValue(); }, [disabled, waiting, value, range.min, slider]);
  return <div className={styles.zoom} role="group" aria-label="카메라 배율">
    {slider ? <label>줌
      <input ref={input} aria-label="카메라 줌" type="range" min={range.min} max={range.max}
        step={range.step && range.step > 0 ? range.step : "any"} defaultValue={value ?? range.min} disabled={disabled} />
    </label> : levels.map(level => <button key={level} type="button" aria-label={level + "배 줌"}
      aria-pressed={value !== undefined && Math.abs(value - level) < .01} disabled={disabled || waiting}
      onClick={() => onZoom(level)}>{level}×</button>)}
  </div>;
}
