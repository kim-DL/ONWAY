import type { PhotoRegion } from "./camera-frame";
import { RegionControl } from "./region-control";
import { resizeRegion } from "./region-geometry";
import styles from "./live-target.module.css";

export default function LiveTarget({ box, locked, onChange, onDrag }: { box: PhotoRegion; locked: boolean; onDrag: (active: boolean) => void; onChange: (box: PhotoRegion) => void }) {
  return <>
    <div className={styles.image}>
      <RegionControl box={box} onDrag={onDrag} disabled={locked} onChange={onChange} className={styles.pad} label="읽을 제품 범위, 눌러 옮기거나 드래그, 방향키로 이동" />
    </div>
    {!locked && <div className={styles.tools} role="group" aria-label="읽을 범위 크기">
      <button type="button" aria-label="제품 범위 좁히기" onClick={() => onChange(resizeRegion(box, .75))}>−</button>
      <button type="button" aria-label="제품 범위 넓히기" onClick={() => onChange(resizeRegion(box, 1.35))}>+</button>
    </div>}
  </>;
}
