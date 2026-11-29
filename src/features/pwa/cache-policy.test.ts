import { describe, expect, it } from "vitest";

import {
  PWA_CACHE_NAMES,
  isAppShellPath,
  isObsoleteOnnuriwayRuntimeCache,
  isPublicAssetPath,
  isSchoolThumbnailPath,
} from "./cache-policy";

describe("Phase 14 PWA cache allowlist", () => {
  it("only treats the root document as the app shell", () => {
    expect(isAppShellPath("/")).toBe(true);
    expect(isAppShellPath("/api/export")).toBe(false);
    expect(isAppShellPath("/__/functions/employeeLogin")).toBe(false);
  });

  it("allows hashed Next assets and explicit public PWA assets", () => {
    expect(isPublicAssetPath("/_next/static/chunks/app.js")).toBe(true);
    expect(isPublicAssetPath("/manifest.webmanifest")).toBe(true);
    expect(isPublicAssetPath("/favicon.ico")).toBe(true);
    expect(isPublicAssetPath("/icons/onnuriway-company-icon-512-v4.png")).toBe(true);
    expect(isPublicAssetPath("/brand/onnuri-food-logo.png")).toBe(true);
    expect(isPublicAssetPath("/brand/onnuri-food-logo-auth.webp")).toBe(true);
    expect(isPublicAssetPath("/brand/onway-motion-v1.1.mp4")).toBe(true);
    expect(isPublicAssetPath("/brand/onway-motion-v1.1.webp")).toBe(true);
    expect(isPublicAssetPath("/brand/unlisted-film.mp4")).toBe(false);
    expect(isPublicAssetPath("/ui/mode-glass-three-v2.webp")).toBe(true);
    expect(isPublicAssetPath("/ui/mode-glass-four-v2.webp")).toBe(true);
    expect(isPublicAssetPath("/ui/school-ceramic-building-v1.webp")).toBe(true);
    for (const name of ["search", "directory", "camera", "register"]) {
      expect(isPublicAssetPath(`/ui/customer-ceramic-${name}-v1.webp`)).toBe(true);
    }
    expect(isPublicAssetPath("/ui/unlisted-private.webp")).toBe(false);
    expect(isPublicAssetPath("/brand/unlisted-animation.webp")).toBe(false);
    expect(isPublicAssetPath("/brand/unlisted-still.png")).toBe(false);
    expect(isPublicAssetPath("/brand/unlisted-private-file.png")).toBe(false);
    expect(isPublicAssetPath("/api/sales/export")).toBe(false);
    expect(isPublicAssetPath("/delivery-photos/customer_1/evidence.webp")).toBe(false);
    expect(isPublicAssetPath("/google.firestore.v1.Firestore/Listen/channel")).toBe(false);
  });

  it("keeps the future thumbnail route narrow and same-origin compatible", () => {
    expect(isSchoolThumbnailPath("/school-thumbnails/school-1/main.webp")).toBe(true);
    expect(isSchoolThumbnailPath("/photos/original/private.jpg")).toBe(false);
    expect(isSchoolThumbnailPath("/delivery-photos/customer_1/thumbnail.webp")).toBe(false);
  });

  it("cleans only obsolete Onnuriway runtime caches", () => {
    expect(isObsoleteOnnuriwayRuntimeCache("app-shell-phase13")).toBe(true);
    expect(isObsoleteOnnuriwayRuntimeCache(PWA_CACHE_NAMES.appShell)).toBe(false);
    expect(isObsoleteOnnuriwayRuntimeCache("firebase-cache")).toBe(false);
  });
});
