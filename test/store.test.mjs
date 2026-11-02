import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CourseStore } from "../dist/store.js";

const tmp = () => mkdtemp(join(tmpdir(), "tumcp-test-"));
const open = (dest) => CourseStore.open(dest, 42, "Course");
const read = (store, path) => readFile(join(store.root, path), "utf8");

test("a file shared by two activities keeps the old content for the other one when it changes", async () => {
  const dest = await tmp();
  let store = await open(dest);
  await store.put("a", "s1", "slides.pdf", Buffer.from("v1"));
  await store.put("b", "s2", "slides.pdf", Buffer.from("v1"));
  assert.deepEqual(store.results.duplicate, ["s2/slides.pdf (same as s1/slides.pdf)"]);
  await store.save();

  store = await open(dest);
  await store.put("a", "s1", "slides.pdf", Buffer.from("v2"));
  assert.equal(await read(store, "s1/slides.pdf"), "v2");
  assert.equal(await read(store, "s2/slides.pdf"), "v1");
  await store.save();

  store = await open(dest);
  assert.equal(await store.put("b", "s2", "slides.pdf", Buffer.from("v1")), "s2/slides.pdf");
  assert.deepEqual(store.results.unchanged, ["s2/slides.pdf"]);
});

test("a new download never goes into an existing folder with the user's files", async () => {
  const dest = await tmp();
  await mkdir(join(dest, "Course"));
  await writeFile(join(dest, "Course", "README.md"), "my notes");
  const store = await open(dest);
  assert.equal(store.root, join(dest, "Course (42)"));
  assert.equal(await readFile(join(dest, "Course", "README.md"), "utf8"), "my notes");
});

test("the same course is found again in its folder", async () => {
  const dest = await tmp();
  const first = await open(dest);
  await first.save();
  assert.equal((await open(dest)).root, first.root);
});

test("index files edited by the user are left alone and reported", async () => {
  const dest = await tmp();
  let store = await open(dest);
  store.reserveIndex("README.md");
  await store.writeIndex("README.md", "generated 1");
  await store.save();
  await writeFile(join(store.root, "README.md"), "generated 1 + my notes");

  store = await open(dest);
  await store.writeIndex("README.md", "generated 2");
  assert.equal(await read(store, "README.md"), "generated 1 + my notes");
  assert.deepEqual(store.results.keptLocalEdits, ["README.md"]);
});

test("unedited index files are regenerated", async () => {
  const dest = await tmp();
  let store = await open(dest);
  await store.writeIndex("README.md", "generated 1");
  await store.save();
  store = await open(dest);
  await store.writeIndex("README.md", "generated 2");
  assert.equal(await read(store, "README.md"), "generated 2");
});

test("a downloaded file never takes the name of an index file", async () => {
  const store = await open(await tmp());
  store.reserveIndex("s1/_section.md");
  assert.equal(await store.put("a", "s1", "_section.md", Buffer.from("moodle file")), "s1/_section (2).md");
});

test("a user's file at a duplicate's reserved path is not overwritten", async () => {
  const dest = await tmp();
  let store = await open(dest);
  await store.put("a", "s1", "notes.pdf", Buffer.from("v1"));
  await store.put("b", "s2", "notes.pdf", Buffer.from("v1"));
  await store.save();
  await mkdir(join(store.root, "s2"), { recursive: true });
  await writeFile(join(store.root, "s2", "notes.pdf"), "mine");

  store = await open(dest);
  const path = await store.put("b", "s2", "notes.pdf", Buffer.from("v2"));
  assert.equal(await read(store, "s2/notes.pdf"), "mine");
  assert.equal(await read(store, path), "v2");
});

test("a file that changed on Moodle is replaced in place (git keeps the old version)", async () => {
  const dest = await tmp();
  let store = await open(dest);
  await store.put("a", "s1", "sheet.pdf", Buffer.from("v1"));
  await store.save();

  store = await open(dest);
  await store.put("a", "s1", "sheet.pdf", Buffer.from("v2"));
  assert.equal(await read(store, "s1/sheet.pdf"), "v2");
  assert.deepEqual(await readdir(join(store.root, "s1")), ["sheet.pdf"]);
  assert.deepEqual(store.results.updated, ["s1/sheet.pdf"]);
});

test("a file too large for the history keeps its old version as a copy", async () => {
  const dest = await tmp();
  let store = await CourseStore.open(dest, 42, "Course", [], 1);
  await store.put("a", "s1", "sheet.pdf", Buffer.from("v1"));
  await store.save();

  store = await CourseStore.open(dest, 42, "Course", [], 1);
  await store.put("a", "s1", "sheet.pdf", Buffer.from("v2"));
  assert.equal(await read(store, "s1/sheet.pdf"), "v2");
  const old = (await readdir(join(store.root, "s1"))).find((n) => n.startsWith("sheet (old "));
  assert.match(old, /^sheet \(old \d{4}-\d{2}-\d{2}\)\.pdf$/);
  assert.equal(await read(store, `s1/${old}`), "v1");

  await store.put("a", "s1", "sheet.pdf", Buffer.from("v3"));
  const olds = (await readdir(join(store.root, "s1"))).filter((n) => n.startsWith("sheet (old "));
  assert.equal(olds.length, 2, "a second change on the same day gets its own copy");
});

test("an earlier download elsewhere is reused without creating the new folder", async () => {
  const dest = await tmp();
  const first = await CourseStore.open(dest, 42, "Course");
  await first.save();
  const again = await CourseStore.open(join(dest, "SoSe 2026"), 42, "Course", [dest]);
  assert.equal(again.root, first.root);
  assert.deepEqual(await readdir(dest), ["Course"]);
});
