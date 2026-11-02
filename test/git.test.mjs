import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitSync } from "../dist/git.js";
import { CourseStore } from "../dist/store.js";

const tmp = () => mkdtemp(join(tmpdir(), "tumcp-test-"));
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
const log = (dir) => git(dir, "log", "--format=%s").trim().split("\n");
const files = (dir) => git(dir, "ls-files").trim().split("\n").filter(Boolean);

/** One sync: opens the course, runs `fn` on the store, saves and commits like downloadCourse does. */
async function sync(dest, fn, limit) {
  const store = await CourseStore.open(dest, 42, "Course", [], limit);
  await fn(store);
  await store.save();
  const committed = await commitSync(store.root, {
    tracked: store.trackedPaths(),
    written: store.writtenPaths(),
    message: (first) => (first ? "First download" : "Sync"),
    limit,
  });
  return { store, committed };
}

test("the first sync makes a repo and a commit; a sync without changes makes none", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, async (s) => {
    await s.put("a", "s1", "slides.pdf", Buffer.from("v1"));
    await s.writeIndex("README.md", "readme");
  });
  assert.deepEqual(log(store.root), ["First download"]);
  assert.deepEqual(files(store.root), [".gitignore", "README.md", "s1/slides.pdf"]);

  const again = await sync(dest, async (s) => {
    await s.put("a", "s1", "slides.pdf", Buffer.from("v1"));
    await s.writeIndex("README.md", "readme");
  });
  assert.equal(again.committed, false);
  assert.deepEqual(log(store.root), ["First download"]);
});

test("a file changed on Moodle is replaced, and its old version is in the history", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, (s) => s.put("a", "s1", "sheet.md", Buffer.from("v1")));
  const next = await sync(dest, (s) => s.put("a", "s1", "sheet.md", Buffer.from("v2")));
  assert.deepEqual(next.store.results.updated, ["s1/sheet.md"]);
  assert.deepEqual(await readdir(join(store.root, "s1")), ["sheet.md"]);
  assert.equal(git(store.root, "show", "HEAD:s1/sheet.md"), "v2");
  assert.equal(git(store.root, "show", "HEAD~1:s1/sheet.md"), "v1");
});

test("a file over the limit is ignored, and its old version is kept as a copy", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, (s) => s.put("big", "s1", "video.mp4", Buffer.from("0123456789")), 5);
  assert.deepEqual(files(store.root), [".gitignore"]);
  assert.match(await readFile(join(store.root, ".gitignore"), "utf8"), /^\/s1\/video\.mp4$/m);

  await sync(dest, (s) => s.put("big", "s1", "video.mp4", Buffer.from("abcdefghij")), 5);
  const names = await readdir(join(store.root, "s1"));
  assert.equal(names.length, 2);
  assert.ok(names.some((n) => /^video \(old \d{4}-\d{2}-\d{2}\)\.mp4$/.test(n)));
});

test("a file that grows over the limit leaves the history", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, (s) => s.put("a", "s1", "notes.pdf", Buffer.from("small")), 8);
  assert.ok(files(store.root).includes("s1/notes.pdf"));
  await sync(dest, (s) => s.put("a", "s1", "notes.pdf", Buffer.from("much larger now")), 8);
  assert.ok(!files(store.root).includes("s1/notes.pdf"));
  assert.equal(git(store.root, "show", "HEAD~1:s1/notes.pdf"), "small");
});

test("the user's notes and own .gitignore lines are kept out of the tool's commits", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, (s) => s.put("a", "s1", "slides.pdf", Buffer.from("v1")));
  await writeFile(join(store.root, "my notes.md"), "mine");
  await writeFile(join(store.root, ".gitignore"), "*.tmp\n" + (await readFile(join(store.root, ".gitignore"), "utf8")));

  await sync(dest, (s) => s.put("b", "s1", "more.pdf", Buffer.from("new")));
  assert.ok(!files(store.root).includes("my notes.md"));
  assert.match(await readFile(join(store.root, ".gitignore"), "utf8"), /^\*\.tmp$/m);
  assert.equal(git(store.root, "show", "HEAD:.gitignore").split("\n")[0], "*.tmp");
});

test("a downloaded file the user edited is not committed", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, (s) => s.put("a", "s1", "sheet.md", Buffer.from("from moodle")));
  await writeFile(join(store.root, "s1", "sheet.md"), "from moodle + my answers");
  await sync(dest, async (s) => {
    // Unchanged on Moodle (what a 304 Not Modified does).
    s.unchanged("a");
    await s.put("b", "s1", "other.md", Buffer.from("new"));
  });
  assert.equal(git(store.root, "show", "HEAD:s1/sheet.md"), "from moodle");
  assert.match(git(store.root, "status", "--porcelain"), /M s1\/sheet\.md/);
});

test("an edited file that also changed on Moodle keeps the user's version as a copy", async () => {
  const dest = await tmp();
  const { store } = await sync(dest, (s) => s.put("a", "s1", "sheet.md", Buffer.from("v1")));
  await writeFile(join(store.root, "s1", "sheet.md"), "v1 + my answers");
  await sync(dest, (s) => s.put("a", "s1", "sheet.md", Buffer.from("v2")));
  const names = await readdir(join(store.root, "s1"));
  const old = names.find((n) => n.startsWith("sheet (old "));
  assert.equal(await readFile(join(store.root, "s1", old), "utf8"), "v1 + my answers");
  assert.equal(await readFile(join(store.root, "s1", "sheet.md"), "utf8"), "v2");
});

test("a download from before git starts its history with everything already there", async () => {
  const dest = await tmp();
  const store = await CourseStore.open(dest, 42, "Course");
  await store.put("a", "s1", "slides.pdf", Buffer.from("v1"));
  await store.save();
  const { committed } = await sync(dest, async () => {});
  assert.equal(committed, true);
  assert.deepEqual(files(store.root), [".gitignore", "s1/slides.pdf"]);
});
