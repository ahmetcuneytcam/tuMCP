---
name: tum-download-course
description: Download or update TUM Moodle courses (files, folders, pages, section texts, announcements, optionally links, assignments and other forums) into local folders sorted by semester with the tuMCP `downloadCourse` tool. Use when the user wants to download, save, back up, mirror or sync one or more Moodle courses or a whole semester, or update courses they downloaded before.
---

# Download TUM Moodle courses

## 1. Find the courses

Call `listCourses`. Each course has its `semester` (as Moodle shows it, e.g. "SoSe 2026", "WiSe 2025/2026") and `downloadedTo` (its folder if it was downloaded before, else null).

- **One course:** pick the one the user means. If the same lecture exists in several semesters, ask which one (or both).
- **A whole semester:** call `listCourses` with `semester`, e.g. "SoSe 2026".
- **"Update my courses" / "update everything":** take the courses whose `downloadedTo` is set.

If a tool says the session expired, call `tumLogin` and retry.

## 2. Ask only what's still open, in one message

Courses downloaded before need no questions: they go back to their folder with the extras chosen last time. For courses **not downloaded before**, ask everything at once, using your question/choice UI if you have one:

- **Where to save them.** Never guess a location. Each course gets its own folder inside a semester folder there, e.g. `<folder>/SoSe 2026/<course>/`. If other courses were downloaded before, suggest the folder they're in.
- **Which extras to include** (multiple choice, none by default):
  - **Links**: external URL activities, listed in the section notes
  - **Assignments**: descriptions and instructor-provided attachments (not submissions)
  - **Forums**: all other forums' discussions as markdown

Files, folders, pages, section texts, labels and the announcements forum are always included. Skip a question if the user already answered it. Only pass `extras` for courses downloaded before if the user wants to change them.

## 3. Download

Call `downloadCourse` with `courseIds`, and with `destination` (absolute path) and `extras` if you asked for them. Several courses can go in one call. Large courses can take a few minutes each.

Re-running is safe: it only adds new content, never stores a file twice and never deletes local files. Files that changed on Moodle are updated automatically and the old version is kept next to them as `<name> (old <date>).<ext>`.

If the result lists courses under **Not downloaded yet**, ask the user where to save those and call again with `destination`.

## 4. Report

Summarize briefly per course: the folder, how many files were added, updated (old versions kept) or unchanged, what was not downloaded (e.g. quizzes, or forums without the extra), files not regenerated because the user edited them, and any errors. Each course folder's `README.md` links to every section's `_section.md`.
