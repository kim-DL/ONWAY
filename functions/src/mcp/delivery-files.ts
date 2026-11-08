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
const failure = () => new HttpsError("invalid-argument", "첨부 사진을 읽지 못했어요. JPEG·PNG·WebP 사진을 확인해주세요.");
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
  try { url = new URL(value); } catch { throw failure(); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port && url.port !== "443"
    || isIP(url.hostname) || !allowedHosts.includes(url.hostname.toLowerCase())) throw failure();
  return url;
}
export async function downloadDeliveryFile(file: DeliveryFile, signal: AbortSignal, allowedHosts: readonly string[]): Promise<Buffer> {
  const url = deliveryFileUrl(file.download_url, allowedHosts);
  signal.throwIfAborted();
  const addresses = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    const abort = () => reject(failure()); signal.addEventListener("abort", abort, { once: true });
    void lookup(url.hostname, { all: true, verbatim: true }).then(resolve, () => reject(failure())).finally(() => signal.removeEventListener("abort", abort));
  });
  if (!addresses.length || addresses.some((row) => !publicFileAddress(row.address))) throw failure();
  const pinned = addresses[0]!;
  return new Promise<Buffer>((resolve, reject) => {
    const req = request(url, { method: "GET", signal, family: pinned.family, agent: false,
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
      headers: { Accept: "image/jpeg,image/png,image/webp" } }, (response) => {
      const type = String(response.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
      if (response.statusCode !== 200 || !["image/jpeg", "image/png", "image/webp", "application/octet-stream"].includes(type ?? "")
        || Number(response.headers["content-length"] ?? 0) > DELIVERY_FILE_MAX_BYTES) {
        response.destroy(); reject(failure()); return;
      }
      const chunks: Buffer[] = []; let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > DELIVERY_FILE_MAX_BYTES) { response.destroy(); reject(failure()); }
        else chunks.push(chunk);
      });
      response.on("end", () => bytes ? resolve(Buffer.concat(chunks, bytes)) : reject(failure()));
      response.on("error", () => reject(failure()));
    });
    req.on("error", () => reject(failure())); req.end();
  });
}
export async function prepareDeliveryFile(bytes: Buffer, declaredType?: string) {
  const type = detectPhotoContentType(bytes);
  if (!bytes.length || bytes.length > DELIVERY_FILE_MAX_BYTES || !type
    || declaredType && ![type, "application/octet-stream"].includes(declaredType.toLowerCase())) throw failure();
  try {
    const compressed = await sharp(bytes, { limitInputPixels: 40_000_000, animated: false }).rotate()
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    return { image: await invoiceImage(compressed.toString("base64"), "image/jpeg"),
      contentHash: createHash("sha256").update(bytes).digest("hex"), byteSize: bytes.length };
  } catch { throw failure(); }
}
