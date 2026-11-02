import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./auth.js";
import type { Extra } from "./download.js";

export const REGISTRY_FILE = join(DATA_DIR, "courses.json");

/** Where a course was downloaded to, so updates need no questions. */
export interface DownloadRecord {
  name: string;
  /** The folder the user chose; the course folder is inside it (usually in a semester folder). */
  destination: string;
  /** The course folder itself. */
  folder: string;
  extras: Extra[];
  lastSynced: string;
}

/** courses.json exists but can't be read. It is left untouched so no record is lost. */
export class RegistryDamagedError extends Error {}

/** Saves to the same file run one after another, so none of them is lost. */
const saving = new Map<string, Promise<void>>();

/** The record of downloaded courses in ~/.tumcp/courses.json, keyed by Moodle course id. */
export class Registry {
  private constructor(
    private readonly file: string,
    private readonly courses: Record<string, DownloadRecord>,
  ) {}

  /** A missing file means nothing was downloaded yet. A damaged one throws RegistryDamagedError. */
  static async load(file = REGISTRY_FILE): Promise<Registry> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Registry(file, {});
      throw new RegistryDamagedError(`${file} can't be read (${(e as Error).message}). Fix its permissions, then try again.`);
    }
    let courses: unknown;
    try {
      courses = (JSON.parse(text) as { courses?: unknown } | null)?.courses ?? {};
    } catch (e) {
      throw new RegistryDamagedError(`${file} is damaged (${(e as Error).message}). Fix or delete it, then try again.`);
    }
    if (typeof courses !== "object" || courses === null || Array.isArray(courses)) {
      throw new RegistryDamagedError(`${file} is damaged ("courses" is not an object). Fix or delete it, then try again.`);
    }
    return new Registry(file, courses as Record<string, DownloadRecord>);
  }

  get(courseId: number): DownloadRecord | undefined {
    return this.courses[courseId];
  }

  set(courseId: number, record: DownloadRecord): void {
    this.courses[courseId] = record;
  }

  /**
   * Saves one course's record: reads the file again, changes only this course and writes it back. Courses another
   * download saved in the meantime are kept.
   */
  async update(courseId: number, record: DownloadRecord): Promise<void> {
    this.set(courseId, record);
    await this.exclusive(async () => {
      const fresh = await Registry.load(this.file);
      fresh.set(courseId, record);
      await fresh.write();
    });
  }

  /** Writes all records as they are in memory. */
  async save(): Promise<void> {
    await this.exclusive(() => this.write());
  }

  private async exclusive(fn: () => Promise<void>): Promise<void> {
    const run = (saving.get(this.file) ?? Promise.resolve()).catch(() => {}).then(fn);
    saving.set(this.file, run);
    try {
      await run;
    } finally {
      if (saving.get(this.file) === run) saving.delete(this.file);
    }
  }

  private async write(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ courses: this.courses }, null, 2));
      await rename(tmp, this.file);
    } finally {
      await rm(tmp, { force: true });
    }
  }
}
