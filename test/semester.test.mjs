import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSemesters, semesterFromShortname, semesterKey, semesterFolder } from "../dist/semester.js";

// Trimmed copy of the "Meine Kursübersicht" block on /my/ (block_course_overview_campus).
const html = `
<select name="coc-term" id="coc-filterterm"><option value="all">Alle</option>
  <option selected value="2026-2">WiSe 2026/2027</option><option value="2026-1">SoSe 2026</option>
  <option value="2025-2">WiSe 2025/2026</option><option value="2025-1">SoSe 2025</option></select>
<div id="coc-courselist">
  <div id="coc-course-100001" class="row coc-course"><div class="hidecoursediv coc-hidecourse-100001">
    <div class="termdiv coc-term-2026-1"><div class="categorydiv coc-category-1109">…</div></div></div></div>
  <div id="coc-course-100002" class="row coc-course"><div class="hidecoursediv coc-hidecourse-100002">
    <div class="termdiv coc-term-2025-1"><div class="categorydiv coc-category-1109">…</div></div></div></div>
  <div id="coc-course-100003" class="row coc-course"><div class="termdiv coc-term-2025-2"></div></div>
  <div id="coc-course-90000" class="row coc-course"><div class="termdiv coc-term-2022-2"></div></div>
</div>`;

test("reads each course's semester from the start page, with Moodle's labels", () => {
  const { byCourse, labels } = parseSemesters(html);
  assert.equal(byCourse.get(100001), "SoSe 2026");
  assert.equal(byCourse.get(100002), "SoSe 2025");
  assert.equal(byCourse.get(100003), "WiSe 2025/2026");
  assert.equal(byCourse.get(90000), "WiSe 2022/2023", "a term missing from the dropdown still gets a label");
  assert.deepEqual(labels, ["WiSe 2026/2027", "SoSe 2026", "WiSe 2025/2026", "SoSe 2025"]);
});

test("falls back to the TUMonline tag in the short name", () => {
  assert.equal(semesterFromShortname("Example Course (S25)"), "SoSe 2025");
  assert.equal(semesterFromShortname("Example Cours 950000000 (W25/26)"), "WiSe 2025/2026");
  assert.equal(semesterFromShortname("IDSST 2025"), undefined);
});

test("semester input in different spellings matches", () => {
  for (const s of ["SoSe 2026", "S26", "Sommersemester 2026", "ss26"]) assert.equal(semesterKey(s), "S2026", s);
  for (const s of ["WiSe 2025/2026", "WiSe 2025/26", "W25/26", "WS 2025-26"]) assert.equal(semesterKey(s), "W2025", s);
  assert.equal(semesterKey("next term"), undefined);
});

test("semester folder names have no slash", () => {
  assert.equal(semesterFolder("WiSe 2025/2026"), "WiSe 2025-2026");
});
