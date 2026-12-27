import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry, RegistryDamagedError } from "../dist/registry.js";

test("remembers where each course was downloaded", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "tumcp-test-")), "courses.json");
  const registry = await Registry.load(file);
  assert.equal(registry.get(100001), undefined);
  const record = { name: "DWT", destination: "/u", folder: "/u/SoSe 2026/DWT", extras: ["forums"], lastSynced: "2026-11-02T00:00:00Z" };
  registry.set(100001, record);
  await registry.save();
  assert.deepEqual((await Registry.load(file)).get(100001), record);
  assert.ok(JSON.parse(await readFile(file, "utf8")).courses["100001"]);
});

test("a missing record file starts empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-test-"));
  assert.equal((await Registry.load(join(dir, "nope.json"))).get(1), undefined);
});

test("a damaged record file is reported and left untouched", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-test-"));
  const file = join(dir, "courses.json");
  for (const content of ['{"courses": {"1": ', '{"courses": []}']) {
    await writeFile(file, content);
    await assert.rejects(Registry.load(file), (e) => e instanceof RegistryDamagedError && /Fix or delete it/.test(e.message));
    assert.equal(await readFile(file, "utf8"), content);
  }
  assert.deepEqual(await readdir(dir), ["courses.json"]);
});

test("two downloads saving at the same time both keep their course", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "tumcp-test-")), "courses.json");
  const a = await Registry.load(file);
  const b = await Registry.load(file);
  const record = (name) => ({ name, destination: "/u", folder: `/u/${name}`, extras: [], lastSynced: "2026-11-02T00:00:00Z" });
  await Promise.all([a.update(1, record("A")), b.update(2, record("B"))]);
  const saved = await Registry.load(file);
  assert.equal(saved.get(1)?.name, "A");
  assert.equal(saved.get(2)?.name, "B");
});
