import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./auth.js";
export const REGISTRY_FILE = join(DATA_DIR, "courses.json");
/** courses.json exists but can't be read. It is left untouched so no record is lost. */
export class RegistryDamagedError extends Error {
}
/** Saves to the same file run one after another, so none of them is lost. */
const saving = new Map();
/** The record of downloaded courses in ~/.tumcp/courses.json, keyed by Moodle course id. */
export class Registry {
    file;
    courses;
    constructor(file, courses) {
        this.file = file;
        this.courses = courses;
    }
    /** A missing file means nothing was downloaded yet. A damaged one throws RegistryDamagedError. */
    static async load(file = REGISTRY_FILE) {
        let text;
        try {
            text = await readFile(file, "utf8");
        }
        catch (e) {
            if (e.code === "ENOENT")
                return new Registry(file, {});
            throw new RegistryDamagedError(`${file} can't be read (${e.message}). Fix its permissions, then try again.`);
        }
        let courses;
        try {
            courses = JSON.parse(text)?.courses ?? {};
        }
        catch (e) {
            throw new RegistryDamagedError(`${file} is damaged (${e.message}). Fix or delete it, then try again.`);
        }
        if (typeof courses !== "object" || courses === null || Array.isArray(courses)) {
            throw new RegistryDamagedError(`${file} is damaged ("courses" is not an object). Fix or delete it, then try again.`);
        }
        return new Registry(file, courses);
    }
    get(courseId) {
        return this.courses[courseId];
    }
    set(courseId, record) {
        this.courses[courseId] = record;
    }
    /**
     * Saves one course's record: reads the file again, changes only this course and writes it back. Courses another
     * download saved in the meantime are kept.
     */
    async update(courseId, record) {
        this.set(courseId, record);
        await this.exclusive(async () => {
            const fresh = await Registry.load(this.file);
            fresh.set(courseId, record);
            await fresh.write();
        });
    }
    /** Writes all records as they are in memory. */
    async save() {
        await this.exclusive(() => this.write());
    }
    async exclusive(fn) {
        const run = (saving.get(this.file) ?? Promise.resolve()).catch(() => { }).then(fn);
        saving.set(this.file, run);
        try {
            await run;
        }
        finally {
            if (saving.get(this.file) === run)
                saving.delete(this.file);
        }
    }
    async write() {
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
        try {
            await writeFile(tmp, JSON.stringify({ courses: this.courses }, null, 2));
            await rename(tmp, this.file);
        }
        finally {
            await rm(tmp, { force: true });
        }
    }
}
