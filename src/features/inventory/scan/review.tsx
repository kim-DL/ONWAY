"use client";

import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { prepareCustomerPhoto } from "@/features/customers/customer-photo-preparation";
import type { InventoryProduct } from "@/domain/inventory";
import { canonicalGtin, type BarcodeMatch, type FoodCandidate, type FoodQuery, type ScanBarcodeLink } from "@/domain/inventory-scan";
import { inventoryErrorMessage, inventoryRepository } from "../inventory-repository";
import { primeScanSound } from "./audio-gesture";
import { InventoryScanCamera } from "./camera";
import type { ExistingReceipt, ScanEditor } from "./editor-types";
import type { RegistrationMetrics } from "./metrics";
import type { ScanPhoto } from "./photo-strip";
import { expiryEvidence } from "./expiry-evidence";
import { scanRepository } from "./repository";
import { editorValue, identityDifference, sameText, scanFieldLabels, supplementSpecification, type IdentityDifference, type RegionFields, type Suggestion } from "./review-model";
import styles from "./review.module.css";

const ScanPhotos = lazy(() => import("./photo-strip").then(module => ({ default: module.ScanPhotos })));
const ExpiryCheck = lazy(() => import("./expiry-check").then(module => ({ default: module.ExpiryCheck })));
const SuggestedFields = lazy(() => import("./suggestions").then(module => ({ default: module.SuggestedFields })));
const BarcodeReview = lazy(() => import("./catalog-review").then(module => ({ default: module.BarcodeReview })));
const FoodResults = lazy(() => import("./catalog-review").then(module => ({ default: module.FoodResults })));
const InternalMatches = lazy(() => import("./internal-matches"));
const ScanRegion = lazy(() => import("./region"));
type ReadingPhoto = Pick<ScanPhoto, "id" | "ordinal" | "file"> & { reference?: File; repeatedBarcode?: boolean; requestId?: string; region?: { photoId: string; fields: RegionFields }; barcodeDifference?: IdentityDifference; deferredCode?: string };
type PhotoIdentity = Pick<ScanPhoto, "id" | "name" | "netContent" | "visual" | "expiryMark">;
type FoodState = Awaited<ReturnType<typeof scanRepository.food>>;
type CodeState = { raw: string; match: BarcodeMatch };
function scanError(error: unknown) {
  if (error && typeof error === "object" && "code" in error) {
    const code = String(error.code);
    if (code.endsWith("resource-exhausted")) return "사진 판독 한도에 도달했어요. 아래에서 직접 입력할 수 있어요.";
    if (code.endsWith("permission-denied") || code.endsWith("unauthenticated")) return inventoryErrorMessage(error);
  }
  return "판독 결과를 가져오지 못했어요. 결과를 다시 확인하거나 아래에서 직접 입력해주세요.";
}
export function ScanReview({ editor, products, metrics, onExisting }: {
  editor: ScanEditor; products: InventoryProduct[]; metrics: RegistrationMetrics;
  onExisting: (item: ExistingReceipt, links: ScanBarcodeLink[]) => void;
}) {
  const current = useRef(editor);
  const generation = useRef(0);
  const foodGeneration = useRef(0);
  const [camera, setCamera] = useState(true);
  const [photos, setPhotos] = useState<ScanPhoto[]>([]);
  const [cover, setCover] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [code, setCode] = useState<CodeState | null>(null);
  const [food, setFood] = useState<FoodState | null>(null);
  const [foodBusy, setFoodBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [conflict, setConflict] = useState<{ difference: IdentityDifference; items: Suggestion[]; photo?: PhotoIdentity; shot?: ReadingPhoto } | null>(null);
  const [retry, setRetry] = useState<ReadingPhoto | null>(null);
  const [region, setRegion] = useState<"label" | "barcode" | null>(null);
  useLayoutEffect(() => {
    current.current = editor;
    metrics.reviewValues(field => editorValue(field, editor.draft, editor.lot));
  }, [editor, metrics]);
  const block = editor.blockSave;
  useLayoutEffect(() => { block(busy || !!conflict || (!!code && code.match.status !== "missing")); },
    [block, busy, conflict, code]);
  useEffect(() => () => { ++generation.current; ++foodGeneration.current; }, []);
  const alive = (token: number) => generation.current === token;
  function incorporate(items: Suggestion[], photo?: PhotoIdentity) {
    if (photo) setPhotos(old => old.map(shot => shot.id === photo.id ? { ...shot, ...photo } : shot));
    const fields = current.current;
    const additions = items.map(item => supplementSpecification(suggestions, item));
    for (const item of additions) {
      metrics.suggest(item.field, item.value, item.replaces);
      fields.apply(item, false);
    }
    setSuggestions(old => {
      const combined = new Map(old.map(item => [[item.field, item.value, item.unit, item.source].join("|"), item]));
      for (const item of additions) combined.set([item.field, item.value, item.unit, item.source].join("|"), item);
      return [...combined.values()].slice(-32);
    });
  }
  function reviewItems(items: Suggestion[], difference?: IdentityDifference, photo?: PhotoIdentity, shot?: ReadingPhoto) {
    if (difference) { setConflict({ difference, items, ...(photo && { photo }), ...(shot && { shot }) }); return difference; }
    incorporate(items, photo);
  }
  function resolveConflict(sameProduct: boolean) {
    if (!conflict) return "";
    const wholePhoto = conflict.shot && !conflict.shot.region ? conflict.shot : undefined;
    const message = sameProduct ? "같은 제품으로 확인했어요." : wholePhoto ? "이 사진을 제외했어요. 다른 면을 촬영할 수 있어요." : "새 후보를 제외했어요.";
    setConflict(null);
    if (sameProduct) {
      incorporate(conflict.items, conflict.photo);
      if (conflict.shot?.deferredCode) void onlyCode(conflict.shot.deferredCode);
    } else if (wholePhoto) removePhoto(wholePhoto);
    setStatus(message);
    return message;
  }
  async function searchFood(query: FoodQuery) {
    const seq = ++foodGeneration.current;
    setFoodBusy(true); setFood(null);
    try { const next = await scanRepository.food(query); if (foodGeneration.current === seq) setFood(next); }
    catch { if (foodGeneration.current === seq) setFood({ status: "unavailable", items: [], more: false }); }
    finally { if (foodGeneration.current === seq) setFoodBusy(false); }
  }
  function resetCode() {
    ++foodGeneration.current; setFoodBusy(false); setCode(null); setFood(null);
  }
  async function readCode(raw: string, token: number, fromPhoto = false) {
    resetCode();
    if (!fromPhoto) setStatus("급식길 바코드 조회 중…");
    try {
      const match = await scanRepository.barcode(raw);
      if (!alive(token)) return false;
      setCode({ raw, match });
      if (match.status === "missing") void searchFood({ by: "code", value: raw });
      else if (!fromPhoto) setStatus(match.status === "matched" ? "기존 품목을 찾았어요." : "바코드에 연결된 품목을 확인해주세요.");
      return match.status !== "missing";
    } catch {
      if (!fromPhoto && alive(token)) setStatus("사내 바코드를 조회하지 못했어요. 잠시 후 다시 스캔해주세요.");
      return null;
    }
  }
  async function readPhoto(shot: ReadingPhoto, token: number, retryFailed = false) {
    setStatus(shot.region ? "선택한 영역의 글씨를 읽는 중…" : "AI가 제품 모양과 포장의 글씨를 살펴보는 중…");
    const stop = metrics.analyze();
    try {
      const [reading, { describeReading }] = await Promise.all([scanRepository.analyze(shot.file, shot.requestId ?? shot.id, retryFailed, shot.reference), import("./reading-feedback")]);
      if (!alive(token)) return;
      const result = describeReading(reading, shot.ordinal, shot.region?.fields, current.current, photos.filter(p => p.id !== shot.id));
      const { items, message, summary } = result;
      const photo = !shot.region && reading.kind === "single"
        ? { id: shot.id, name: reading.name, netContent: reading.netContent, visual: reading.visual, expiryMark: reading.expiryMark } : undefined;
      const observed = shot.repeatedBarcode && result.difference?.field === "appearance" ? undefined : result.difference;
      const difference = reviewItems(items, shot.barcodeDifference ?? observed, photo, shot);
      if (difference) {
        const message = difference.field === "appearance" ? "두 사진이 같은 제품인지 확인해 주세요." : "앞서 확인한 " + (difference.field === "barcode" ? "바코드" : scanFieldLabels[difference.field]) + " 표시와 달라요. 같은 제품인지 확인해 주세요.";
        setStatus(message); metrics.review(); return message;
      }
      if (shot.deferredCode && reading.kind === "single") {
        await readCode(shot.deferredCode, token, true);
        if (!alive(token)) return;
      }
      setStatus(message); metrics.review();
      return summary;
    } catch (error) { if (alive(token)) { const message = scanError(error); setRetry(shot); setStatus(message); return message; } }
    finally { stop(); }
  }
  async function capture(file: File, raw?: string, original?: Blob, keepLive = false) {
    if (busy || conflict || photos.length >= 3) return "촬영한 사진을 초안에서 확인해 주세요.";
    const token = ++generation.current;
    const otherCode = !!raw && !!code && canonicalGtin(raw) !== canonicalGtin(code.raw);
    const barcodeDifference: IdentityDifference | undefined = otherCode ? { field: "barcode", before: code.raw, after: raw } : undefined;
    const newCode = raw && (!code || otherCode) ? raw : undefined;
    const firstBlankPhoto = !photos.length && !current.current.draft.name && !current.current.draft.specification && !code;
    const anchor = photos.find(p => p.name || p.visual);
    const barcode = raw && canonicalGtin(raw);
    const repeatedBarcode = !!barcode && anchor?.barcode === barcode;
    const reference = !barcodeDifference && !repeatedBarcode ? anchor?.file : undefined;
    const shot = { id: crypto.randomUUID(), file, ...(barcode && { barcode }), ...(repeatedBarcode && { repeatedBarcode }), ...(reference && { reference }), ...(original && { original }), ordinal: metrics.photographed(),
      ...(barcodeDifference && { barcodeDifference }), ...(newCode && !firstBlankPhoto && { deferredCode: newCode }) };
    setPhotos(old => [...old, shot]); if (!keepLive) setCamera(false); setBusy(true); setRetry(null);
    setStatus("촬영한 사진을 받았어요.");
    try {
      const [text] = await Promise.all([readPhoto(shot, token), newCode && firstBlankPhoto && readCode(newCode, token, true)]);
      return text ?? "촬영한 화면을 초안에서 확인해 주세요.";
    } finally { if (alive(token)) setBusy(false); }
  }
  async function onlyCode(raw: string) {
    const token = ++generation.current;
    setCamera(false); setBusy(true); setRetry(null);
    const found = await readCode(raw, token);
    if (alive(token)) {
      if (found === false) setStatus("처음 보는 바코드예요. 사진을 추가하거나 제품 후보를 확인해주세요.");
      metrics.review();
      setBusy(false);
    }
  }
  async function analyzeAgain(shot: ReadingPhoto, retryFailed = false) {
    const token = ++generation.current;
    setBusy(true); setRetry(null);
    try { await readPhoto(shot, token, retryFailed); } finally { if (alive(token)) setBusy(false); }
  }
  async function chooseCover(shot: ScanPhoto) {
    if (cover === shot.id) { setCover(null); editor.setPhoto(null); return; }
    const token = ++generation.current;
    setBusy(true);
    try {
      const file = await prepareCustomerPhoto(shot.file);
      if (alive(token)) { current.current.setPhoto(file); setCover(shot.id); }
    } catch { if (alive(token)) setStatus("대표 사진을 준비하지 못했어요. 다른 사진을 선택해주세요."); }
    finally { if (alive(token)) setBusy(false); }
  }
  function removePhoto(shot: ScanPhoto) {
    setPhotos(old => old.filter(p => p.id !== shot.id));
    const fromPhoto = (item: Suggestion) => item.source.split(" + ").some(source => source === "사진 " + shot.ordinal || source === "사진 " + shot.ordinal + " · 선택 영역");
    setSuggestions(old => old.filter(item => !fromPhoto(item)));
    if (conflict?.shot?.id === shot.id || conflict?.shot?.region?.photoId === shot.id || conflict?.items.some(fromPhoto)) setConflict(null);
    if (retry?.id === shot.id || retry?.region?.photoId === shot.id) setRetry(null);
    else if (retry?.reference === shot.file) {
      const refreshed = { ...retry, requestId: crypto.randomUUID() };
      delete refreshed.reference;
      setRetry(refreshed);
    }
    if (cover === shot.id) { setCover(null); current.current.setPhoto(null); }
    setStatus("사진을 제외했어요. 이미 입력된 값은 아래에서 수정할 수 있어요.");
  }
  async function openExisting(id: string) {
    const token = ++generation.current;
    setBusy(true);
    try {
      const detail = await inventoryRepository.detail(id);
      if (!alive(token)) return;
      if (detail.product.status !== "active") { setStatus("사용 중지된 품목이에요. 다른 품목을 확인해주세요."); return; }
      const fields = current.current;
      onExisting({ detail, location: fields.draft.defaultLocationId, lot: { ...fields.lot } }, fields.links);
    } catch (error) { if (alive(token)) setStatus(inventoryErrorMessage(error)); }
    finally { if (alive(token)) setBusy(false); }
  }
  function pickFood(item: FoodCandidate) {
    const values: Suggestion[] = [{ field: "name", value: item.name, evidence: item.name, source: "식품안전나라" }];
    if (item.manufacturer) values.push({ field: "manufacturer", value: item.manufacturer, evidence: item.manufacturer, source: "식품안전나라" });
    reviewItems(values, identityDifference(editor.draft.name, editor.draft.specification, values)); setFood(null); setStatus("선택한 제품 후보를 사진과 대조해주세요.");
    metrics.review();
  }
  const disabled = busy || editor.busy;
  const visual = useMemo(() => photos.flatMap(shot => shot.visual ? [shot.visual] : []), [photos]);
  const specification = editor.draft.specification;
  const net = suggestions.findLast(item => item.net && sameText(item.value, specification))?.net ?? specification;
  const needsPhoto = (field: Suggestion["field"]) => !editorValue(field, editor.draft, editor.lot) && !suggestions.some(item => item.field === field);
  const missing = [needsPhoto("name") && "품목명", needsPhoto("specification") && "내용량", needsPhoto("manufacturer") && "제조원",
    needsPhoto("origin") && "원산지", needsPhoto("expiry") && "소비·유통기한"].filter(Boolean);
  const evidence = needsPhoto("expiry") ? expiryEvidence(photos) : undefined;
  const suggestedDate = evidence?.suggestion?.value;
  useEffect(() => { if (suggestedDate) metrics.suggest("expiry", suggestedDate); }, [metrics, suggestedDate]);
  const faceHint = evidence?.hint ?? (missing.length ? "같은 제품에서 " + missing.join("·") + " 표시가 있는 면을 비춰 주세요."
    : "같은 제품의 박스 입수나 추가로 확인할 표시를 비춰 주세요.");
  const anotherFace = photos.length < 3 && !busy && !conflict && !retry && (!code || code.match.status === "missing");
  return <section className={styles.panel} aria-label="스캔 검토">
    <div className={styles.heading}><Icon name="camera" size={20} /><strong>촬영한 제품 확인</strong></div>
    <p role="status">{status || "제품명이나 바코드가 보이는 면을 촬영해주세요."}</p>
    {busy && <button type="button" className={styles.textButton} onClick={() => {
      ++generation.current; metrics.review(); setBusy(false); setStatus("아래에서 직접 입력을 이어가세요.");
    }}>기다리지 않고 직접 입력</button>}
    <fieldset className={styles.controls} disabled={disabled}>
      {photos.map(shot => shot.visual && <div className={styles.group} key={shot.id}>
        <small>AI 제품 추정 · 사진 {shot.ordinal}</small><strong>{shot.visual.name}</strong><span>{shot.visual.clues}</span>
        {!sameText(editor.draft.name, shot.visual.name) && <GlassButton compact onClick={() => {
          const visual = shot.visual!;
          metrics.suggest("name", visual.name);
          editor.apply({ field: "name", value: visual.name, evidence: visual.clues, source: "AI 제품 추정" }, true);
        }}>이 이름 사용</GlassButton>}
      </div>)}
      {evidence && !conflict && <Suspense fallback={null}><ExpiryCheck evidence={evidence} onConfirm={item => {
        editor.apply(item, true);
        setStatus("이번 입고 소비·유통기한을 " + item.value + "로 입력했어요.");
      }} /></Suspense>}
      {suggestions.length > 0 && <Suspense fallback={null}><SuggestedFields editor={editor} suggestions={suggestions} /></Suspense>}
      {photos.length > 0 && !busy && missing.length > 0 && <small className={styles.hint}>{missing.join(" · ")} 표시를 확인해 주세요. {photos.length < 3 ? "사진에서 표시를 선택하거나 다른 면을 촬영할 수 있어요." : "사진에서 표시를 선택하거나 아래에서 입력할 수 있어요."}</small>}
      {code && <Suspense fallback={null}><BarcodeReview code={code.raw} match={code.match} links={editor.links} disabled={disabled}
        onLinks={editor.setLinks} onIgnore={resetCode} onExisting={openExisting} /></Suspense>}
      {editor.links.length > 0 && <details className={styles.matches}><summary>저장할 바코드 {editor.links.length}개</summary>
        {editor.links.map(link => <button type="button" className={styles.choice} key={link.code}
          onClick={() => editor.setLinks(editor.links.filter(other => other.code !== link.code))}>
          {link.level === "case" ? "박스" : "기준 단위"} · {link.code} · 연결 선택 해제</button>)}</details>}
      {foodBusy && <small role="status">식품안전나라 조회 중…</small>}
      {food && <Suspense fallback={null}><FoodResults data={food} onPick={pickFood} /></Suspense>}
      {conflict && <div className={styles.group} role="alert"><strong>{conflict.difference.field === "name" ? "품목명이 다르게 읽혔어요"
        : conflict.difference.field === "barcode" ? "다른 바코드가 보였어요" : conflict.difference.field === "appearance" ? "두 사진의 제품 후보 확인" : "내용량이 다르게 읽혔어요"}</strong>
        <span>현재 ‘{conflict.difference.before}’ · 새 후보 ‘{conflict.difference.after}’</span>
        <div className={styles.row}><GlassButton compact onClick={() => resolveConflict(true)}>같은 품목 · 후보 확인</GlassButton>
        <GlassButton compact onClick={() => resolveConflict(false)}>{conflict.shot && !conflict.shot.region ? "이 사진 제외" : "새 후보 제외"}</GlassButton></div></div>}
      <div className={styles.row}>
        {photos.length < 3 && <GlassButton disabled={!!conflict} onClick={() => { primeScanSound(); setCamera(true); }}><Icon name="camera" size={16} />{photos.length ? "다른 면 촬영" : code ? "제품 사진으로 AI 판독" : "스캔 열기"}</GlassButton>}
        {photos.length > 0 && <GlassButton disabled={!!conflict} onClick={() => setRegion("label")}>사진 글씨 확대 판독</GlassButton>}
        {photos.length > 0 && !code && <GlassButton disabled={!!conflict} onClick={() => setRegion("barcode")}>사진에서 바코드 선택</GlassButton>}
        {retry && <GlassButton disabled={!!conflict} onClick={() => void analyzeAgain(retry, true)}>{retry.region ? "이 영역 다시 읽기" : "이 사진 판독하기"}</GlassButton>}
        {editor.draft.name.trim().length >= 2 && <GlassButton disabled={foodBusy || !!conflict} onClick={() => void searchFood({ by: "name", value: editor.draft.name.trim().slice(0, 100) })}>식품안전나라 제품명 조회</GlassButton>}
      </div>
      {photos.length > 0 && <Suspense fallback={null}><ScanPhotos photos={photos} cover={cover} disabled={disabled || !!conflict} onCover={chooseCover} onRemove={removePhoto} /></Suspense>}
      {!camera && <Suspense fallback={null}><InternalMatches products={products} name={editor.draft.name} visual={visual} net={net} maker={editor.draft.manufacturer} linked={editor.links.length > 0} onExisting={openExisting} /></Suspense>}
    </fieldset>
    {photos.length > 0 && !busy && <small className={styles.hint}>실제 입고 수량은 아래에서 입력해주세요.</small>}
    {region && photos.length > 0 && <Suspense fallback={<p role="status">사진 여는 중…</p>}>
      <ScanRegion mode={region} photos={photos} onClose={() => setRegion(null)}
        onBarcode={raw => { setRegion(null); void onlyCode(raw); }} onRead={(shot, file, fields) => {
        setRegion(null);
        void analyzeAgain({ id: crypto.randomUUID(), region: { photoId: shot.id, fields }, ordinal: shot.ordinal, file });
      }} /></Suspense>}
    {camera && <InventoryScanCamera hint={photos.length ? faceHint : "제품명, 포장 라벨 또는 바코드를 비춰주세요"} nextFaceHint={anotherFace ? faceHint : undefined}
      confirmation={conflict ? { ...conflict.difference, resolve: resolveConflict } : undefined}
      onCapture={capture} onLiveRead={(file, raw, original) => capture(file, raw, original, true)} onCode={onlyCode} onClose={() => { setCamera(false); metrics.review(); }} />}
  </section>;
}
