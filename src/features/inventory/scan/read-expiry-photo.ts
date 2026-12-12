import { prepareDevicePhoto } from "./device-photo";
import type { RegistrationMetrics } from "./metrics";
import { scanRepository } from "./repository";
import { printedExpiry } from "./review-model";

type ExpiryPhotoResult = { message: string; apply?: string; candidate?: string };

export async function readExpiryPhoto(source: File, currentDate: string, signal: AbortSignal, metrics: RegistrationMetrics | null): Promise<ExpiryPhotoResult> {
  const { file } = await prepareDevicePhoto(source, signal);
  signal.throwIfAborted();
  metrics?.photographedExpiry();
  const stop = metrics?.analyze();
  if (stop) signal.addEventListener("abort", stop, { once: true });
  let reading;
  try {
    reading = await scanRepository.analyze(file, crypto.randomUUID(), false, { purpose: "expiry" });
  } catch (error) {
    signal.throwIfAborted();
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code.endsWith("resource-exhausted")) return { message: "사진 판독 한도에 도달했어요. 날짜를 직접 입력해주세요." };
    if (code.endsWith("permission-denied") || code.endsWith("unauthenticated")) return { message: "판독 권한을 확인하지 못했어요. 다시 로그인해주세요." };
    return { message: "판독 서비스에서 결과를 받지 못했어요. 연결을 확인하거나 날짜를 직접 입력해주세요." };
  } finally {
    if (stop) { signal.removeEventListener("abort", stop); stop(); }
  }
  signal.throwIfAborted();
  if (reading.kind === "multiple") return { message: "여러 제품이 보여요. 한 제품의 기한만 크게 찍어주세요." };
  if (reading.expiryMark?.kind === "location") return { message: `포장 ${reading.expiryMark.place}에 적힌 날짜를 찍어주세요.` };
  const result = printedExpiry(reading);
  if (!result) return { message: "유통기한을 확인하지 못했어요. 빛 반사를 피하고 날짜와 ‘까지’ 또는 기한 표시를 크게 찍어주세요." };
  metrics?.suggest("expiry", result.value);
  metrics?.review();
  const previous = currentDate && result.value !== currentDate ? `현재 입력한 ${currentDate.replaceAll("-", "‑")}와 달라요. ` : "";
  if (result.confirm || previous) return { candidate: result.value,
    message: `‘${result.quote}’로 읽었어요. ${previous}${result.confirm ? "유통기한이 맞는지 확인해주세요." : "변경하려면 적용을 눌러주세요."}` };
  return { apply: result.value, message: `‘${result.quote}’에서 읽은 날짜를 입력했어요. 포장과 대조해주세요.` };
}
