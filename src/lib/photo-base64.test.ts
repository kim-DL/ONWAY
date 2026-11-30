import { describe, expect, it, vi } from "vitest";
import { decodePhotoBase64, encodePhotoBase64 } from "./photo-base64";

describe("photo transport base64", () => {
  it("round trips a payload that spans fallback chunks and rejects a wrong byte count", async () => {
    const source = Uint8Array.from({ length: 19_009 }, (_, index) => index % 256);
    const encoded = await encodePhotoBase64(new Blob([source]));
    expect(encoded).toBe(Buffer.from(source).toString("base64"));
    expect(decodePhotoBase64(encoded, source.length)).toEqual(source);
    expect(() => decodePhotoBase64(encoded, source.length - 1)).toThrow("사진 다운로드 크기");
  });

  it("validates the native decoder result before returning the image", () => {
    const native = vi.fn(() => Uint8Array.of(0, 255));
    const original = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
    Object.defineProperty(Uint8Array, "fromBase64", { configurable: true, value: native });
    try {
      expect(decodePhotoBase64("AP8=", 2)).toEqual(Uint8Array.of(0, 255));
      expect(() => decodePhotoBase64("AP8=", 3)).toThrow("사진 다운로드 크기");
      expect(native).toHaveBeenCalledWith("AP8=");
    } finally {
      if (original) Object.defineProperty(Uint8Array, "fromBase64", original);
      else Reflect.deleteProperty(Uint8Array, "fromBase64");
    }
  });
});
