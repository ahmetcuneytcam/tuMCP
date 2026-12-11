import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));

test("plugin manifests and the release-please manifest have the package.json version", () => {
  const { version } = read("package.json");
  for (const p of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", ".antigravity-plugin/plugin.json"]) {
    assert.equal(read(p).version, version, p);
  }
  assert.equal(read(".release-please-manifest.json")["."], version, ".release-please-manifest.json");
});
