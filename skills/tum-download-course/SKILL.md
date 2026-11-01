---
name: tum-download-course
description: Download or update all content of a TUM Moodle course (files, folders, pages, section texts, optionally links, assignments and forums) into a local folder with the tuMCP `downloadCourse` tool. Use when the user wants to download, save, back up, mirror or sync a Moodle course, or update a course they downloaded before.
---

# Download a TUM Moodle course

## 1. Find the course

Call `listCourses` and pick the course the user means. If several match (e.g. the same lecture in different semesters), ask which one. If a tool says the session expired, call `tumLogin` and retry.

## 2. Ask, in one message

Ask everything you still need at once, using your question/choice UI if you have one:

- **Where to save it.** Never guess a location. The course gets its own subfolder inside the chosen folder. For an update, suggest the folder used last time if you know it.
- **Which extras to include** (multiple choice, none by default):
  - **Links**: external URL activities, listed in the section notes
  - **Assignments**: descriptions and instructor-provided attachments (not submissions)
  - **Forums**: all discussions, including announcements, as markdown

Files, folders, pages, section texts and labels are always included. Skip a question if the user already answered it.

## 3. Download

Call `downloadCourse` with `courseId`, the absolute `destination` path and `extras`. Large courses can take a few minutes.

Re-running is safe: it only adds new content, never stores a file twice and never deletes local files.

## 4. Handle changed files

If the result lists files under **CHANGED ON MOODLE**, Moodle has a newer version of files the user already has. Tell the user which files will be overwritten with the newer version and that you'll go ahead unless they object. Then:

- No objection: call `downloadCourse` again with the same arguments plus `overwriteAll: true`.
- They want only some overwritten: pass those paths in `overwritePaths`.
- They want something else (e.g. keep the old version as a backup): do that yourself first (e.g. rename the local file), then overwrite as agreed.

## 5. Report

Summarize briefly: the course folder path, how many files were added, unchanged or overwritten, what was not downloaded (unsupported activity types such as quizzes), and any errors. The course folder's `README.md` links to every section's `_section.md`.
