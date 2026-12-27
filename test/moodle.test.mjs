import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The session file is in the home directory, so use a temporary one before the module is loaded.
const home = await mkdtemp(join(tmpdir(), "tumcp-test-"));
process.env.HOME = process.env.USERPROFILE = home;
await mkdir(join(home, ".tumcp"));
await writeFile(join(home, ".tumcp", "session.json"), JSON.stringify({ cookie: "SECRET", sesskey: "k", savedAt: "" }));
const { moodleFetch } = await import("../dist/moodle.js");
after(() => rm(home, { recursive: true, force: true }));

function mockFetch(t, respond = () => new Response("ok")) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url: String(url), cookie: init.headers.Cookie });
    return respond(String(url));
  });
  return requests;
}

test("sends the session cookie to Moodle", async (t) => {
  const requests = mockFetch(t);
  await moodleFetch("/my/");
  assert.deepEqual(requests, [{ url: "https://www.moodle.tum.de/my/", cookie: "MoodleSession=SECRET" }]);
});

test("never sends the session cookie to another site or over plain http", async (t) => {
  const requests = mockFetch(t);
  for (const url of [
    "https://evil.example/mod_forum/attachment/1/x.pdf",
    "https://www.moodle.tum.de.evil.example/mod_forum/attachment/1/x.pdf",
    "//evil.example/mod_forum/attachment/1/x.pdf",
    "http://www.moodle.tum.de/mod_forum/attachment/1/x.pdf",
  ]) {
    await assert.rejects(moodleFetch(url), /outside Moodle/, url);
  }
  assert.deepEqual(requests, []);
});

test("doesn't follow a redirect to another site or to plain http", async (t) => {
  for (const location of ["https://evil.example/", "http://www.moodle.tum.de/my/"]) {
    const requests = mockFetch(t, () => new Response(null, { status: 302, headers: { location } }));
    await assert.rejects(moodleFetch("/mod/resource/view.php?id=1"), /outside Moodle/, location);
    assert.equal(requests.length, 1);
    t.mock.restoreAll();
  }
});
