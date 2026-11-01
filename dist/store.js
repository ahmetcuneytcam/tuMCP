import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
const MANIFEST_FILE = ".tumcp-manifest.json";
export function sanitize(name, maxLength = 120) {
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
const sha1 = (data) => createHash("sha1").update(data).digest("hex");
async function sha1File(path) {
    const hash = createHash("sha1");
    for await (const chunk of createReadStream(path))
        hash.update(chunk);
    return hash.digest("hex");
}
async function exists(path) {
    return stat(path).then(() => true, () => false);
}
function etagSha1(res) {
    const match = res.headers.get("etag")?.match(/^(?:W\/)?"?([0-9a-f]{40})"?$/i);
    return match ? match[1].toLowerCase() : null;
}
async function readManifest(dir) {
    try {
        return JSON.parse(await readFile(join(dir, MANIFEST_FILE), "utf8"));
    }
    catch {
        return null;
    }
}
/**
 * A course folder plus its manifest. Every stored item has a stable key (e.g. `resource:<cmid>`), so re-syncing
 * only adds new items, never stores an item twice, and reports content that changed on Moodle instead of
 * silently overwriting it.
 */
export class CourseStore {
    root;
    manifest;
    mayOverwrite;
    results = {
        added: [],
        unchanged: [],
        duplicate: [],
        changed: [],
        overwritten: [],
    };
    claimed;
    bySha1 = new Map();
    locks = new Map();
    constructor(root, manifest, mayOverwrite) {
        this.root = root;
        this.manifest = manifest;
        this.mayOverwrite = mayOverwrite;
        const entries = Object.values(manifest.entries);
        this.claimed = new Set([...entries.map((e) => e.path), ...Object.values(manifest.dirs)]);
        for (const e of entries)
            if (!e.sameAs)
                this.bySha1.set(e.sha1, e.path);
    }
    /** Opens the course's folder in `destination`, reusing an earlier download of the same course if there is one. */
    static async open(destination, courseId, folderName, mayOverwrite) {
        await mkdir(destination, { recursive: true });
        let root;
        for (const d of await readdir(destination, { withFileTypes: true })) {
            if (d.isDirectory() && (await readManifest(join(destination, d.name)))?.courseId === courseId) {
                root = join(destination, d.name);
                break;
            }
        }
        if (!root) {
            root = join(destination, sanitize(folderName));
            if (await readManifest(root))
                root = join(destination, sanitize(`${folderName} (${courseId})`));
        }
        await mkdir(root, { recursive: true });
        return new CourseStore(root, (await readManifest(root)) ?? { courseId, dirs: {}, entries: {} }, mayOverwrite);
    }
    async save() {
        await this.write(MANIFEST_FILE, Buffer.from(JSON.stringify(this.manifest, null, 2)));
    }
    /** A stable directory for `key`: once assigned, it keeps its name even if the item is renamed on Moodle. */
    dir(key, parent, name) {
        const known = this.manifest.dirs[key];
        if (known)
            return known;
        const path = this.claimFree(parent, sanitize(name));
        this.manifest.dirs[key] = path;
        return path;
    }
    /** The SHA-1 to send as If-None-Match, if the item is already stored locally. */
    async knownSha1(key) {
        const e = this.manifest.entries[key];
        return e && (await exists(this.abs(e.sameAs ?? e.path))) ? e.sha1 : undefined;
    }
    /** Records a 304 Not Modified for an item `knownSha1` returned a hash for. Returns its local path. */
    unchanged(key) {
        const e = this.manifest.entries[key];
        this.results.unchanged.push(e.path);
        return e.sameAs ?? e.path;
    }
    /** Writes `payload` as `fileName` in `dir`, unless it is already stored. Returns the item's local path. */
    async put(key, dir, fileName, payload) {
        let spooled;
        try {
            let hash = Buffer.isBuffer(payload) ? sha1(payload) : etagSha1(payload);
            if (hash === null) {
                spooled = this.tmpPath();
                hash = await this.spool(payload, spooled);
            }
            const release = await this.lock(hash);
            try {
                const result = await this.store(key, dir, fileName, hash, spooled ?? payload);
                if (result.consumed)
                    spooled = undefined;
                return result.path;
            }
            finally {
                release();
            }
        }
        finally {
            if (!Buffer.isBuffer(payload))
                await payload.body?.cancel().catch(() => { });
            if (spooled)
                await rm(spooled, { force: true });
        }
    }
    /** Writes a file that is regenerated on every sync and not tracked in the manifest (e.g. the course README). */
    async writeIndex(path, text) {
        await this.write(path, Buffer.from(text));
    }
    async store(key, dir, fileName, hash, content) {
        const entry = this.manifest.entries[key];
        if (entry && (await exists(this.abs(entry.sameAs ?? entry.path)))) {
            if (entry.sha1 === hash)
                return { path: this.unchanged(key), consumed: false };
            if (!entry.sameAs) {
                if (!this.mayOverwrite(entry.path)) {
                    this.results.changed.push(entry.path);
                    return { path: entry.path, consumed: false };
                }
                await this.write(entry.path, content);
                this.record(key, entry.path, hash);
                this.results.overwritten.push(entry.path);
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
        const { path, adopted } = entry ? { path: entry.path, adopted: false } : await this.claimFile(dir, fileName, hash);
        if (!adopted)
            await this.write(path, content);
        this.record(key, path, hash);
        this.results[adopted ? "unchanged" : "added"].push(path);
        return { path, consumed: !adopted };
    }
    /** Serializes work on identical content, so two activities sharing a file can't both store it. */
    async lock(hash) {
        const previous = this.locks.get(hash) ?? Promise.resolve();
        let release;
        const mine = new Promise((resolve) => (release = resolve));
        const current = previous.then(() => mine);
        this.locks.set(hash, current);
        await previous;
        return () => {
            release();
            if (this.locks.get(hash) === current)
                this.locks.delete(hash);
        };
    }
    record(key, path, hash) {
        this.manifest.entries[key] = { path, sha1: hash };
        this.bySha1.set(hash, path);
    }
    abs(path) {
        return join(this.root, ...path.split("/"));
    }
    tmpPath() {
        return join(this.root, `.tumcp-${randomUUID()}.part`);
    }
    *candidates(dir, name) {
        const ext = extname(name);
        const base = name.slice(0, name.length - ext.length);
        yield posix.join(dir, name);
        for (let i = 2;; i++)
            yield posix.join(dir, `${base} (${i})${ext}`);
    }
    /** Claims synchronously, so concurrent downloads never pick the same path. */
    claimFree(dir, name) {
        for (const path of this.candidates(dir, name)) {
            if (!this.claimed.has(path)) {
                this.claimed.add(path);
                return path;
            }
        }
        throw new Error("unreachable");
    }
    /** Like claimFree, but adopts an untracked local file with identical content instead of creating a copy. */
    async claimFile(dir, fileName, hash) {
        for (const path of this.candidates(dir, sanitize(fileName))) {
            if (this.claimed.has(path))
                continue;
            this.claimed.add(path);
            if (!(await exists(this.abs(path))))
                return { path, adopted: false };
            if ((await sha1File(this.abs(path))) === hash)
                return { path, adopted: true };
        }
        throw new Error("unreachable");
    }
    async spool(res, tmp) {
        if (!res.body)
            throw new Error("empty response");
        const hash = createHash("sha1");
        await pipeline(Readable.fromWeb(res.body), async function* (source) {
            for await (const chunk of source) {
                hash.update(chunk);
                yield chunk;
            }
        }, createWriteStream(tmp));
        return hash.digest("hex");
    }
    /** `content` is in-memory data, a response to stream, or the path of an already spooled temp file. */
    async write(path, content) {
        const target = this.abs(path);
        await mkdir(join(target, ".."), { recursive: true });
        if (typeof content === "string")
            return rename(content, target);
        const tmp = this.tmpPath();
        try {
            if (Buffer.isBuffer(content))
                await writeFile(tmp, content);
            else
                await this.spool(content, tmp);
            await rename(tmp, target);
        }
        finally {
            await rm(tmp, { force: true });
        }
    }
}
