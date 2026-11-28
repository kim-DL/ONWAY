import { describe, expect, it, vi } from "vitest";
import { cameraChoices, openCamera } from "./camera-stream";

describe("camera negotiation", () => {
  const stream = {} as MediaStream;
  it("keeps the selected rear lens from 4K through FHD to a basic request", async () => {
    const rejected = new DOMException("size", "OverconstrainedError");
    const getUserMedia = vi.fn().mockRejectedValueOnce(rejected).mockRejectedValueOnce(rejected).mockResolvedValue(stream);
    const media = { getUserMedia, getSupportedConstraints: () => ({ focusMode: true }) } as unknown as MediaDevices;
    expect(await openCamera(media, "rear", "detail", () => true)).toBe(stream);
    const base = { deviceId: { exact: "rear" }, facingMode: { ideal: "environment" } };
    const continuous = { focusMode: { ideal: "continuous" } };
    expect(getUserMedia.mock.calls.map(([request]) => request)).toEqual([
      { audio: false, video: { ...base, ...continuous, width: { ideal: 3840 }, height: { ideal: 2160 } } },
      { audio: false, video: { ...base, ...continuous, width: { ideal: 1920 }, height: { ideal: 1080 } } },
      { audio: false, video: base },
    ]);
  });
  it("respects denied permission and skips unadvertised focus and unneeded retries", async () => {
    const denied = new DOMException("no permission", "NotAllowedError");
    const getUserMedia = vi.fn().mockRejectedValueOnce(denied).mockResolvedValue(stream);
    const media = { getUserMedia } as unknown as MediaDevices;
    await expect(openCamera(media, "", "detail", () => true)).rejects.toBe(denied);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(await openCamera(media, "", "fhd", () => true)).toBe(stream);
    expect(getUserMedia.mock.lastCall?.[0].video).toEqual({ facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } });
  });
  it("requests access to real zoom without choosing a magnification", async () => {
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const media = { getUserMedia, getSupportedConstraints: () => ({ zoom: true, focusMode: true }) } as unknown as MediaDevices;
    await openCamera(media, "", "detail", () => true);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: false, video: { facingMode: { ideal: "environment" },
      width: { ideal: 3840 }, height: { ideal: 2160 }, zoom: true, focusMode: { ideal: "continuous" } } });
  });
  it("retains ordinary camera access when an already-authorized camera withholds zoom", async () => {
    const denied = new DOMException("zoom denied", "NotAllowedError");
    const getUserMedia = vi.fn().mockRejectedValueOnce(denied).mockResolvedValue(stream);
    const media = { getUserMedia, getSupportedConstraints: () => ({ zoom: true }) } as unknown as MediaDevices;
    vi.stubGlobal("navigator", { permissions: { query: async () => ({ state: "granted" }) } });
    try {
      expect(await openCamera(media, "", "fhd", () => true)).toBe(stream);
      expect(getUserMedia.mock.calls[0]![0].video.zoom).toBe(true);
      expect(getUserMedia.mock.calls[1]![0].video).not.toHaveProperty("zoom");
    } finally { vi.unstubAllGlobals(); }
  });
  it("stops retrying if the user closes while a rejected request is pending", async () => {
    let active = true;
    const getUserMedia = vi.fn(async () => {
      active = false;
      throw new DOMException("size", "OverconstrainedError");
    });
    await expect(openCamera({ getUserMedia } as unknown as MediaDevices, "", "detail", () => active)).rejects.toMatchObject({ name: "AbortError" });
    expect(getUserMedia).toHaveBeenCalledOnce();
  });
  it("lists available rear lenses after permission and omits known front cameras and microphones", async () => {
    const enumerateDevices = async () => [
      { kind: "videoinput", deviceId: "front", label: "전면" },
      { kind: "videoinput", deviceId: "facing", label: "Lens 1", getCapabilities: () => ({ facingMode: ["user"] }) },
      { kind: "videoinput", deviceId: "main", label: "후면 광각" },
      { kind: "videoinput", deviceId: "another", label: "" },
      { kind: "audioinput", deviceId: "microphone" },
    ];
    const choices = await cameraChoices({ enumerateDevices } as unknown as MediaDevices, { getSettings: () => ({ deviceId: "main" }) } as MediaStreamTrack);
    expect(choices).toEqual([{ id: "main", label: "후면 광각" }, { id: "another", label: "카메라 2" }]);
  });
});
