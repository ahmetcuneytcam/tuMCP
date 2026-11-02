import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

export const MANIFEST_FILE = ".tumcp-manifest.json";

/** Files over this size (100 MB) are left out of the course's git history. */
export const TRACK_LIMIT = 100 * 1024 * 1024;

interface Entry {
  /** Where this item lives, relative to the course folder. */
  path: string;
  sha1: string;
  /** Set when identical content was already stored elsewhere; the item was not written to `path`. */
  sameAs?: string;
}

interface Manifest {
  courseId: number;
  dirs: Record<string, string>;
  entries: Record<string, Entry>;
  /** SHA-1 of each regenerated index file (README.md, _section.md) as last written, to notice local edits. */
  index?: Record<string, string>;
}

export type Outcome = "added" | "unchanged" | "duplicate" | "updated" | "keptLocalEdits";

/** In-memory content, or an HTTP response whose ETag (on Moodle's pluginfile.php) is the file's SHA-1. */
export type Payload = Buffer | Response;

export function sanitize(name: string, maxLength = 120): string {
  let clean = name
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  if (clean.length > maxLength) {
    const ext = extname(clean);
    const keep = ext.length <= 10 ? ext : "";
    clean = clean.slice(0, maxLength - keep.length).trimEnd() + keep;
  }
  return clean || "untitled";
}

const sha1 = (data: Buffer) => createHash("sha1").update(data).digest("hex");

async function sha1File(path: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function etagSha1(res: Response): string | null {
  const match = res.headers.get("etag")?.match(/^(?:W\/)?"?([0-9a-f]{40})"?$/i);
  return match ? match[1].toLowerCase() : null;
}

async function isEmptyOrMissing(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).filter((n) => n !== ".DS_Store").length === 0;
  } catch {
    return true;
  }
}

/** The folder directly inside `parent` that holds this course's manifest, if any. */
export async function findCourseFolder(parent: string, courseId: number): Promise<string | undefined> {
  let names: string[];
  try {
    names = (await readdir(parent, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return undefined;
  }
  for (const name of names) if ((await readManifest(join(parent, name)))?.courseId === courseId) return join(parent, name);
  return undefined;
}

async function readManifest(dir: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await readFile(join(dir, MANIFEST_FILE), "utf8")) as Manifest;
  } catch {
    return null;
  }
}

/**
 * A course folder plus its manifest. Every stored item has a stable key (e.g. `resource:<cmid>`), so re-syncing
 * only adds new items, never stores an item twice, and reports content that changed on Moodle instead of
 * silently overwriting it.
 */
export class CourseStore {
  readonly results: Record<Outcome, string[]> = {
    added: [],
    unchanged: [],
    duplicate: [],
    updated: [],
    keptLocalEdits: [],
  };
  private readonly claimed: Set<string>;
  /** Files written in this sync (relative paths), to commit. */
  private readonly written = new Set<string>();
  private readonly bySha1 = new Map<string, string>();
  private readonly locks = new Map<string, Promise<void>>();

  private constructor(
    readonly root: string,
    private readonly manifest: Manifest,
    /** Whether the folder already held a download of this course. */
    readonly existedBefore: boolean,
    private readonly trackLimit: number,
  ) {
    const entries = Object.values(manifest.entries);
    this.claimed = new Set([...entries.map((e) => e.path), ...Object.values(manifest.dirs)]);
    for (const e of entries) if (!e.sameAs) this.bySha1.set(e.sha1, e.path);
  }

  /**
   * Opens the course's folder in `destination`, reusing an earlier download of the same course if there is one.
   * A new folder never goes into an existing folder that isn't empty, so the user's own files are never touched.
   * `alsoLookIn` lists other folders an earlier download may be in (e.g. from before semester folders existed).
   * `trackLimit` is the size above which git doesn't keep a file's history, so its old version is kept as a copy.
   */
  static async open(
    destination: string,
    courseId: number,
    folderName: string,
    alsoLookIn: string[] = [],
    trackLimit = TRACK_LIMIT,
  ): Promise<CourseStore> {
    let root: string | undefined;
    for (const dir of [destination, ...alsoLookIn]) root ??= await findCourseFolder(dir, courseId);
    if (!root) {
      const names = [sanitize(folderName), sanitize(`${folderName} (${courseId})`)];
      for (let i = 2; ; i++) {
        const candidate = join(destination, names.shift() ?? sanitize(`${folderName} (${courseId}) (${i})`));
        if (await isEmptyOrMissing(candidate)) {
          root = candidate;
          break;
        }
      }
    }
    await mkdir(root, { recursive: true });
    const manifest = await readManifest(root);
    return new CourseStore(root, manifest ?? { courseId, dirs: {}, entries: {} }, manifest !== null, trackLimit);
  }

  async save(): Promise<void> {
    await this.write(MANIFEST_FILE, Buffer.from(JSON.stringify(this.manifest, null, 2)));
  }

  /** Every file the tool keeps in the folder: downloaded files (not duplicates, which aren't written) and index files. */
  trackedPaths(): string[] {
    const files = Object.values(this.manifest.entries).filter((e) => !e.sameAs).map((e) => e.path);
    return [...new Set([...files, ...Object.keys(this.manifest.index ?? {})])];
  }

  /** The files written in this sync. */
  writtenPaths(): string[] {
    return [...this.written];
  }

  /** A stable directory for `key`: once assigned, it keeps its name even if the item is renamed on Moodle. */
  dir(key: string, parent: string, name: string): string {
    const known = this.manifest.dirs[key];
    if (known) return known;
    const path = this.claimFree(parent, sanitize(name));
    this.manifest.dirs[key] = path;
    return path;
  }

  /** The SHA-1 to send as If-None-Match, if the item is already stored locally. */
  async knownSha1(key: string): Promise<string | undefined> {
    const e = this.manifest.entries[key];
    return e && (await exists(this.abs(e.sameAs ?? e.path))) ? e.sha1 : undefined;
  }

  /** Records a 304 Not Modified for an item `knownSha1` returned a hash for. Returns its local path. */
  unchanged(key: string): string {
    const e = this.manifest.entries[key];
    this.results.unchanged.push(e.path);
    return e.sameAs ?? e.path;
  }

  /** Writes `payload` as `fileName` in `dir`, unless it is already stored. Returns the item's local path. */
  async put(key: string, dir: string, fileName: string, payload: Payload): Promise<string> {
    let spooled: string | undefined;
    try {
      let hash = Buffer.isBuffer(payload) ? sha1(payload) : etagSha1(payload);
      if (hash === null) {
        spooled = this.tmpPath();
        hash = await this.spool(payload as Response, spooled);
      }
      // Also lock the old content's hash: replacing it may move other items that share it.
      const old = this.manifest.entries[key]?.sha1;
      const releases: (() => void)[] = [];
      for (const h of [...new Set([hash, old ?? hash])].sort()) releases.push(await this.lock(h));
      try {
        const result = await this.store(key, dir, fileName, hash, spooled ?? payload);
        if (result.consumed) spooled = undefined;
        return result.path;
      } finally {
        for (const release of releases.reverse()) release();
      }
    } finally {
      if (!Buffer.isBuffer(payload)) await payload.body?.cancel().catch(() => {});
      if (spooled) await rm(spooled, { force: true });
    }
  }

  /** Reserves the path of an index file, so no downloaded file takes it. Call before downloading. */
  reserveIndex(path: string): void {
    this.claimed.add(path);
  }

  /**
   * Writes a file that is regenerated on every sync (e.g. the course README). A file the user edited, or one the
   * tool didn't write, is left alone and reported instead.
   */
  async writeIndex(path: string, text: string): Promise<void> {
    const index = (this.manifest.index ??= {});
    const data = Buffer.from(text);
    const hash = sha1(data);
    if (await exists(this.abs(path))) {
      const current = await sha1File(this.abs(path));
      if (current === hash) {
        index[path] = hash;
        return;
      }
      if (index[path] !== current) {
        this.results.keptLocalEdits.push(path);
        return;
      }
    }
    await this.write(path, data);
    index[path] = hash;
  }

  private async store(
    key: string,
    dir: string,
    fileName: string,
    hash: string,
    content: Payload | string,
  ): Promise<{ path: string; consumed: boolean }> {
    const entry = this.manifest.entries[key];

    if (entry && (await exists(this.abs(entry.sameAs ?? entry.path)))) {
      if (entry.sha1 === hash) return { path: this.unchanged(key), consumed: false };
      if (!entry.sameAs) {
        // Changed on Moodle: replace it; git keeps the old version. Git doesn't have it if the file was too large,
        // or if the user edited it, so then it's kept next to the new one under a new name.
        await this.detachSharers(entry.path, entry.sha1);
        const why = await this.notInHistory(entry);
        const backup = why && (await this.keepOldVersion(entry.path));
        await this.write(entry.path, content);
        this.record(key, entry.path, hash);
        this.results.updated.push(backup ? `${entry.path} (old version kept as ${posix.basename(backup)}, ${why})` : entry.path);
        return { path: entry.path, consumed: true };
      }
    }

    const original = this.bySha1.get(hash);
    if (original && original !== entry?.path && (await exists(this.abs(original)))) {
      const path = entry?.path ?? this.claimFree(dir, sanitize(fileName));
      this.manifest.entries[key] = { path, sha1: hash, sameAs: original };
      this.results.duplicate.push(`${path} (same as ${original})`);
      return { path: original, consumed: false };
    }

    // An item stored as a duplicate never wrote its own path, so the user may have put a file there since.
    const { path, adopted } =
      entry && !(await exists(this.abs(entry.path)))
        ? { path: entry.path, adopted: false }
        : entry && (await sha1File(this.abs(entry.path))) === hash
          ? { path: entry.path, adopted: true }
          : await this.claimFile(dir, fileName, hash);
    if (adopted) this.written.add(path);
    else await this.write(path, content);
    this.record(key, path, hash);
    this.results[adopted ? "unchanged" : "added"].push(path);
    return { path, consumed: !adopted };
  }

  /**
   * Before the file at `path` gets new content, gives the items that share its old content (stored as duplicates
   * of it) their own copy: the first one gets the file at its own path, the others point to that copy.
   */
  private async detachSharers(path: string, oldHash: string): Promise<void> {
    const sharers = Object.values(this.manifest.entries).filter((e) => e.sameAs === path);
    if (this.bySha1.get(oldHash) === path) this.bySha1.delete(oldHash);
    if (!sharers.length) return;
    const [first, ...rest] = sharers;
    const dir = posix.dirname(first.path);
    const target =
      (await exists(this.abs(first.path))) ? (await this.claimFile(dir, posix.basename(first.path), oldHash)).path : first.path;
    if (!(await exists(this.abs(target)))) {
      await mkdir(join(this.abs(target), ".."), { recursive: true });
      await copyFile(this.abs(path), this.abs(target));
      this.written.add(target);
    }
    first.path = target;
    delete first.sameAs;
    for (const e of rest) e.sameAs = target;
    this.bySha1.set(oldHash, target);
  }

  /** Why the stored file's current content isn't in the git history, if it isn't. */
  private async notInHistory(entry: Entry): Promise<string | undefined> {
    const file = this.abs(entry.path);
    if ((await stat(file)).size > this.trackLimit) return "too large for the history";
    if ((await sha1File(file)) !== entry.sha1) return "it had local changes";
    return undefined;
  }

  /** Renames the file at `path` to `<name> (old <date>).<ext>` in the same folder and returns the new path. */
  private async keepOldVersion(path: string): Promise<string> {
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const ext = extname(path);
    const name = `${posix.basename(path, ext)} (old ${date})${ext}`;
    for (const candidate of this.candidates(posix.dirname(path), name)) {
      if (this.claimed.has(candidate) || (await exists(this.abs(candidate)))) continue;
      this.claimed.add(candidate);
      await rename(this.abs(path), this.abs(candidate));
      return candidate;
    }
    throw new Error("unreachable");
  }

  /** Serializes work on identical content, so two activities sharing a file can't both store it. */
  private async lock(hash: string): Promise<() => void> {
    const previous = this.locks.get(hash) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const current = previous.then(() => mine);
    this.locks.set(hash, current);
    await previous;
    return () => {
      release();
      if (this.locks.get(hash) === current) this.locks.delete(hash);
    };
  }

  private record(key: string, path: string, hash: string) {
    this.manifest.entries[key] = { path, sha1: hash };
    this.bySha1.set(hash, path);
  }

  private abs(path: string): string {
    return join(this.root, ...path.split("/"));
  }

  private tmpPath(): string {
    return join(this.root, `.tumcp-${randomUUID()}.part`);
  }

  private *candidates(dir: string, name: string): Generator<string> {
    const ext = extname(name);
    const base = name.slice(0, name.length - ext.length);
    yield posix.join(dir, name);
    for (let i = 2; ; i++) yield posix.join(dir, `${base} (${i})${ext}`);
  }

  /** Claims synchronously, so concurrent downloads never pick the same path. */
  private claimFree(dir: string, name: string): string {
    for (const path of this.candidates(dir, name)) {
      if (!this.claimed.has(path)) {
        this.claimed.add(path);
        return path;
      }
    }
    throw new Error("unreachable");
  }

  /** Like claimFree, but adopts an untracked local file with identical content instead of creating a copy. */
  private async claimFile(dir: string, fileName: string, hash: string): Promise<{ path: string; adopted: boolean }> {
    for (const path of this.candidates(dir, sanitize(fileName))) {
      if (this.claimed.has(path)) continue;
      this.claimed.add(path);
      if (!(await exists(this.abs(path)))) return { path, adopted: false };
      if ((await sha1File(this.abs(path))) === hash) return { path, adopted: true };
    }
    throw new Error("unreachable");
  }

  private async spool(res: Response, tmp: string): Promise<string> {
    if (!res.body) throw new Error("empty response");
    const hash = createHash("sha1");
    await pipeline(
      Readable.fromWeb(res.body as WebReadableStream),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(tmp),
    );
    return hash.digest("hex");
  }

  /** `content` is in-memory data, a response to stream, or the path of an already spooled temp file. */
  private async write(path: string, content: Payload | string): Promise<void> {
    const target = this.abs(path);
    if (path !== MANIFEST_FILE) this.written.add(path);
    await mkdir(join(target, ".."), { recursive: true });
    if (typeof content === "string") return rename(content, target);
    const tmp = this.tmpPath();
    try {
      if (Buffer.isBuffer(content)) await writeFile(tmp, content);
      else await this.spool(content, tmp);
      await rename(tmp, target);
    } finally {
      await rm(tmp, { force: true });
    }
  }
}
