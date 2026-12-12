import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { deliveryFileSchema, deliveryFileUrl, publicFileAddress, prepareDeliveryFile, DELIVERY_FILE_MAX_BYTES } from "../../src/mcp/delivery-files.js";
import { deliveryPreviewInput } from "../../src/mcp/delivery-write.js";

describe("MCP native delivery files", () => {
  it("declares the native four-property contract and bounds a twenty-file batch", () => {
    expect(Object.keys(deliveryFileSchema.shape)).toEqual(["download_url", "file_id", "mime_type", "file_name"]);
    const file = { download_url: "https://files.oaiusercontent.com/photo?signature=synthetic", file_id: "file-synthetic" };
    expect(deliveryFileSchema.parse(file)).toEqual(file);
    expect(() => deliveryFileSchema.parse({ download_url: file.download_url })).toThrow();
    expect(deliveryPreviewInput.parse({ files: Array.from({ length: 20 }, (_, i) => ({ ...file, file_id: `file-${i}` })) }).files).toHaveLength(20);
    expect(() => deliveryPreviewInput.parse({ files: Array.from({ length: 21 }, () => file) })).toThrow();
  });
  it.each(["http://files.oaiusercontent.com/a", "https://files.oaiusercontent.com.evil.test/a", "https://files.oaiusercontent.com@127.0.0.1/a",
    "https://user:password@files.oaiusercontent.com/a", "https://127.0.0.1/a", "https://[::1]/a", "https://files.oaiusercontent.com:8443/a", "https://files.oaiusercontent.com/a#secret"])("rejects untrusted download location %s", (url) => {
    expect(() => deliveryFileUrl(url, ["files.oaiusercontent.com"])).toThrow();
  });
  it.each(["127.0.0.1", "10.0.0.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "192.168.1.1", "::1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "2001:db8::1"])("rejects private and reserved DNS answer %s", (address) => expect(publicFileAddress(address)).toBe(false));
  it("accepts public endpoints and normalizes bytes without EXIF", async () => {
    expect(publicFileAddress("104.18.1.1")).toBe(true); expect(publicFileAddress("2606:4700::1111")).toBe(true);
    const bytes = await sharp({ create: { width: 20, height: 10, channels: 3, background: "white" } }).png().toBuffer();
    const result = await prepareDeliveryFile(bytes, "image/png");
    expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/); expect(result.byteSize).toBe(bytes.length);
    const metadata = await sharp(result.image).metadata(); expect(metadata.format).toBe("jpeg"); expect(metadata.exif).toBeUndefined();
    await expect(prepareDeliveryFile(bytes, "image/jpeg")).rejects.toThrow();
    await expect(prepareDeliveryFile(Buffer.from("not an image"))).rejects.toThrow();
    await expect(prepareDeliveryFile(Buffer.alloc(DELIVERY_FILE_MAX_BYTES + 1))).rejects.toThrow();
  });
});
