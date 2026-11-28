import { build } from "esbuild";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { resolve, dirname, join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, "../..");
const historical = process.argv.includes("--before-tracking");
const output = join(root, historical ? "output/playwright/package-tracking/8fe5a37" : "output/playwright/camera-comparison/public");
function atBaseline(path) {
  const name = relative(root, path).replaceAll("\\", "/");
  return execFileSync("git", ["show", "8fe5a37:" + name], { cwd: root, maxBuffer: 4 * 1024 * 1024 });
}
// Replay the immutable sources with the same local dependencies without switching working trees.
const baselineSources = {
  name: "before-package-tracking",
  setup(builder) {
    builder.onLoad({ filter: /\.(?:ts|tsx|css)$/ }, args => {
      const name = relative(root, args.path).replaceAll("\\", "/");
      if (!/^(?:src|functions\/src|experiments\/camera-comparison)\//.test(name)) return;
      const loader = name.endsWith(".module.css") ? "local-css" : extname(name).slice(1);
      return { contents: atBaseline(args.path), loader, resolveDir: dirname(args.path) };
    });
  },
};
await mkdir(output, { recursive: true });
const result = await build({
  absWorkingDir: root, entryPoints: [join(folder, "entry.tsx")], outfile: join(output, "camera.js"),
  bundle: true, minify: true, format: "iife", jsx: "automatic", target: "es2022",
  loader: { ".module.css": "local-css" }, define: { "process.env.NODE_ENV": '"production"' }, metafile: true,
  plugins: [...(historical ? [baselineSources] : []), { name: "offline-photos", setup(builder) {
    builder.onResolve({ filter: /^@\/features\/auth\/private-client-state$/ }, () => ({ path: "blobs", namespace: "offline-check" }));
    builder.onLoad({ filter: /.*/, namespace: "offline-check" }, () => ({ contents:
      "export const registerPrivateBlobUrl = url => url; export const forgetPrivateBlobUrl = url => URL.revokeObjectURL(url);" }));
  } }],
});
assert.deepEqual(Object.keys(result.metafile.inputs).filter(name => /firebase|openai|scan-repository|inventory-repository/i.test(name)), []);
await Promise.all(["index.html", "shell.css"].map(async name => {
  const source = join(folder, name);
  await writeFile(join(output, name), historical ? atBaseline(source) : await readFile(source));
}));
assert.deepEqual((await readdir(output)).sort(), ["camera.css", "camera.js", "index.html", "shell.css"]);
console.log("카메라 비교용 정적 파일 4개를 준비했습니다.");
