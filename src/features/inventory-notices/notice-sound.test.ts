import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoticeSound } from "./notice-sound";

const start = vi.fn();
const stop = vi.fn();
const resume = vi.fn().mockResolvedValue(undefined);
const close = vi.fn().mockResolvedValue(undefined);
const connect = vi.fn();
const disconnect = vi.fn();
const setValueAtTime = vi.fn();
const exponentialRampToValueAtTime = vi.fn();

function setup() {
  const audio = {
    state: "running",
    currentTime: 1,
    destination: {},
    resume,
    close,
    createOscillator: () => ({ frequency: { setValueAtTime }, connect, disconnect, start, stop }),
    createGain: () => ({ gain: { setValueAtTime, exponentialRampToValueAtTime }, connect, disconnect }),
  };
  const doc = { visibilityState: "visible", hasFocus: vi.fn(() => true) };
  const AudioContext = vi.fn(function () { return audio; });
  vi.stubGlobal("AudioContext", AudioContext);
  vi.stubGlobal("document", doc);
  return { audio, doc, AudioContext, sound: createNoticeSound() };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("foreground stock notice audio", () => {
  it("does not create audio before unlocking; plays a short, bounded chime after unlocking", () => {
    const { AudioContext, sound } = setup();
    sound.play();
    expect(AudioContext).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    sound.unlock();
    sound.play();
    expect(start).toHaveBeenCalledWith(1);
    expect(stop).toHaveBeenCalledWith(1.23);
  });

  it("skips hidden and unfocused windows without queueing sound", () => {
    const { doc, sound } = setup();
    sound.unlock();
    doc.visibilityState = "hidden";
    sound.play();
    doc.visibilityState = "visible";
    doc.hasFocus.mockReturnValue(false);
    sound.play();
    expect(start).not.toHaveBeenCalled();
    doc.hasFocus.mockReturnValue(true);
    expect(start).not.toHaveBeenCalled();
    sound.play();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("coalesces a short burst but plays a later alert", () => {
    const { audio, sound } = setup();
    sound.unlock();
    sound.play();
    audio.currentTime = 1.2;
    sound.play();
    audio.currentTime = 1.6;
    sound.play();
    expect(start.mock.calls).toEqual([[1], [1.6]]);
  });

  it("does not replay blocked audio later and releases the context", () => {
    const { audio, sound } = setup();
    audio.state = "suspended";
    sound.unlock();
    sound.play();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    audio.state = "running";
    expect(start).not.toHaveBeenCalled();
    sound.dispose();
    expect(close).toHaveBeenCalledTimes(1);
    sound.play();
    expect(start).not.toHaveBeenCalled();
  });

  it("tolerates a browser without Web Audio", () => {
    const { sound } = setup();
    vi.stubGlobal("AudioContext", undefined);
    expect(() => { sound.unlock(); sound.play(); sound.dispose(); }).not.toThrow();
  });
});
