import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { DATA_DIR, openChrome } from "./auth.js";
import { downloadHls, ensureFfmpeg, FfmpegMissingError, HlsError } from "./hls.js";
import { semesterFolder, semesterKey } from "./semester.js";
import { sanitize } from "./store.js";
import { exists, sleep as sleepFor, withLock } from "./util.js";

/*
 * TUM-Live (live.rbg.tum.de) runs TUM-Dev/gocast. Its REST API (/api/v2) authenticates with the `jwt` cookie set by
 * the TUM Shibboleth (SAML) login. A course's recordings come with signed download URLs on the edge server, which
 * remuxes the recording to an MP4 itself, but only when the lecturer has enabled downloads for the course.
 * The cookie and the signed URLs are never part of a tool's result or error.
 */

export const LIVE_URL = "https://live.rbg.tum.de";
const SESSION_FILE = join(DATA_DIR, "live.json");
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const API_TIMEOUT_MS = 30_000;
/** The edge remuxes the whole recording before it sends the first byte. */
const HEADERS_TIMEOUT_MS = 10 * 60 * 1000;
/** Abort a download when no data arrives for this long. */
const STALL_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_BUSY_RETRIES = 5;
/** Signed download URLs are valid for 7 hours; fetch new ones well before. */
const URL_REFRESH_MS = 60 * 60 * 1000;

/** The environment variable with which the user allows saving lectures from the stream. */
export const ALLOW_STREAM_ENV = "TUMCP_ALLOW_STREAM";
export const STREAM_DOCS_URL = "https://github.com/ahmetcuneytcam/tuMCP#saving-lectures-with-downloads-turned-off";

/**
 * Whether the user enabled saving lectures whose lecturer turned downloads off. It is read from the environment the
 * MCP client starts tuMCP with, so it can't be turned on through a tool call; the user is meant to set it in their
 * client configuration.
 */
export function streamAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ALLOW_STREAM_ENV] === "1";
}

/** Shown in every report with stream copies, written to NOTICE.txt and the README. */
export const STREAM_NOTICE =
  "These lectures were saved from the TUM-Live stream although the lecturer did not offer a download. They are " +
  "protected by copyright (the lecturer and TUM hold the rights) and are only for your own study: do not share, " +
  "upload or publish them, not even in part.";

/** Written into each stream copy's MP4 metadata. */
export const STREAM_FILE_METADATA = {
  comment: "Saved from the TUM-Live stream without an official download. For personal study only; do not share, upload or publish.",
  copyright: "The lecturer and Technical University of Munich. All rights reserved.",
};

const NOTICE_FILE = "NOTICE.txt";
const NOTICE_LIST_HEADER = "Files saved from the stream:";

/** Writes or updates NOTICE.txt in a course folder: the notice and every stream copy saved there so far. */
export async function writeStreamNotice(folder: string, names: string[]): Promise<void> {
  const path = join(folder, NOTICE_FILE);
  const known = new Set<string>();
  const old = await readFile(path, "utf8").catch(() => "");
  const list = old.split(NOTICE_LIST_HEADER)[1];
  for (const line of list?.split("\n") ?? []) if (line.startsWith("- ")) known.add(line.slice(2).trim());
  for (const n of names) known.add(n);
  const body =
    `${STREAM_NOTICE}\n\n${NOTICE_LIST_HEADER}\n` +
    [...known].sort().map((n) => `- ${n}`).join("\n") +
    "\n";
  if (body !== old) await writeFile(path, body);
}

export const VIEWS = ["Combined", "Camera", "Presentation"] as const;
export type View = (typeof VIEWS)[number];

export class LiveNotAuthenticatedError extends Error {
  constructor() {
    super("Not logged in to TUM-Live or the session expired. Call the `liveLogin` tool.");
  }
}

interface LiveSession {
  cookie: string;
  /** When the cookie expires, ISO date, if known. */
  expires?: string;
  savedAt: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Login and API

/** Opens Chrome for the TUM Shibboleth login on TUM-Live and stores the resulting session cookie. */
export async function liveLogin(): Promise<void> {
  const context = await openChrome();
  try {
    // The profile keeps cookies between logins; an old jwt may no longer be accepted, so only a new one counts.
    await context.clearCookies({ name: "jwt" });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${LIVE_URL}/saml/out`);
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    let rejected: string | undefined;
    for (;;) {
      const jwt = (await context.cookies(LIVE_URL)).find((c) => c.name === "jwt" && c.value && c.value !== rejected);
      if (jwt && !(await cookieAccepted(jwt.value))) rejected = jwt.value;
      else if (jwt) {
        const session: LiveSession = {
          cookie: jwt.value,
          ...(jwt.expires > 0 && { expires: new Date(jwt.expires * 1000).toISOString() }),
          savedAt: new Date().toISOString(),
        };
        await writeFile(SESSION_FILE, JSON.stringify(session, null, 2), { mode: 0o600 });
        return;
      }
      if (page.isClosed()) throw new Error("The login window was closed before the TUM-Live login finished.");
      if (Date.now() > deadline) throw new Error("The TUM-Live login timed out. Call `liveLogin` to try again.");
      await page.waitForTimeout(1000).catch(() => {});
    }
  } finally {
    await context.close().catch(() => {});
  }
}

/** False only when TUM-Live rejects the cookie; a network problem doesn't count against it. */
async function cookieAccepted(cookie: string): Promise<boolean> {
  try {
    await liveApi("/courses/enrolled", semesterParams(liveSemester()), cookie);
    return true;
  } catch (e) {
    return !(e instanceof LiveNotAuthenticatedError);
  }
}

async function getCookie(): Promise<string> {
  let session: LiveSession;
  try {
    session = JSON.parse(await readFile(SESSION_FILE, "utf8")) as LiveSession;
  } catch {
    throw new LiveNotAuthenticatedError();
  }
  if (!session.cookie || (session.expires && Date.parse(session.expires) <= Date.now())) {
    throw new LiveNotAuthenticatedError();
  }
  return session.cookie;
}

/** GET on the TUM-Live API (path below /api/v2). Errors never include the cookie. */
export async function liveApi<T>(path: string, params: Record<string, string> = {}, cookie?: string): Promise<T> {
  const url = new URL(`/api/v2${path}`, LIVE_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Cookie: `jwt=${cookie ?? (await getCookie())}`, Accept: "application/json" },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof LiveNotAuthenticatedError) throw e;
    throw new Error(`Could not reach TUM-Live: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status === 401) {
    await res.body?.cancel();
    throw new LiveNotAuthenticatedError();
  }
  if (!res.ok) {
    const message = await res
      .json()
      .then((b: { message?: string }) => b.message)
      .catch(() => undefined);
    throw new Error(`TUM-Live request failed (${path}): HTTP ${res.status}${message ? ` – ${message}` : ""}`);
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------------------------------------------
// Semesters, courses and lectures

export interface LiveSemester {
  year: number;
  /** "S" or "W", as TUM-Live names terms. */
  term: "S" | "W";
  /** As Moodle and listCourses show it, e.g. "WiSe 2025/2026". */
  label: string;
}

const labelOf = (year: number, term: "S" | "W") => (term === "S" ? `SoSe ${year}` : `WiSe ${year}/${year + 1}`);

/** "WiSe 2025/2026", "W25/26", "SoSe 2026", … → TUM-Live's year and term. Without input, the current semester. */
export function liveSemester(text?: string, now = new Date()): LiveSemester {
  if (text === undefined || text.trim() === "") {
    // TUM-Live's own rule (tools/tum GetCurrentSemester): April to September is the summer semester.
    const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(now).split("-").map(Number);
    const term = m >= 4 && m < 10 ? "S" : "W";
    const year = term === "W" && m < 4 ? y - 1 : y;
    return { year, term, label: labelOf(year, term) };
  }
  const key = semesterKey(text);
  if (!key) throw new Error(`Unknown semester "${text}". Use e.g. "WiSe 2025/2026" or "SoSe 2026".`);
  const term = key[0] as "S" | "W";
  const year = Number(key.slice(1));
  return { year, term, label: labelOf(year, term) };
}

export interface ApiDownload {
  friendlyName?: string;
  downloadUrl?: string;
}

export interface ApiStream {
  id?: number;
  name?: string;
  start?: string;
  end?: string;
  duration?: number;
  recording?: boolean;
  liveNow?: boolean;
  downloads?: ApiDownload[];
  /** Signed HLS playlists the player uses, also when downloads are disabled. */
  playlistUrl?: string;
  playlistUrlPres?: string;
  playlistUrlCam?: string;
}

/** The stream's HLS playlist per view. */
export function streamPlaylists(s: ApiStream): Partial<Record<View, string>> {
  return {
    ...(s.playlistUrl && { Combined: s.playlistUrl }),
    ...(s.playlistUrlPres && { Presentation: s.playlistUrlPres }),
    ...(s.playlistUrlCam && { Camera: s.playlistUrlCam }),
  };
}

export interface ApiCourse {
  id?: number;
  name?: string;
  slug?: string;
  semester?: { year?: number; teachingTerm?: string };
  downloadsEnabled?: boolean;
  streams?: ApiStream[];
}

export interface Lecture {
  streamId: number;
  title: string;
  /** Start in Munich local time, `YYYY-MM-DD HH:MM`. */
  start: string;
  durationMin?: number;
  /** Downloadable versions, e.g. ["Combined", "Presentation"]. Empty when the course has downloads disabled. */
  views: string[];
  /** Versions available from the stream (downloadLecture with `fromStream`); only when the user allowed it. */
  streamViews?: string[];
}

const berlinFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** An ISO timestamp as Munich local time, `YYYY-MM-DD HH:MM`. */
export function berlinDateTime(iso: string | undefined): string {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(time) ? "" : berlinFormat.format(time);
}

/**
 * The course's recordings (not planned or live streams), oldest first. `streams: false` leaves out what could be
 * saved from the stream, for when the user hasn't allowed it.
 */
export function parseLectures(course: ApiCourse, { streams = true }: { streams?: boolean } = {}): Lecture[] {
  return (course.streams ?? [])
    .filter((s) => s.id && s.recording && !s.liveNow)
    .sort((a, b) => Date.parse(a.start ?? "") - Date.parse(b.start ?? ""))
    .map((s) => {
      const end = Date.parse(s.end ?? "");
      const seconds = s.duration || (end - Date.parse(s.start ?? "")) / 1000;
      return {
        streamId: s.id!,
        title: s.name?.trim() || "Lecture",
        start: berlinDateTime(s.start),
        ...(seconds > 0 && { durationMin: Math.round(seconds / 60) }),
        views: (s.downloads ?? []).filter((d) => d.downloadUrl && d.friendlyName).map((d) => d.friendlyName!),
        ...(streams && { streamViews: Object.keys(streamPlaylists(s)) }),
      };
    });
}

/**
 * File names for a course's lectures in one view, by stream id: "2026-10-21 14.00 – Title (Combined).mp4". A name
 * never depends on other lectures, except that lectures with the same start and title get their stream id too:
 * "2026-10-21 14.00 – Title [1234] (Combined).mp4".
 */
export function lectureFileNames(lectures: Lecture[], view: string): Map<number, string> {
  const stem = (l: Lecture) => sanitize(`${l.start.replace(":", ".") || "undated"} – ${l.title}`, 150);
  const count = new Map<string, number>();
  for (const l of lectures) count.set(stem(l), (count.get(stem(l)) ?? 0) + 1);
  const names = new Map<number, string>();
  for (const l of lectures) {
    const s = stem(l);
    names.set(l.streamId, `${count.get(s)! > 1 ? `${s} [${l.streamId}]` : s} (${view}).mp4`);
  }
  return names;
}

const semesterParams = (s: LiveSemester) => ({ year: String(s.year), term: s.term });

async function getCourse(slug: string, semester: LiveSemester, cookie: string): Promise<ApiCourse> {
  const res = await liveApi<{ course?: ApiCourse }>(`/courses/${encodeURIComponent(slug)}`, semesterParams(semester), cookie);
  if (!res.course) throw new Error(`TUM-Live course "${slug}" not found in ${semester.label}.`);
  return res.course;
}

export interface LiveCourse {
  slug: string;
  name: string;
  downloadsEnabled: boolean;
  lectures: Lecture[];
}

export interface LectureListing {
  semester: string;
  courses: LiveCourse[];
  /** Courses that could not be loaded; the others are still listed. */
  failed?: { slug: string; error: string }[];
}

/** The user's TUM-Live courses of a semester with their recordings. */
export async function listLectures(semesterText?: string, slug?: string): Promise<LectureListing> {
  const semester = liveSemester(semesterText);
  const cookie = await getCookie();
  let slugs: string[];
  if (slug) {
    slugs = [slug];
  } else {
    // TUM-Live enrolls users from TUMonline; courses the user pinned on the website count too.
    const [enrolled, pinned] = await Promise.all([
      liveApi<{ courses?: ApiCourse[] }>("/courses/enrolled", semesterParams(semester), cookie),
      liveApi<{ courses?: ApiCourse[] }>("/courses/pinned", {}, cookie),
    ]);
    const courses = [
      ...(enrolled.courses ?? []),
      ...(pinned.courses ?? []).filter((c) => c.semester?.year === semester.year && c.semester?.teachingTerm === semester.term),
    ];
    slugs = [...new Set(courses.map((c) => c.slug).filter((s): s is string => !!s))];
  }
  const results = await Promise.allSettled(slugs.map((s) => getCourse(s, semester, cookie)));
  if (results.length > 0 && results.every((r) => r.status === "rejected" && r.reason instanceof LiveNotAuthenticatedError)) {
    throw new LiveNotAuthenticatedError();
  }
  const courses: LiveCourse[] = [];
  const failed: { slug: string; error: string }[] = [];
  for (const [i, r] of results.entries()) {
    const s = slugs[i];
    if (r.status === "rejected") {
      failed.push({ slug: s, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
      continue;
    }
    courses.push({
      slug: r.value.slug ?? s,
      name: r.value.name ?? s,
      downloadsEnabled: !!r.value.downloadsEnabled,
      lectures: parseLectures(r.value, { streams: streamAllowed() }),
    });
  }
  return { semester: semester.label, courses, ...(failed.length > 0 && { failed }) };
}

// ---------------------------------------------------------------------------------------------------------------
// Downloads

export interface FileDownloadOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onBytes?: (received: number, total: number | undefined) => void;
  headersTimeoutMs?: number;
  stallTimeoutMs?: number;
}

/** Thrown for answers that won't change on a retry. Never includes the (signed) URL. */
export class DownloadError extends Error {}

/**
 * Downloads `url` to `path` via `path.part`, so a file at `path` is always complete. Waits and retries while the
 * edge server is busy (503 with Retry-After). Returns the number of bytes written.
 */
export async function downloadFile(url: string, path: string, o: FileDownloadOptions = {}): Promise<number> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? sleepFor;
  const part = `${path}.part`;
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    let timer = setTimeout(() => controller.abort(), o.headersTimeoutMs ?? HEADERS_TIMEOUT_MS);
    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), o.stallTimeoutMs ?? STALL_TIMEOUT_MS);
    };
    try {
      let res: Response;
      try {
        // No compression: the size check below compares with Content-Length, which counts the encoded bytes.
        res = await fetchImpl(url, { headers: { "Accept-Encoding": "identity" }, signal: controller.signal });
      } catch (e) {
        if (controller.signal.aborted) throw new DownloadError("TUM-Live did not start sending the video in time.");
        throw new DownloadError(`Could not reach TUM-Live: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (res.status === 503 && attempt < MAX_BUSY_RETRIES) {
        await res.body?.cancel();
        clearTimeout(timer);
        const seconds = Number(res.headers.get("retry-after"));
        await sleep(Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds : 60, 300) * 1000);
        continue;
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        if (res.status === 503) throw new DownloadError("TUM-Live is busy with other downloads. Try again later.");
        if (res.status === 403 || res.status === 401) {
          throw new DownloadError("TUM-Live refused the download (not allowed, or the link expired).");
        }
        throw new DownloadError(`TUM-Live answered HTTP ${res.status}.`);
      }
      const length = Number(res.headers.get("content-length"));
      const encoding = res.headers.get("content-encoding");
      const identity = !encoding || encoding.toLowerCase() === "identity";
      const total = identity && Number.isFinite(length) && length > 0 ? length : undefined;
      let received = 0;
      resetTimer();
      try {
        await pipeline(
          Readable.fromWeb(res.body as WebReadableStream<Uint8Array>),
          async function* (source: AsyncIterable<Buffer>) {
            for await (const chunk of source) {
              resetTimer();
              received += chunk.length;
              o.onBytes?.(received, total);
              yield chunk;
            }
          },
          createWriteStream(part),
        );
      } catch (e) {
        await rm(part, { force: true });
        if (controller.signal.aborted) throw new DownloadError("The download stalled: no data arrived for minutes.");
        throw new DownloadError(`The download broke off: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (total !== undefined && received !== total) {
        await rm(part, { force: true });
        throw new DownloadError(`The download is incomplete (${received} of ${total} bytes).`);
      }
      await rename(part, path);
      return received;
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface LectureDownloadOptions {
  /** TUM-Live course slug, from listLectures. */
  course: string;
  semester?: string;
  /** The lectures to download; leave out with `all`. */
  streamIds?: number[];
  /** Download every recording of the course. */
  all?: boolean;
  view: View;
  destination: string;
  /** For lectures without an official download: download the stream the player plays (needs ffmpeg). */
  fromStream?: boolean;
  onProgress?: (done: number, total: number, message: string) => void;
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** Downloads lectures of one course to <destination>/<semester>/<course>/ and returns a report. */
export async function downloadLectures(o: LectureDownloadOptions): Promise<string> {
  const allowStream = streamAllowed();
  // The tool doesn't offer `fromStream` then; this guards every other caller.
  if (o.fromStream && !allowStream) {
    throw new Error(
      `Saving lectures from the stream is turned off. It can't be turned on through this tool; that's up to the user (${ALLOW_STREAM_ENV}=1 in their ` +
        `MCP client configuration, see ${STREAM_DOCS_URL}). Don't change that setting for them. Nothing was downloaded.`,
    );
  }
  const semester = liveSemester(o.semester);
  const cookie = await getCookie();
  let course = await getCourse(o.course, semester, cookie);
  let fetchedAt = Date.now();
  const courseName = course.name ?? o.course;
  if (!course.downloadsEnabled && !o.fromStream) {
    return downloadsOffMessage(courseName, semester.label, allowStream);
  }

  const ids = o.all ? parseLectures(course).map((l) => l.streamId) : [...new Set(o.streamIds ?? [])];
  if (ids.length === 0) return `"${courseName}" (${semester.label}) has no recordings yet. Nothing was downloaded.`;

  const folder = join(o.destination, semesterFolder(semester.label), sanitize(courseName));
  // Two calls writing the same files would corrupt them; a later call waits and then skips what the first one saved.
  return withLock(`live:${folder}`, async () => {
    await mkdir(folder, { recursive: true });

    const added: string[] = [];
    const fromStream: string[] = [];
    const streamNames: string[] = [];
    const skipped: string[] = [];
    const notes: string[] = [];
    const errors: string[] = [];
    let stopped: string | undefined;
    let ffmpegChecked = false;

    // Parsed once per course fetch, not per lecture.
    let lectures = new Map<number, Lecture>();
    let names = new Map<string, Map<number, string>>();
    const parse = () => {
      lectures = new Map(parseLectures(course).map((l) => [l.streamId, l]));
      names = new Map();
    };
    const fileName = (view: string, id: number) => {
      if (!names.has(view)) names.set(view, lectureFileNames([...lectures.values()], view));
      return names.get(view)!.get(id)!;
    };
    parse();

    for (const [i, id] of ids.entries()) {
      if (Date.now() - fetchedAt > URL_REFRESH_MS) {
        try {
          course = await getCourse(o.course, semester, cookie);
        } catch (e) {
          stopped = stopReason(e, ids.length - i);
          break;
        }
        fetchedAt = Date.now();
        parse();
      }
      const lecture = lectures.get(id);
      const stream = course.streams?.find((s) => s.id === id);
      if (!lecture || !stream) {
        errors.push(`${id}: no recording with this id in "${courseName}" (${semester.label})`);
        continue;
      }
      const label = `${lecture.start} ${lecture.title}`;

      // The official MP4 when there is one, else (if allowed) the stream.
      const downloads = stream.downloads ?? [];
      const official =
        downloads.find((d) => d.friendlyName === o.view && d.downloadUrl) ??
        downloads.find((d) => d.friendlyName === "Combined" && d.downloadUrl) ??
        downloads.find((d) => d.friendlyName && d.downloadUrl);
      const playlists = streamPlaylists(stream);
      const playlistView = o.fromStream && !official ? (playlists[o.view] ? o.view : playlists.Combined ? "Combined" : undefined) : undefined;
      const source = official
        ? { kind: "official" as const, view: official.friendlyName!, url: official.downloadUrl! }
        : playlistView
          ? { kind: "stream" as const, view: playlistView, url: playlists[playlistView]! }
          : undefined;
      if (!source) {
        errors.push(`${label}: no downloadable version${!o.fromStream && allowStream ? " (try `fromStream`)" : ""}`);
        continue;
      }
      if (source.view !== o.view) notes.push(`${label}: no ${o.view} version, downloaded ${source.view} instead`);

      const name = fileName(source.view, id);
      const path = join(folder, name);
      if (await exists(path)) {
        skipped.push(name);
        continue;
      }
      try {
        if (source.kind === "official") {
          o.onProgress?.(i, ids.length, `Preparing ${name} (TUM-Live converts it first, this can take a minute)`);
          let lastReport = 0;
          const bytes = await downloadFile(new URL(source.url, LIVE_URL).href, path, {
            onBytes: (received, total) => {
              if (Date.now() - lastReport < 2000) return;
              lastReport = Date.now();
              const fraction = total ? received / total : 0;
              o.onProgress?.(i + Math.min(fraction, 0.99), ids.length, `${name}: ${mb(received)}${total ? ` of ${mb(total)}` : ""}`);
            },
          });
          added.push(`${name} (${mb(bytes)})`);
        } else {
          if (!ffmpegChecked) {
            await ensureFfmpeg();
            ffmpegChecked = true;
          }
          await downloadHls(new URL(source.url, LIVE_URL).href, path, {
            metadata: STREAM_FILE_METADATA,
            onProgress: (done, total) =>
              o.onProgress?.(i + Math.min(done / total, 0.99), ids.length, `${name}: part ${done} of ${total}`),
          });
          fromStream.push(`${name} (${mb((await stat(path)).size)})`);
          streamNames.push(name);
        }
      } catch (e) {
        if (e instanceof FfmpegMissingError) {
          stopped = stopReason(e, ids.length - i);
          break;
        }
        const message = e instanceof DownloadError || e instanceof HlsError || e instanceof Error ? e.message : String(e);
        errors.push(`${name}: ${message}`);
      }
      o.onProgress?.(i + 1, ids.length, name);
    }

    if (streamNames.length) await writeStreamNotice(folder, streamNames);

    const section = (title: string, items: string[]) =>
      items.length ? `\n\n${title} (${items.length}):\n${items.map((s) => `- ${s}`).join("\n")}` : "";
    return (
      `${courseName} (${semester.label}) → ${folder}` +
      (stopped ? `\n\nStopped early: ${stopped}` : "") +
      section("Downloaded", added) +
      section("From the stream (downloads disabled by the lecturer, personal use only)", fromStream) +
      section("Already there, skipped", skipped) +
      section("Notes", notes) +
      section("Errors", errors) +
      (fromStream.length ? `\n\nNotice (tell the user): ${STREAM_NOTICE} The same notice is in ${NOTICE_FILE} in the course folder.` : "")
    );
  });
}

/** The answer for a course whose lecturer turned downloads off, when nothing may be saved from the stream. */
export function downloadsOffMessage(courseName: string, semesterLabel: string, allowStream: boolean): string {
  return allowStream
    ? `The lecturer has not enabled downloads for "${courseName}" (${semesterLabel}) on TUM-Live. Its lectures can ` +
        "only be saved from the stream the player plays (`fromStream: true`, needs ffmpeg). Ask the user first: the " +
        "copies are for their own viewing only. Nothing was downloaded."
    : `The lecturer has not enabled downloads for "${courseName}" (${semesterLabel}) on TUM-Live, so its lectures ` +
        "can't be downloaded. Nothing was downloaded. (Saving them from the stream is turned off; turning it on is up to " +
        `the user, see ${STREAM_DOCS_URL}. Don't change that setting for them.)`;
}

/** Why a download run ended before its last lecture, for the report. */
function stopReason(e: unknown, left: number): string {
  const message = e instanceof Error ? e.message : String(e);
  const rest = `${left} lecture${left === 1 ? " was" : "s were"} not attempted.`;
  return e instanceof LiveNotAuthenticatedError
    ? `${message} ${rest} Run the download again after logging in; finished files are kept and skipped.`
    : `${message} ${rest}`;
}
