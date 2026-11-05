import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { sleep as sleepFor } from "./util.js";

/*
 * Downloads a VOD HLS stream (what TUM-Live's player plays) into one MP4: the segments are fetched here and joined in
 * order, then ffmpeg remuxes the local file without re-encoding. ffmpeg never sees a URL, so the signed playlist
 * (its jwt) never shows up in a process list, and no error here includes it.
 */

const SEGMENT_CONCURRENCY = 3;
const SEGMENT_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 60_000;

export class FfmpegMissingError extends Error {
  constructor() {
    super(
      "Downloading lectures from the stream needs ffmpeg. Install it (macOS: `brew install ffmpeg`; " +
        "Windows: `winget install ffmpeg`; Linux: e.g. `sudo apt install ffmpeg`) and try again.",
    );
  }
}

/** Thrown for anything that goes wrong in a stream download. Never includes a URL. */
export class HlsError extends Error {}

export type ParsedPlaylist = { kind: "master"; variant: string } | { kind: "media"; segments: string[] };

const attributes = (line: string) =>
  Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map((m) => [m[1], m[2].replace(/^"|"$/g, "")]));

/**
 * Reads an HLS playlist. A master playlist gives its highest-bandwidth variant; a media playlist gives its segment
 * URLs (with the init segment first, for fMP4 streams). Relative URIs are resolved against `url`.
 */
export function parsePlaylist(text: string, url: string): ParsedPlaylist {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") throw new HlsError("TUM-Live did not send a video playlist.");
  const base = new URL(url);
  // Signed playlists carry their token in the query (`?jwt=`); relative URIs without a query of their own need it too.
  const resolve = (uri: string) => {
    const u = new URL(uri, base);
    if (!u.search && u.origin === base.origin) u.search = base.search;
    return u.href;
  };

  if (lines.some((l) => l.startsWith("#EXT-X-STREAM-INF:"))) {
    let best: { bandwidth: number; uri: string } | undefined;
    for (const [i, line] of lines.entries()) {
      if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
      const uri = lines[i + 1];
      if (!uri || uri.startsWith("#")) continue;
      const bandwidth = Number(attributes(line).BANDWIDTH) || 0;
      if (!best || bandwidth > best.bandwidth) best = { bandwidth, uri };
    }
    if (!best) throw new HlsError("The video playlist lists no streams.");
    return { kind: "master", variant: resolve(best.uri) };
  }

  const key = lines.find((l) => l.startsWith("#EXT-X-KEY:"));
  if (key && attributes(key).METHOD !== "NONE") throw new HlsError("The stream is encrypted and can't be downloaded.");
  if (!lines.includes("#EXT-X-ENDLIST") && !lines.includes("#EXT-X-PLAYLIST-TYPE:VOD")) {
    throw new HlsError("This is a live stream, not a recording.");
  }
  const segments: string[] = [];
  const map = lines.find((l) => l.startsWith("#EXT-X-MAP:"));
  if (map && attributes(map).URI) segments.push(resolve(attributes(map).URI));
  segments.push(...lines.filter((l) => !l.startsWith("#")).map(resolve));
  if (segments.length === 0) throw new HlsError("The recording has no video segments.");
  return { kind: "media", segments };
}

export interface HlsOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (done: number, total: number) => void;
  /** Test hook: false keeps the joined stream at `path` instead of remuxing it with ffmpeg. */
  remux?: boolean;
  /** MP4 metadata tags, e.g. `{ comment, copyright }`, written while remuxing. */
  metadata?: Record<string, string>;
}

async function fetchText(fetchImpl: typeof fetch, url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (e) {
    throw new HlsError(`Could not load the video playlist: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new HlsError(
      res.status === 401 || res.status === 403
        ? "TUM-Live refused the stream (no access, or the link expired)."
        : `Loading the video playlist failed: HTTP ${res.status}.`,
    );
  }
  return res.text();
}

/** Downloads the HLS recording at `url` to `path` (an .mp4), via temporary files next to it. */
export async function downloadHls(url: string, path: string, o: HlsOptions = {}): Promise<void> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? sleepFor;

  let playlist = parsePlaylist(await fetchText(fetchImpl, url), url);
  if (playlist.kind === "master") {
    const variant = playlist.variant;
    playlist = parsePlaylist(await fetchText(fetchImpl, variant), variant);
    if (playlist.kind !== "media") throw new HlsError("The video playlist is nested too deeply.");
  }
  const segments = playlist.segments;

  const controller = new AbortController();
  const fetchSegment = async (i: number): Promise<Uint8Array> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetchImpl(segments[i], {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
        if (!res.ok) {
          await res.body?.cancel();
          throw new HlsError(`HTTP ${res.status}`);
        }
        return new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        if (controller.signal.aborted || attempt >= SEGMENT_RETRIES) {
          const reason = e instanceof HlsError ? e.message : e instanceof Error ? e.name : String(e);
          throw new HlsError(`Video segment ${i + 1} of ${segments.length} failed (${reason}).`);
        }
        await sleep(1000 * 3 ** attempt);
      }
    }
  };

  const joined = o.remux === false ? `${path}.part` : `${path}.stream.part`;
  try {
    // A few segments load at once; they are written strictly in order.
    const pending: Promise<Uint8Array>[] = [];
    let next = 0;
    const startNext = () => {
      if (next >= segments.length) return;
      const p = fetchSegment(next);
      p.catch(() => {}); // Rejections are handled when the segment's turn comes.
      pending[next++] = p;
    };
    for (let k = 0; k < SEGMENT_CONCURRENCY; k++) startNext();
    await pipeline(async function* () {
      for (let i = 0; i < segments.length; i++) {
        const data = await pending[i];
        delete pending[i];
        startNext();
        o.onProgress?.(i + 1, segments.length);
        yield data;
      }
    }, createWriteStream(joined));

    if (o.remux === false) {
      await rename(joined, path);
      return;
    }
    await remux(joined, `${path}.part`, o.metadata);
    await rename(`${path}.part`, path);
  } catch (e) {
    controller.abort();
    await rm(`${path}.part`, { force: true });
    throw e instanceof HlsError || e instanceof FfmpegMissingError
      ? e
      : new HlsError(`The stream download failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await rm(`${path}.stream.part`, { force: true });
  }
}

function ffmpeg(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr = (stderr + d).slice(-2000)));
    child.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOENT" ? new FfmpegMissingError() : e));
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

/** Throws FfmpegMissingError when ffmpeg isn't installed. */
export async function ensureFfmpeg(): Promise<void> {
  const { code } = await ffmpeg(["-version"]);
  if (code !== 0) throw new FfmpegMissingError();
}

/** Copies the joined stream into an MP4 container without re-encoding. */
async function remux(input: string, output: string, metadata: Record<string, string> = {}): Promise<void> {
  const { code, stderr } = await ffmpeg([
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", input,
    "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart",
    ...Object.entries(metadata).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]),
    "-f", "mp4", output,
  ]);
  if (code !== 0) throw new HlsError(`ffmpeg could not convert the stream: ${stderr.trim().split("\n").pop() ?? ""}`);
}
