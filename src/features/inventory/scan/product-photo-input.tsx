"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { canonicalGtin } from "@/domain/inventory-scan";
import styles from "./review.module.css";

export function ProductPhotoInput({ hasPhotos, disabled, onCapture, onCode, onPreparing }: {
  hasPhotos: boolean; disabled: boolean;
  onCapture: (file: File, barcode: string | undefined, original: Blob) => void;
  onCode: (code: string) => void; onPreparing: (busy: boolean) => void;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [number, setNumber] = useState("");
  const [invalidCode, setInvalidCode] = useState(false);
  useEffect(() => () => { pending.current?.abort(); }, []);

  async function select(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || disabled || pending.current) return;
    const task = new AbortController();
    pending.current = task;
    setError(""); setPreparing(true); onPreparing(true);
    try {
      const { prepareDevicePhoto } = await import("./device-photo");
      const photo = await prepareDevicePhoto(file, task.signal, true);
      if (!task.signal.aborted) onCapture(photo.file, photo.barcode, photo.original);
    } catch (cause) {
      if (!task.signal.aborted) setError(cause instanceof Error ? cause.message : "사진을 열지 못했어요. 다시 촬영해주세요.");
    } finally {
      if (input.files?.[0] === file) input.value = "";
      if (!task.signal.aborted) { pending.current = null; setPreparing(false); onPreparing(false); }
    }
  }
  function lookup() {
    const digits = number.replace(/[\s-]/g, "");
    if (!canonicalGtin(digits)) { setInvalidCode(true); return; }
    setInvalidCode(false); setNumber(""); onCode(digits);
  }
  return <>
    <div className={styles.row}>
      <GlassButton variant="primary" disabled={disabled || preparing} onClick={() => camera.current?.click()}><Icon name="camera" size={17} />{hasPhotos ? "다른 면 촬영" : "제품 사진 촬영"}</GlassButton>
      <GlassButton disabled={disabled || preparing} onClick={() => album.current?.click()}>앨범에서 선택</GlassButton>
      <input ref={camera} aria-label="제품 사진 촬영 파일" type="file" accept="image/*" capture="environment" hidden onChange={select} />
      <input ref={album} aria-label="제품 앨범 사진" type="file" accept="image/*" hidden onChange={select} />
    </div>
    {preparing && <small role="status">제품 사진을 여는 중…</small>}
    {error && <small role="alert">{error}</small>}
    <details className={styles.matches}><summary>바코드 번호 입력</summary>
      <label>바코드 아래 숫자<input type="text" inputMode="numeric" maxLength={30} value={number} aria-invalid={invalidCode} disabled={disabled || preparing}
        onChange={event => { setNumber(event.target.value); setInvalidCode(false); }} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); lookup(); } }} /></label>
      <GlassButton compact disabled={disabled || preparing} onClick={lookup}>조회</GlassButton>
      {invalidCode && <small role="alert">바코드 아래 숫자를 다시 확인해주세요.</small>}
    </details>
  </>;
}
