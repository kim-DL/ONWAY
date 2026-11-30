export async function encodePhotoBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  let binary = "";
  for (let start = 0; start < bytes.length; start += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8_192));
  }
  return btoa(binary);
}

export function decodePhotoBase64(encoded: string, expectedBytes: number): Uint8Array<ArrayBuffer> {
  if (typeof Uint8Array.fromBase64 === "function") {
    const bytes = Uint8Array.fromBase64(encoded);
    if (bytes.length !== expectedBytes) throw new Error("사진 다운로드 크기가 일치하지 않습니다.");
    return bytes;
  }
  const binary = atob(encoded);
  if (binary.length !== expectedBytes) throw new Error("사진 다운로드 크기가 일치하지 않습니다.");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
