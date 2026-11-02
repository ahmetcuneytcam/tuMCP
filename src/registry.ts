import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

/** The record of downloaded courses in ~/.tumcp/courses.json, keyed by Moodle course id. */
export class Registry {
  private constructor(
    private readonly file: string,
    private readonly courses: Record<string, DownloadRecord>,
  ) {}

  static async load(file = REGISTRY_FILE): Promise<Registry> {
    try {
      const data = JSON.parse(await readFile(file, "utf8")) as { courses?: Record<string, DownloadRecord> };
      return new Registry(file, data.courses ?? {});
    } catch {
      return new Registry(file, {});
    }
  }

  get(courseId: number): DownloadRecord | undefined {
    return this.courses[courseId];
  }

  set(courseId: number, record: DownloadRecord): void {
    this.courses[courseId] = record;
  }

  async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ courses: this.courses }, null, 2));
    await rename(tmp, this.file);
  }
}
