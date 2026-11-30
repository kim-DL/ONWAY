import type { LabelReading } from "@/domain/inventory-scan";
import { prepareDevicePhoto } from "./device-photo";
import type { RegistrationMetrics } from "./metrics";
import { scanRepository } from "./repository";

export function expiryFromReading(reading: LabelReading) {
  if (reading.kind !== "single") return;
  if (reading.expiry) return { value: reading.expiry.value, confirm: false };
  const mark = reading.expiryMark;
  if (mark?.kind === "stamp") return { value: mark.value, confirm: !/까지\s*$/u.test(mark.quote) };
}

type ExpiryPhotoResult = { message: string; apply?: string; candidate?: string };

export async function readExpiryPhoto(source: File, currentDate: string, signal: AbortSignal, metrics: RegistrationMetrics | null): Promise<ExpiryPhotoResult> {
  const { file } = await prepareDevicePhoto(source, signal);
  signal.throwIfAborted();
  metrics?.photographedExpiry();
  const stop = metrics?.analyze();
  if (stop) signal.addEventListener("abort", stop, { once: true });
  let reading: LabelReading;
  try {
    reading = await scanRepository.analyze(file, crypto.randomUUID(), false, { purpose: "expiry" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && String(error.code).endsWith("resource-exhausted"))
      return { message: "사진 판독 한도에 도달했어요. 날짜를 직접 입력해주세요." };
    throw error;
  } finally {
    if (stop) { signal.removeEventListener("abort", stop); stop(); }
  }
  signal.throwIfAborted();
  const result = expiryFromReading(reading);
  if (!result) return { message: "유통기한을 확인하지 못했어요. 기한 표시와 날짜가 함께 보이게 다시 찍거나 직접 입력해주세요." };
  metrics?.suggest("expiry", result.value);
  metrics?.review();
  if (result.confirm) return { candidate: result.value, message: "날짜만 찍혀 있어요. 이번 입고의 유통기한인지 확인해주세요." };
  if (currentDate && result.value !== currentDate) return { candidate: result.value, message: "사진의 날짜가 입력된 날짜와 달라요." };
  return { apply: result.value, message: "사진에서 읽은 유통기한을 입력했어요." };
}
