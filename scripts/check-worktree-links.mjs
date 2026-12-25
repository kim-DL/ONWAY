// Run from a checkout, even before npm ci. Never walk through a directory link.
import { execFileSync } from "node:child_process";
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

function outside(root, path) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--all")) {
  throw new Error("Usage: node scripts/check-worktree-links.mjs [--all]");
}
const roots = args.length
  ? git("worktree", "list", "--porcelain", "-z").split("\0")
    .filter(line => line.startsWith("worktree ")).map(line => resolve(line.slice(9)))
  : [resolve(git("rev-parse", "--show-toplevel").trimEnd())];

let failed = 0;
let checked = 0;
function warn(root, path, reason) {
  failed++;
  console.error(`[${basename(resolve(root, ".."))}/${basename(root)}] ${relative(root, path) || "."} (${reason})`);
}

async function inspect(root, dir) {
  const next = [];
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        checked++;
        try {
          const dest = resolve(dir, await readlink(path));
          if (outside(root, dest)) warn(root, path, "external link");
          else if (!outside(dest, dir)) warn(root, path, "link to ancestor");
          else if (outside(root, await realpath(path))) warn(root, path, "indirect external link");
        } catch (err) {
          warn(root, path, err.code ?? "unresolved link");
        }
      } else if (entry.isDirectory() && entry.name !== ".git") {
        next.push(path);
      }
    }
  } catch (err) {
    warn(root, dir, err.code ?? "unreadable directory");
  }
  return next;
}

for (const root of roots) {
  try {
    if (!(await lstat(root)).isDirectory()) {
      warn(root, root, "not a physical checkout");
      continue;
    }
  } catch (err) {
    warn(root, root, err.code ?? "missing checkout");
    continue;
  }
  const pending = [root];
  while (pending.length) {
    const batch = pending.splice(-4);
    const groups = await Promise.all(batch.map(dir => inspect(root, dir)));
    for (const children of groups) pending.push(...children);
  }
}
console.log(`Checked ${roots.length} worktree(s), ${checked} link(s), ${failed} issue(s).`);
if (failed) process.exitCode = 1;
