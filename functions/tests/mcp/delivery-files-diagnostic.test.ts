import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpsError } from "firebase-functions/v2/https";

const f = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", async () => ({ ...await vi.importActual("node:dns/promises"), lookup: f.lookup }));
vi.mock("node:https", async () => ({ ...await vi.importActual("node:https"), request: f.request }));
import { downloadDeliveryFile, photoFailureDiagnostic, prepareDeliveryFile } from "../../src/mcp/delivery-files.js";

const secret = "private-signature-and-file-id-must-not-appear";
const file = { file_id: secret, download_url: `https://files.oaiusercontent.com/photo/${secret}?signature=${secret}` };
const hosts = ["files.oaiusercontent.com"];
describe("MCP photo failure diagnostics", () => {
  let status: number, mime: string, body: Buffer, requestError: Error | null;
  beforeEach(() => {
    f.lookup.mockReset().mockResolvedValue([{ address: "104.18.1.1", family: 4 }]); f.request.mockReset();
    status = 200; mime = "image/png"; body = Buffer.from("synthetic-photo-bytes"); requestError = null;
    f.request.mockImplementation((_url: URL, _options: RequestOptions, callback: (response: IncomingMessage) => void) => {
      const req = Object.assign(new EventEmitter(), { end: () => queueMicrotask(() => {
        if (requestError) req.emit("error", requestError);
        else callback(Object.assign(Readable.from(body.length ? [body] : []), { statusCode: status, headers: { "content-type": mime } }) as unknown as IncomingMessage);
      }) });
      return req;
    });
  });
  async function diagnostic() {
    try { await downloadDeliveryFile(file, AbortSignal.timeout(1000), hosts); throw new Error("Expected download to fail"); }
    catch (error) { return photoFailureDiagnostic("download", error, file.download_url); }
  }
  it("keeps the verified lookup and excludes credentials from the file request", async () => {
    expect(await downloadDeliveryFile(file, AbortSignal.timeout(1000), hosts)).toEqual(body);
    expect(f.lookup).toHaveBeenCalledWith("files.oaiusercontent.com", { all: true, verbatim: true });
    const options = f.request.mock.calls[0]![1] as RequestOptions;
    expect(options).toMatchObject({ family: 4, agent: false, headers: { Accept: "image/jpeg,image/png,image/webp" } });
    expect(options.headers).not.toHaveProperty("Authorization");
    const callback = vi.fn(); options.lookup!("files.oaiusercontent.com", { family: 4, hints: 0 }, callback);
    expect(callback).toHaveBeenCalledWith(null, "104.18.1.1", 4);
  });
  it("reports a blocked hostname without widening the allowlist or logging a URL", async () => {
    const url = `https://unapproved.example/photo/${secret}?signature=${secret}`;
    let caught: unknown; try { await downloadDeliveryFile({ ...file, download_url: url }, AbortSignal.timeout(1000), hosts); } catch (error) { caught = error; }
    const result = photoFailureDiagnostic("download", caught, url);
    expect(result).toMatchObject({ failureStage: "url", reason: "url_policy", hostname: "unapproved.example", functionCode: "invalid-argument" });
    expect(JSON.stringify(result)).not.toContain(secret); expect(f.request).not.toHaveBeenCalled(); expect(f.lookup).not.toHaveBeenCalled();
  });
  it("reports private DNS rejection without logging the returned address", async () => {
    f.lookup.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    const result = await diagnostic(); expect(result).toMatchObject({ failureStage: "dns", reason: "dns_private", hostname: hosts[0] });
    expect(JSON.stringify(result)).not.toContain("169.254"); expect(f.request).not.toHaveBeenCalled();
  });
  it.each([302, 403, 404])("reports HTTP %s without redirects or raw response details", async (code) => {
    status = code; mime = `application/xml; secret=${secret}`;
    const result = await diagnostic(); expect(result).toMatchObject({ failureStage: "download", reason: "http_status", httpStatus: code, mime: "application/xml" });
    expect(JSON.stringify(result)).not.toContain(secret); expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("does not log unrecognized MIME or error messages", async () => {
    mime = `application/x-${secret}`;
    expect(await diagnostic()).toMatchObject({ reason: "response_mime", mime: "other" });
    requestError = Object.assign(new Error(file.download_url), { code: "ERR_TLS_CERT_ALTNAME_INVALID", stack: secret });
    const result = await diagnostic(); expect(result).toMatchObject({ reason: "network_error", networkCode: "ERR_TLS_CERT_ALTNAME_INVALID" });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("distinguishes DNS, empty response, image validation, authorization and recognition failures", async () => {
    f.lookup.mockRejectedValueOnce(Object.assign(new Error(secret), { code: "ENOTFOUND" }));
    expect(await diagnostic()).toMatchObject({ failureStage: "dns", reason: "dns_error", networkCode: "ENOTFOUND" });
    body = Buffer.alloc(0); expect(await diagnostic()).toMatchObject({ failureStage: "download", reason: "empty_body" });
    let imageError: unknown; try { await prepareDeliveryFile(Buffer.from(secret)); } catch (error) { imageError = error; }
    const image = photoFailureDiagnostic("prepare", imageError, file.download_url);
    expect(image).toMatchObject({ failureStage: "prepare", reason: "signature_invalid", hostname: hosts[0] });
    expect(photoFailureDiagnostic("authorization", new HttpsError("permission-denied", secret), file.download_url)).toMatchObject({ failureStage: "authorization", functionCode: "permission-denied" });
    const recognition = photoFailureDiagnostic("recognition", new Error(file.download_url), file.download_url);
    expect(recognition).toMatchObject({ failureStage: "recognition", reason: "unexpected", hostname: hosts[0] });
    expect(JSON.stringify([image, recognition])).not.toContain(secret);
  });
});
