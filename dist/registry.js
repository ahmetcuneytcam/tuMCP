import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./auth.js";
export const REGISTRY_FILE = join(DATA_DIR, "courses.json");
/** The record of downloaded courses in ~/.tumcp/courses.json, keyed by Moodle course id. */
export class Registry {
    file;
    courses;
    constructor(file, courses) {
        this.file = file;
        this.courses = courses;
    }
    static async load(file = REGISTRY_FILE) {
        try {
            const data = JSON.parse(await readFile(file, "utf8"));
            return new Registry(file, data.courses ?? {});
        }
        catch {
            return new Registry(file, {});
        }
    }
    get(courseId) {
        return this.courses[courseId];
    }
    set(courseId, record) {
        this.courses[courseId] = record;
    }
    async save() {
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        const tmp = `${this.file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify({ courses: this.courses }, null, 2));
        await rename(tmp, this.file);
    }
}
