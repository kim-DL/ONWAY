import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import sharp from "sharp";
import { HttpsError } from "firebase-functions/v2/https";
import { z } from "zod";
import { detectPhotoContentType } from "../photo/photo-processor.js";
import { invoiceImage } from "../delivery-planning/planning-providers.js";

export const deliveryFileSchema = z.object({ download_url: z.string().min(1).max(8192), file_id: z.string().min(1).max(256),
  mime_type: z.string().max(120).optional(), file_name: z.string().max(256).optional() }).strict();
export type DeliveryFile = z.infer<typeof deliveryFileSchema>;
export const DELIVERY_FILE_MAX_BYTES = 20 * 1024 * 1024;
type FileStage = "url" | "dns" | "download" | "prepare";
export type PhotoFailureStage = FileStage | "authorization" | "recognition";
type FileFailureReason = "url_invalid" | "url_policy" | "dns_error" | "dns_private" | "aborted" | "http_status" | "response_mime"
  | "content_length" | "stream_size" | "empty_body" | "stream_error" | "network_error" | "signature_invalid" | "declared_mime" | "image_processing";
interface FileDiagnostic { failureStage: FileStage; reason: FileFailureReason; hostname: string | null; httpStatus: number | null; mime: string | null; networkCode: string | null }
class DeliveryFileFailure extends HttpsError {
  constructor(readonly diagnostic: FileDiagnostic) {
    super("invalid-argument", "첨부 사진을 읽지 못했어요. JPEG·PNG·WebP 사진을 확인해주세요.");
  }
}
const diagnosticMime = (value: string | undefined) => {
  const mime = value?.split(";")[0]?.trim().toLowerCase();
  return !mime ? null : ["image/jpeg", "image/png", "image/webp", "application/octet-stream", "application/xml", "text/xml", "application/json", "text/plain", "text/html"].includes(mime) ? mime : "other";
};
function networkCode(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  return typeof code === "string" && ["ABORT_ERR", "ETIMEDOUT", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ECONNREFUSED",
    "ERR_INVALID_IP_ADDRESS", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT"].includes(code) ? code : null;
}
const failure = (failureStage: FileStage, reason: FileFailureReason, context: Partial<Omit<FileDiagnostic, "failureStage" | "reason">> = {}) =>
  new DeliveryFileFailure({ failureStage, reason, hostname: null, httpStatus: null, mime: null, networkCode: null, ...context });
export function photoFailureDiagnostic(stage: PhotoFailureStage, error: unknown, downloadUrl: string) {
  let hostname: string | null = null;
  try { hostname = new URL(downloadUrl).hostname || null; } catch { hostname = null; }
  return { ...(error instanceof DeliveryFileFailure ? { ...error.diagnostic, hostname: error.diagnostic.hostname ?? hostname } : { failureStage: stage,
    reason: error instanceof HttpsError ? "https_error" : "unexpected", hostname, httpStatus: null, mime: null, networkCode: networkCode(error) }),
    functionCode: error instanceof HttpsError ? error.code : null };
}
export function publicFileAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31
      || a === 192 && [0, 168].includes(b) || a === 100 && b >= 64 && b <= 127 || a === 198 && [18, 19, 51].includes(b) || a === 203 && b === 0);
  }
  return isIP(address) === 6 && /^[23][a-f0-9]{3}:/i.test(address) && !/^2001:(?:0*0:|0*2:|0*db8:)/i.test(address);
}
export function deliveryFileUrl(value: string, allowedHosts: readonly string[]) {
  let url: URL;
  try { url = new URL(value); } catch { throw failure("url", "url_invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port && url.port !== "443"
    || isIP(url.hostname) || !allowedHosts.includes(url.hostname.toLowerCase())) throw failure("url", "url_policy", { hostname: url.hostname || null });
  return url;
}
export async function downloadDeliveryFile(file: DeliveryFile, signal: AbortSignal, allowedHosts: readonly string[]): Promise<Buffer> {
  const url = deliveryFileUrl(file.download_url, allowedHosts);
  if (signal.aborted) throw failure("download", "aborted", { hostname: url.hostname });
  const addresses = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    const abort = () => reject(failure("dns", "aborted", { hostname: url.hostname })); signal.addEventListener("abort", abort, { once: true });
    void lookup(url.hostname, { all: true, verbatim: true }).then(resolve, (error: unknown) => reject(failure("dns", "dns_error", { hostname: url.hostname, networkCode: networkCode(error) })))
      .finally(() => signal.removeEventListener("abort", abort));
  });
  if (!addresses.length || addresses.some((row) => !publicFileAddress(row.address))) throw failure("dns", "dns_private", { hostname: url.hostname });
  const pinned = addresses[0]!;
  return new Promise<Buffer>((resolve, reject) => {
    const req = request(url, { method: "GET", signal, family: pinned.family, agent: false,
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
      headers: { Accept: "image/jpeg,image/png,image/webp" } }, (response) => {
      const type = String(response.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
      const context = { hostname: url.hostname, httpStatus: response.statusCode ?? null, mime: diagnosticMime(type) };
      const reason = response.statusCode !== 200 ? "http_status" : !["image/jpeg", "image/png", "image/webp", "application/octet-stream"].includes(type ?? "")
        ? "response_mime" : Number(response.headers["content-length"] ?? 0) > DELIVERY_FILE_MAX_BYTES ? "content_length" : null;
      if (reason) {
        response.destroy(); reject(failure("download", reason, context)); return;
      }
      const chunks: Buffer[] = []; let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > DELIVERY_FILE_MAX_BYTES) { response.destroy(); reject(failure("download", "stream_size", context)); }
        else chunks.push(chunk);
      });
      response.on("end", () => bytes ? resolve(Buffer.concat(chunks, bytes)) : reject(failure("download", "empty_body", context)));
      response.on("error", (error: unknown) => reject(failure("download", "stream_error", { ...context, networkCode: networkCode(error) })));
    });
    req.on("error", (error: unknown) => reject(failure("download", signal.aborted ? "aborted" : "network_error", { hostname: url.hostname, networkCode: networkCode(error) }))); req.end();
  });
}
export async function prepareDeliveryFile(bytes: Buffer, declaredType?: string) {
  const type = detectPhotoContentType(bytes);
  if (!bytes.length || bytes.length > DELIVERY_FILE_MAX_BYTES || !type) throw failure("prepare", "signature_invalid");
  if (declaredType && ![type, "application/octet-stream"].includes(declaredType.toLowerCase())) throw failure("prepare", "declared_mime", { mime: diagnosticMime(declaredType) });
  try {
    const compressed = await sharp(bytes, { limitInputPixels: 40_000_000, animated: false }).rotate()
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    return { image: await invoiceImage(compressed.toString("base64"), "image/jpeg"),
      contentHash: createHash("sha256").update(bytes).digest("hex"), byteSize: bytes.length };
  } catch { throw failure("prepare", "image_processing", { mime: diagnosticMime(type) }); }
}
