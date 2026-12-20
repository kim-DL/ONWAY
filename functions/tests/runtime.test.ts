import { createRequire } from "node:module";
import { register } from "tsx/cjs/api";
import { expect, it, vi } from "vitest";

const readTargets = [
  "getCustomerCatalogVersion", "listCustomers",
  "getDeliveryPhotoRoute", "getDeliveryPhotoDay", "listDeliveryPhotos",
  "getInventoryContext", "listInventoryProducts",
];

it("loads the original read handlers without MCP or image processing and keeps full discovery for other targets", () => {
  vi.stubEnv("FUNCTIONS_EMULATOR", "true");
  vi.stubEnv("GCLOUD_PROJECT", "demo-onnuriway");
  // Exercise the CommonJS entry with Node resolution, including the real
  // .js imports of TypeScript sources, before the Functions build exists.
  const stop = register();
  const load = createRequire(import.meta.url);
  const runtime = load.resolve("../src/runtime.cts");
  const entry = (target?: string) => {
    vi.stubEnv("FUNCTION_TARGET", target);
    delete load.cache[runtime];
    return load(runtime) as Record<string, unknown>;
  };
  try {
    const handlers = readTargets.map((name) => {
      const selected = entry(name);
      expect(Object.keys(selected)).toEqual([name]);
      expect(selected[name]).toBeTypeOf("function");
      return selected[name];
    });
    expect(Object.keys(load.cache).some(path => /node_modules[\\/](?:sharp|@modelcontextprotocol)[\\/]/.test(path))).toBe(false);
    const index = load("../src/index.ts");
    expect(entry()).toBe(index);
    expect(entry("saveCustomer")).toBe(index);
    expect(entry("unrecognized")).toBe(index);
    readTargets.forEach((name, i) => expect(handlers[i]).toBe(index[name]));
  } finally {
    delete load.cache[runtime];
    stop();
    vi.unstubAllEnvs();
  }
}, 20_000);
