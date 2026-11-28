import { build } from "esbuild";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, "../..");
const output = join(root, "output/playwright/camera-comparison/public");
await mkdir(output, { recursive: true });
const result = await build({
  absWorkingDir: root, entryPoints: [join(folder, "entry.tsx")], outfile: join(output, "camera.js"),
  bundle: true, minify: true, format: "iife", jsx: "automatic", target: "es2022",
  loader: { ".module.css": "local-css" }, define: { "process.env.NODE_ENV": '"production"' }, metafile: true,
  plugins: [{ name: "offline-photos", setup(builder) {
    builder.onResolve({ filter: /^@\/features\/auth\/private-client-state$/ }, () => ({ path: "blobs", namespace: "offline-check" }));
    builder.onLoad({ filter: /.*/, namespace: "offline-check" }, () => ({ contents:
      "export const registerPrivateBlobUrl = url => url; export const forgetPrivateBlobUrl = url => URL.revokeObjectURL(url);" }));
  } }],
});
assert.deepEqual(Object.keys(result.metafile.inputs).filter(name => /firebase|openai|scan-repository|inventory-repository/i.test(name)), []);
await Promise.all(["index.html", "shell.css"].map(name => copyFile(join(folder, name), join(output, name))));
assert.deepEqual((await readdir(output)).sort(), ["camera.css", "camera.js", "index.html", "shell.css"]);
console.log("카메라 비교용 정적 파일 4개를 준비했습니다.");
