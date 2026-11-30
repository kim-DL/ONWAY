import { Fragment, useMemo, useState } from "react";
import type { InventoryProduct } from "@/domain/inventory";
import { InventoryPhoto } from "../inventory-photo";
import { catalogCandidates, prepareCatalog, type VisualClue } from "./catalog-match";
import { similarProducts } from "./review-model";
import styles from "./review.module.css";

export default function InternalMatches({ products, name, visual, net, maker, linked, onExisting }: {
  products: InventoryProduct[]; name: string; visual: VisualClue[]; net: string; maker: string; linked: boolean; onExisting: (id: string) => void;
}) {
  const [search, setSearch] = useState<string | null>(null);
  const [photoId, setPhotoId] = useState("");
  const useEvidence = search === null && Boolean(visual.length || (name && (net || maker)));
  const catalog = useMemo(() => useEvidence ? prepareCatalog(products) : null, [useEvidence, products]);
  const items = useMemo(() => catalog ? catalogCandidates(catalog, name, visual, net, maker)
    : similarProducts(products, search ?? name), [catalog, products, name, visual, net, maker, search]);
  return <details className={styles.matches} key={linked ? "link" : "find"} open={items.length > 0 || search !== null || undefined}>
    <summary>급식길 기존 품목 찾기{items.length > 0 ? " · " + items.length + "개" : ""}</summary>
    {useEvidence && items.length > 1 && <small>포장의 맛·내용량·제조사를 대조한 뒤 입고할 품목을 선택하세요.</small>}
    <input aria-label="기존 품목명 검색" value={search ?? name} maxLength={100} placeholder="품목명 두 글자 이상" onChange={event => setSearch(event.target.value)} />
    {items.map(p => <Fragment key={p.productId}><button type="button" className={styles.choice} onClick={() => onExisting(p.productId)}>
      <strong>{p.name}</strong><span>{[p.manufacturer, p.specification, linked ? "바코드 확인 · 입고" : "입고하기"].filter(Boolean).join(" · ")}</span></button>
      {p.photo && <button type="button" className={styles.textButton} aria-expanded={photoId === p.productId}
        onClick={() => setPhotoId(photoId === p.productId ? "" : p.productId)}>{p.name} 등록 사진 {photoId === p.productId ? "접기" : "대조"}</button>}
      {p.photo && p.productId === photoId && <InventoryPhoto product={p} expandable />}
    </Fragment>)}
  </details>;
}
