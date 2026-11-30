import { launchFilmPath, launchStillPath } from "@/lib/launch-logo-assets";

export const PWA_CACHE_VERSION = "phase35";

export const PWA_CACHE_NAMES = {
  appShell: `app-shell-${PWA_CACHE_VERSION}`,
  publicAssets: `public-assets-${PWA_CACHE_VERSION}`,
  schoolThumbnails: `school-thumbnails-${PWA_CACHE_VERSION}`,
} as const;

const PUBLIC_ASSET_PATHS = new Set([
  "/favicon.ico",
  "/manifest.webmanifest",
  "/icons/onnuriway-company-icon-192-v4.png",
  "/icons/onway-motion-v1.1-192.png",
  "/icons/onway-motion-v1.1-512.png",
  "/icons/onway-motion-v1.1-maskable-512.png",
  "/icons/onway-motion-v1.1-apple-180.png",
  "/brand/onnuri-food-logo.png",
  "/brand/onnuri-food-logo-auth.webp",
  launchFilmPath,
  launchStillPath,
  "/ui/mode-glass-three-v2.webp",
  "/ui/mode-glass-four-v2.webp",
  "/ui/customer-ceramic-search-v1.webp",
  "/ui/customer-ceramic-directory-v1.webp",
  "/ui/customer-ceramic-camera-v1.webp",
  "/ui/customer-ceramic-register-v1.webp",
  "/ui/school-ceramic-building-v1.webp",
]);

export function isAppShellPath(pathname: string) {
  return pathname === "/";
}

export function isPublicAssetPath(pathname: string) {
  return pathname.startsWith("/_next/static/") || PUBLIC_ASSET_PATHS.has(pathname);
}

export function isSchoolThumbnailPath(pathname: string) {
  return pathname.startsWith("/school-thumbnails/");
}

export function isKnownRuntimeCacheName(cacheName: string) {
  return Object.values(PWA_CACHE_NAMES).includes(cacheName as (typeof PWA_CACHE_NAMES)[keyof typeof PWA_CACHE_NAMES]);
}

export function isObsoleteOnnuriwayRuntimeCache(cacheName: string) {
  return /^(app-shell|public-assets|school-thumbnails)-phase\d+$/.test(cacheName)
    && !isKnownRuntimeCacheName(cacheName);
}
