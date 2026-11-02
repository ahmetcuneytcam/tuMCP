import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../dist/registry.js";

test("remembers where each course was downloaded", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "tumcp-test-")), "courses.json");
  const registry = await Registry.load(file);
  assert.equal(registry.get(116767), undefined);
  const record = { name: "DWT", destination: "/u", folder: "/u/SoSe 2026/DWT", extras: ["forums"], lastSynced: "2026-11-02T00:00:00Z" };
  registry.set(116767, record);
  await registry.save();
  assert.deepEqual((await Registry.load(file)).get(116767), record);
  assert.ok(JSON.parse(await readFile(file, "utf8")).courses["116767"]);
});

test("a missing or broken record file starts empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-test-"));
  assert.equal((await Registry.load(join(dir, "nope.json"))).get(1), undefined);
});
