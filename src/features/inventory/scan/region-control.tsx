import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { PhotoRegion } from "./camera-frame";
import { centerRegion, dragRegion, resizeRegion } from "./region-geometry";

function pointerPoint(event: PointerEvent<HTMLButtonElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  const fraction = (n: number) => Math.min(1, Math.max(0, n));
  return { x: fraction((event.clientX - rect.left) / rect.width), y: fraction((event.clientY - rect.top) / rect.height) };
}
const offsets: Record<string, [number, number]> = { ArrowLeft: [-.04, 0], ArrowRight: [.04, 0], ArrowUp: [0, -.04], ArrowDown: [0, .04] };

export function RegionControl({ box, onChange, onDrag, disabled, label, className, children }: {
  box: PhotoRegion; onChange: (box: PhotoRegion) => void; onDrag?: ((active: boolean) => void) | undefined; disabled: boolean; label: string; className: string | undefined; children?: ReactNode;
}) {
  const start = useRef<{ id: number; point: ReturnType<typeof pointerPoint>; box: PhotoRegion } | null>(null);
  const [preview, setPreview] = useState<PhotoRegion | null>(null);
  const visible = preview ?? box;
  function move(event: KeyboardEvent<HTMLButtonElement>) {
    const offset = offsets[event.key];
    if (offset) {
      event.preventDefault();
      onChange(centerRegion(box, box.left + box.width / 2 + offset[0], box.top + box.height / 2 + offset[1]));
    } else if (["+", "=", "-"].includes(event.key)) {
      event.preventDefault(); onChange(resizeRegion(box, event.key === "-" ? .75 : 1.35));
    }
  }
  function cancel() { if (start.current) onDrag?.(false); start.current = null; setPreview(null); }
  return <button type="button" className={className} aria-label={label} disabled={disabled} onKeyDown={move}
    onPointerDown={event => {
      if (start.current || !event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      start.current = { id: event.pointerId, point: pointerPoint(event), box };
      onDrag?.(true);
    }} onPointerMove={event => {
      const active = start.current;
      if (active?.id === event.pointerId) setPreview(dragRegion(active.point, pointerPoint(event), active.box));
    }} onPointerUp={event => {
      const active = start.current;
      if (active?.id !== event.pointerId) return;
      const next = dragRegion(active.point, pointerPoint(event), active.box);
      cancel(); onChange(next);
    }} onPointerCancel={event => { if (start.current?.id === event.pointerId) cancel(); }}
    onLostPointerCapture={event => { if (start.current?.id === event.pointerId) cancel(); }}>
    {children}<span aria-hidden="true" style={{ left: visible.left * 100 + "%", top: visible.top * 100 + "%",
      width: visible.width * 100 + "%", height: visible.height * 100 + "%" }} />
  </button>;
}
