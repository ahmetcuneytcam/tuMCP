import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadHls, HlsError, parsePlaylist } from "../dist/hls.js";

const BASE = "https://edge.example/vod/1/STREAM_VERSION_COMBINED/playlist.m3u8?jwt=SECRET";

const media = (n, extra = "#EXT-X-PLAYLIST-TYPE:VOD") =>
  ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:21", extra]
    .concat(Array.from({ length: n }, (_, i) => [`#EXTINF:20.0,`, `${String(i).padStart(5, "0")}.ts?jwt=SECRET`]).flat())
    .join("\n");

test("parsePlaylist resolves segments of a media playlist, keeping their query", () => {
  const p = parsePlaylist(media(2), BASE);
  assert.deepEqual(p, {
    kind: "media",
    segments: [
      "https://edge.example/vod/1/STREAM_VERSION_COMBINED/00000.ts?jwt=SECRET",
      "https://edge.example/vod/1/STREAM_VERSION_COMBINED/00001.ts?jwt=SECRET",
    ],
  });
});

test("parsePlaylist passes the playlist's token on to relative URIs without a query", () => {
  const text = ["#EXTM3U", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXTINF:20.0,", "a.ts", "#EXTINF:20.0,", "b.ts?x=1",
    "#EXTINF:20.0,", "https://cdn.example/c.ts", "#EXT-X-ENDLIST"].join("\n");
  assert.deepEqual(parsePlaylist(text, BASE).segments, [
    "https://edge.example/vod/1/STREAM_VERSION_COMBINED/a.ts?jwt=SECRET",
    "https://edge.example/vod/1/STREAM_VERSION_COMBINED/b.ts?x=1",
    "https://cdn.example/c.ts",
  ]);
  const master = ["#EXTM3U", "#EXT-X-STREAM-INF:BANDWIDTH=1", "chunklist.m3u8"].join("\n");
  assert.equal(parsePlaylist(master, BASE).variant, "https://edge.example/vod/1/STREAM_VERSION_COMBINED/chunklist.m3u8?jwt=SECRET");
});

test("parsePlaylist picks the highest-bandwidth variant of a master playlist", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360",
    "low/index.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,CODECS="avc1.640028,mp4a.40.2"',
    "high/index.m3u8",
  ].join("\n");
  assert.deepEqual(parsePlaylist(master, BASE), {
    kind: "master",
    variant: "https://edge.example/vod/1/STREAM_VERSION_COMBINED/high/index.m3u8?jwt=SECRET",
  });
});

test("parsePlaylist puts an fMP4 init segment first", () => {
  const p = parsePlaylist(media(1, '#EXT-X-MAP:URI="init.mp4"\n#EXT-X-ENDLIST'), BASE);
  assert.equal(p.segments[0], "https://edge.example/vod/1/STREAM_VERSION_COMBINED/init.mp4?jwt=SECRET");
  assert.equal(p.segments.length, 2);
});

test("parsePlaylist rejects encrypted, live and non-playlist input", () => {
  assert.throws(() => parsePlaylist(media(1, '#EXT-X-ENDLIST\n#EXT-X-KEY:METHOD=AES-128,URI="k"'), BASE), /encrypted/);
  assert.throws(() => parsePlaylist(media(1, ""), BASE), /live stream/);
  assert.throws(() => parsePlaylist("<html>login</html>", BASE), HlsError);
});

/** A fake edge: the playlist, then segments answered after random delays (so they finish out of order). */
function fakeEdge(n, { failOnce = new Set(), alwaysFail = new Set() } = {}) {
  const calls = new Map();
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith(".m3u8")) return new Response(media(n));
    const i = Number(u.pathname.match(/(\d+)\.ts$/)[1]);
    calls.set(i, (calls.get(i) ?? 0) + 1);
    await new Promise((r) => setTimeout(r, Math.random() * 10));
    if (alwaysFail.has(i) || (failOnce.has(i) && calls.get(i) === 1)) return new Response("", { status: 500 });
    return new Response(`[${i}]`);
  };
  return { fetchImpl, calls };
}

const noSleep = async () => {};

test("downloadHls writes segments in order and retries a failed one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-hls-"));
  try {
    const { fetchImpl, calls } = fakeEdge(8, { failOnce: new Set([3]) });
    const progress = [];
    const path = join(dir, "a.mp4");
    await downloadHls(BASE, path, { fetchImpl, sleep: noSleep, remux: false, onProgress: (d, t) => progress.push(`${d}/${t}`) });
    assert.equal(await readFile(path, "utf8"), "[0][1][2][3][4][5][6][7]");
    assert.equal(calls.get(3), 2);
    assert.equal(progress.at(-1), "8/8");
    assert.deepEqual(await readdir(dir), ["a.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadHls leaves nothing behind when a segment keeps failing, and never reports the URL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-hls-"));
  try {
    const { fetchImpl } = fakeEdge(6, { alwaysFail: new Set([4]) });
    await assert.rejects(
      downloadHls(BASE, join(dir, "a.mp4"), { fetchImpl, sleep: noSleep, remux: false }),
      (e) => e instanceof HlsError && /segment 5 of 6/.test(e.message) && !e.message.includes("SECRET"),
    );
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("downloadHls remuxes a real MPEG-TS stream to MP4", { skip: !hasFfmpeg && "ffmpeg not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "tumcp-hls-"));
  try {
    const ts = join(dir, "src.ts");
    const made = spawnSync("ffmpeg", [
      "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=10",
      "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-c:a", "aac", "-f", "mpegts", ts,
    ]);
    assert.equal(made.status, 0, made.stderr?.toString());
    const data = await readFile(ts);
    const half = Math.floor(data.length / 188 / 2) * 188;
    const parts = [data.subarray(0, half), data.subarray(half)];
    const fetchImpl = async (url) =>
      url.includes(".m3u8") ? new Response(media(2)) : new Response(parts[Number(new URL(url).pathname.match(/(\d+)\.ts$/)[1])]);
    const out = join(dir, "out.mp4");
    await downloadHls(BASE, out, { fetchImpl, sleep: noSleep, metadata: { comment: "personal use only", copyright: "the lecturer" } });
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0", out]);
    assert.match(probe.stdout.toString(), /mp4/);
    const tags = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags=comment,copyright", "-of", "json", out]);
    assert.deepEqual(JSON.parse(tags.stdout.toString()).format.tags, { comment: "personal use only", copyright: "the lecturer" });
    assert.deepEqual((await readdir(dir)).sort(), ["out.mp4", "src.ts"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
