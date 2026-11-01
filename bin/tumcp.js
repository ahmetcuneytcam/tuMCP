#!/usr/bin/env node
// Portable launcher for any MCP client: installs runtime deps on first run, then starts the server.
// All output except the MCP protocol must go to stderr, since stdout carries JSON-RPC.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Also reinstall when an update added dependencies that an existing node_modules lacks.
const { dependencies = {} } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const missing = Object.keys(dependencies).some((d) => !existsSync(join(root, "node_modules", d, "package.json")));

if (missing) {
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
