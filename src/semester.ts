import { parse } from "node-html-parser";

/**
 * Semesters as Moodle shows them in the "Semester" filter of "Meine Kursübersicht" on the start page (/my/),
 * e.g. "SoSe 2026" or "WiSe 2025/2026".
 */
export interface SemesterInfo {
  /** Course id → semester label. */
  byCourse: Map<number, string>;
  /** All semester labels in the filter, newest first. */
  labels: string[];
}

/** Reads the semester of every course from the start page's course overview block (block_course_overview_campus). */
export function parseSemesters(html: string): SemesterInfo {
  const root = parse(html);
  const labelOf = new Map<string, string>();
  for (const option of root.querySelectorAll("#coc-filterterm option")) {
    const value = option.getAttribute("value");
    if (value && value !== "all") labelOf.set(value, option.text.trim());
  }
  const byCourse = new Map<number, string>();
  for (const course of root.querySelectorAll("[id^='coc-course-']")) {
    const id = Number(course.id.slice("coc-course-".length));
    const term = course.querySelector("[class*='coc-term-']")?.classList.value.find((c) => c.startsWith("coc-term-"));
    const value = term?.slice("coc-term-".length);
    const label = value && (labelOf.get(value) ?? termLabel(value));
    if (id && label) byCourse.set(id, label);
  }
  return { byCourse, labels: [...labelOf.values()] };
}

/** "2026-1" → "SoSe 2026", "2025-2" → "WiSe 2025/2026" (the block's own term ids). */
function termLabel(value: string): string | undefined {
  const m = value.match(/^(\d{4})-([12])$/);
  if (!m) return undefined;
  const year = Number(m[1]);
  return m[2] === "1" ? `SoSe ${year}` : `WiSe ${year}/${year + 1}`;
}

/** Fallback when a course is missing from the block: the TUMonline tag in its short name, e.g. "(S26)" or "(W25/26)". */
export function semesterFromShortname(shortname: string): string | undefined {
  const m = shortname.match(/\((S|W)(\d{2})(?:\/\d{2})?\)\s*$/);
  if (!m) return undefined;
  const year = 2000 + Number(m[2]);
  return m[1] === "S" ? `SoSe ${year}` : `WiSe ${year}/${year + 1}`;
}

/**
 * A comparable key for user input and labels alike: "SoSe 2026", "S26", "Sommersemester 2026" → "S2026";
 * "WiSe 2025/2026", "WiSe 2025/26", "W25/26", "WS 2025-26" → "W2025".
 */
export function semesterKey(text: string): string | undefined {
  const m = text.trim().match(/^(sose|ss|s|sommersemester|summer|wise|ws|w|wintersemester|winter)\s*(?:semester\s*)?(\d{2}|\d{4})\b/i);
  if (!m) return undefined;
  const season = /^(sose|ss|s|sommersemester|summer)$/i.test(m[1]) ? "S" : "W";
  const year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  return `${season}${year}`;
}

/** Folder name for a semester label: "WiSe 2025/2026" → "WiSe 2025-2026". */
export const semesterFolder = (label: string) => label.replaceAll("/", "-");
