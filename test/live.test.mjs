import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  berlinDateTime,
  downloadFile,
  DownloadError,
  downloadLectures,
  downloadsOffMessage,
  lectureFileNames,
  liveSemester,
  parseLectures,
  ALLOW_STREAM_ENV,
  STREAM_DOCS_URL,
  STREAM_NOTICE,
  streamAllowed,
  streamPlaylists,
  writeStreamNotice,
} from "../dist/live.js";

test("liveSemester maps labels and short forms to TUM-Live's year and term", () => {
  assert.deepEqual(liveSemester("WiSe 2025/2026"), { year: 2025, term: "W", label: "WiSe 2025/2026" });
  assert.deepEqual(liveSemester("W25/26"), { year: 2025, term: "W", label: "WiSe 2025/2026" });
  assert.deepEqual(liveSemester("SoSe 2026"), { year: 2026, term: "S", label: "SoSe 2026" });
  assert.throws(() => liveSemester("next term"), /Unknown semester/);
});

test("liveSemester defaults to the current semester like TUM-Live", () => {
  assert.equal(liveSemester(undefined, new Date("2026-11-02T12:00:00Z")).label, "WiSe 2026/2027");
  assert.equal(liveSemester(undefined, new Date("2027-02-15T12:00:00Z")).label, "WiSe 2026/2027");
  assert.equal(liveSemester(undefined, new Date("2026-05-15T12:00:00Z")).label, "SoSe 2026");
  // 1 April in Munich is still 31 March in UTC.
  assert.equal(liveSemester(undefined, new Date("2026-03-31T22:30:00Z")).label, "SoSe 2026");
});

test("berlinDateTime formats in Munich local time", () => {
  assert.equal(berlinDateTime("2026-10-21T08:15:00Z"), "2026-10-21 10:15");
  assert.equal(berlinDateTime(undefined), "");
});

const course = {
  slug: "gad",
  name: "Grundlagen: Algorithmen und Datenstrukturen",
  downloadsEnabled: true,
  streams: [
    {
      id: 12,
      name: "Sorting",
      start: "2026-10-28T08:15:00Z",
      end: "2026-10-28T09:45:00Z",
      recording: true,
      downloads: [
        { friendlyName: "Combined", downloadUrl: "https://edge.example/vod/a.m3u8?jwt=x&download=1" },
        { friendlyName: "Presentation", downloadUrl: "https://edge.example/vod/b.m3u8?jwt=x&download=1" },
      ],
    },
    {
      id: 11,
      name: "",
      start: "2026-10-21T08:15:00Z",
      end: "2026-10-21T09:45:00Z",
      duration: 5400,
      recording: true,
      playlistUrl: "https://edge.example/vod/11/COMB/playlist.m3u8?jwt=x",
      playlistUrlPres: "",
      playlistUrlCam: "https://edge.example/vod/11/CAM/playlist.m3u8?jwt=x",
    },
    { id: 13, name: "Planned", start: "2026-11-04T09:15:00Z", end: "2026-11-04T10:45:00Z" },
    { id: 14, name: "Live", start: "2026-11-02T09:15:00Z", recording: true, liveNow: true },
  ],
};

test("parseLectures keeps recordings only, oldest first, with their views", () => {
  assert.deepEqual(parseLectures(course), [
    { streamId: 11, title: "Lecture", start: "2026-10-21 10:15", durationMin: 90, views: [], streamViews: ["Combined", "Camera"] },
    {
      streamId: 12,
      title: "Sorting",
      start: "2026-10-28 09:15",
      durationMin: 90,
      views: ["Combined", "Presentation"],
      streamViews: [],
    },
  ]);
});

test("lectureFileNames always includes the start time, and the stream id only for exact duplicates", () => {
  const lectures = [
    { streamId: 1, title: "Intro", start: "2026-10-21 10:15", views: [] },
    { streamId: 2, title: "Lecture", start: "2026-10-22 10:15", views: [] },
    { streamId: 3, title: "Lecture", start: "2026-10-22 14:00", views: [] },
    { streamId: 4, title: "a/b: c?", start: "2026-10-23 10:15", views: [] },
    { streamId: 5, title: "Lecture", start: "2026-10-22 14:00", views: [] },
    { streamId: 6, title: "Extra", start: "", views: [] },
    { streamId: 7, title: "Extra", start: "", views: [] },
  ];
  const names = lectureFileNames(lectures, "Combined");
  assert.equal(names.get(1), "2026-10-21 10.15 – Intro (Combined).mp4");
  assert.equal(names.get(2), "2026-10-22 10.15 – Lecture (Combined).mp4");
  assert.equal(names.get(3), "2026-10-22 14.00 – Lecture [3] (Combined).mp4");
  assert.equal(names.get(5), "2026-10-22 14.00 – Lecture [5] (Combined).mp4");
  assert.equal(names.get(4), "2026-10-23 10.15 – a_b_ c_ (Combined).mp4");
  assert.equal(names.get(6), "undated – Extra [6] (Combined).mp4");
  assert.equal(names.get(7), "undated – Extra [7] (Combined).mp4");
  // A name doesn't change when another lecture on the same day is added later.
  assert.equal(lectureFileNames(lectures.slice(0, 1), "Combined").get(1), names.get(1));
});

async function tempDir() {
  return mkdtemp(join(tmpdir(), "tumcp-live-"));
}

test("downloadFile retries while the edge is busy, then writes the file", async () => {
  const dir = await tempDir();
  try {
    const waits = [];
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      if (calls === 1) return new Response("busy", { status: 503, headers: { "Retry-After": "60" } });
      return new Response("video-bytes", { headers: { "Content-Length": "11" } });
    };
    const path = join(dir, "a.mp4");
    const bytes = await downloadFile("https://edge.example/x", path, {
      fetchImpl,
      sleep: async (ms) => void waits.push(ms),
    });
    assert.equal(bytes, 11);
    assert.deepEqual(waits, [60_000]);
    assert.equal(await readFile(path, "utf8"), "video-bytes");
    assert.deepEqual(await readdir(dir), ["a.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadFile leaves no file behind on a refusal or a short body, and never reports the URL", async () => {
  const dir = await tempDir();
  try {
    const path = join(dir, "a.mp4");
    const secret = "https://edge.example/x?jwt=SECRET";
    await assert.rejects(
      downloadFile(secret, path, { fetchImpl: async () => new Response("no", { status: 403 }) }),
      (e) => e instanceof DownloadError && /refused/.test(e.message) && !e.message.includes("SECRET"),
    );
    await assert.rejects(
      downloadFile(secret, path, {
        fetchImpl: async () => new Response("short", { headers: { "Content-Length": "100" } }),
      }),
      /incomplete/,
    );
    await writeFile(join(dir, "keep.txt"), "");
    assert.deepEqual(await readdir(dir), ["keep.txt"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadFile asks for an unencoded body and accepts an encoded one without a size mismatch", async () => {
  const dir = await tempDir();
  try {
    let asked;
    const fetchImpl = async (_url, init) => {
      asked = new Headers(init?.headers).get("accept-encoding");
      // Decoded body (11 bytes) is longer than the encoded Content-Length.
      return new Response("video-bytes", { headers: { "Content-Length": "5", "Content-Encoding": "gzip" } });
    };
    const path = join(dir, "a.mp4");
    assert.equal(await downloadFile("https://edge.example/x", path, { fetchImpl }), 11);
    assert.equal(asked, "identity");
    assert.equal(await readFile(path, "utf8"), "video-bytes");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("streamPlaylists maps the player's playlists to views", () => {
  assert.deepEqual(streamPlaylists(course.streams[1]), {
    Combined: "https://edge.example/vod/11/COMB/playlist.m3u8?jwt=x",
    Camera: "https://edge.example/vod/11/CAM/playlist.m3u8?jwt=x",
  });
  assert.deepEqual(streamPlaylists(course.streams[0]), {});
});

test("saving from the stream needs TUMCP_ALLOW_STREAM=1 from the user", () => {
  assert.equal(streamAllowed({}), false);
  assert.equal(streamAllowed({ TUMCP_ALLOW_STREAM: "true" }), false);
  assert.equal(streamAllowed({ TUMCP_ALLOW_STREAM: "1" }), true);
});

test("parseLectures leaves out streamViews when saving from the stream isn't allowed", () => {
  const lectures = parseLectures(course, { streams: false });
  assert.equal(lectures.length, 2);
  for (const l of lectures) assert.equal("streamViews" in l, false);
  assert.deepEqual(lectures[0].views, []);
});

test("downloadLectures refuses fromStream without the user's opt-in, before any network or login", async () => {
  const saved = process.env.TUMCP_ALLOW_STREAM;
  delete process.env.TUMCP_ALLOW_STREAM;
  try {
    await assert.rejects(
      downloadLectures({ course: "gad", streamIds: [11], view: "Combined", destination: tmpdir(), fromStream: true }),
      (e) => /turned off/.test(e.message) && /TUMCP_ALLOW_STREAM=1/.test(e.message) && /Don't change/.test(e.message),
    );
  } finally {
    if (saved !== undefined) process.env.TUMCP_ALLOW_STREAM = saved;
  }
});

test("downloadsOffMessage only offers fromStream when the user allowed it", () => {
  const off = downloadsOffMessage("GAD", "WiSe 2026/2027", false);
  assert.doesNotMatch(off, /fromStream/);
  assert.match(off, /Nothing was downloaded/);
  assert.match(off, /turning it on is up to\s+the user/);
  assert.match(downloadsOffMessage("GAD", "WiSe 2026/2027", true), /`fromStream: true`/);
});

test("writeStreamNotice writes the notice and merges the file list", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-notice-"));
  try {
    await writeStreamNotice(dir, ["b.mp4", "a.mp4"]);
    await writeStreamNotice(dir, ["c.mp4", "a.mp4"]);
    const text = await readFile(join(dir, "NOTICE.txt"), "utf8");
    assert.ok(text.startsWith(STREAM_NOTICE));
    assert.match(text, /- a\.mp4\n- b\.mp4\n- c\.mp4\n$/);
    await writeStreamNotice(dir, ["a.mp4"]);
    assert.equal(await readFile(join(dir, "NOTICE.txt"), "utf8"), text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the README quotes the stream notice and documents the opt-in exactly as the code uses them", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes(`> ${STREAM_NOTICE}`));
  assert.ok(readme.includes("## Saving lectures with downloads turned off"));
  assert.ok(STREAM_DOCS_URL.endsWith("#saving-lectures-with-downloads-turned-off"));
  assert.ok(readme.includes(`${ALLOW_STREAM_ENV}=1`));
});
