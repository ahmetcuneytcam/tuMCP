#!/usr/bin/env node
// Portable launcher for any MCP client: in a git checkout it installs runtime deps on first run, then starts the server.
// All output except the MCP protocol must go to stderr, since stdout carries JSON-RPC.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Look for a dependency the way Node resolves packages: in node_modules of root and every parent directory.
// npm and npx hoist dependencies next to the package (…/node_modules/<dep>), not into it.
const hasDep = (dep) => {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules", dep, "package.json"))) return true;
    if (dirname(dir) === dir) return false;
  }
};

// Also reinstall when an update added dependencies that an existing node_modules lacks.
const { dependencies = {} } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const missing = Object.keys(dependencies).filter((d) => !hasDep(d));

if (missing.length) {
  // Installed by npm/npx: npm manages the dependencies, never run `npm ci` inside its tree.
  if (root.split(sep).includes("node_modules")) {
    console.error(`tumcp: missing dependencies (${missing.join(", ")}); reinstall it, e.g. \`npx -y tumcp-server@latest\``);
    process.exit(1);
  }
  console.error("tumcp: installing dependencies…");
  const res = spawnSync("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: root,
    stdio: ["ignore", process.stderr, process.stderr],
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    console.error("tumcp: `npm ci` failed; run it manually in", root);
    process.exit(1);
  }
}

await import("../dist/index.js");
