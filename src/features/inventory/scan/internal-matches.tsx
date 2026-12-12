import { Fragment, useMemo, useState } from "react";
import type { InventoryLocation, InventoryProduct } from "@/domain/inventory";
import { InventoryPhoto } from "../inventory-photo";
import { catalogCandidates, prepareCatalog, type VisualClue } from "./catalog-match";
import { receiptLocationHint } from "./location-hint";
import { similarProducts } from "./review-model";
import styles from "./review.module.css";

export default function InternalMatches({ products, name, visual, net, maker, linked, location, onExisting }: {
  location: InventoryLocation;
  products: InventoryProduct[]; name: string; visual: VisualClue[]; net: string; maker: string; linked: boolean; onExisting: (id: string) => void;
}) {
  const [search, setSearch] = useState<string | null>(null);
  const [photoId, setPhotoId] = useState("");
  const useEvidence = search === null && Boolean(visual.length || (name && (net || maker)));
  const catalog = useMemo(() => useEvidence ? prepareCatalog(products) : null, [useEvidence, products]);
  const items = useMemo(() => catalog ? catalogCandidates(catalog, name, visual, net, maker)
    : similarProducts(products, search ?? name), [catalog, products, name, visual, net, maker, search]);
  const choices = items.map(p => {
    const hint = receiptLocationHint(p, location);
    return <Fragment key={p.productId}><button type="button" className={styles.choice} onClick={() => onExisting(p.productId)}>
      <strong>{p.name}</strong><span>{[p.manufacturer, p.specification, linked ? "바코드 확인 · 입고" : "입고하기"].filter(Boolean).join(" · ")}</span>
      {hint && <span>{hint}</span>}</button>
      {p.photo && <button type="button" className={styles.textButton} aria-expanded={photoId === p.productId}
        onClick={() => setPhotoId(photoId === p.productId ? "" : p.productId)}>{p.name} 등록 사진 {photoId === p.productId ? "접기" : "대조"}</button>}
      {p.photo && p.productId === photoId && <InventoryPhoto product={p} expandable />}
    </Fragment>;
  });
  return <details className={styles.matches} key={linked ? "link" : "find"} open={items.length > 0 || search !== null || undefined}>
    <summary>{items.length ? `기존 품목에 입고 · 후보 ${items.length}개` : "급식길 기존 품목 찾기"}</summary>
    {search === null && choices}
    {items.length > 0 && <small className={styles.hint}>맛·규격·제조사를 확인하세요. 새 제품만 ‘품목 등록’을 눌러주세요.</small>}
    <label>기존 품목명 검색<input value={search ?? name} maxLength={100} placeholder="품목명 두 글자 이상" onChange={event => setSearch(event.target.value)} /></label>
    {search !== null && choices}
  </details>;
}
