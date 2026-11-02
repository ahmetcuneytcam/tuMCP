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

### Separate exercise courses

Some lectures have a second Moodle course for the exercises next to the lecture course, in the same semester and usually with the same module code, e.g. "Übungen zu Grundlagen: Rechnernetze und Verteilte Systeme (IN0010), Mo, Di" next to "Grundlagen: Rechnernetze und Verteilte Systeme (IN0010)". Other names: "Übung", "Tutorübungen", "Tutorien", "Zentralübung", "Exercises", "Tutorials". Often the exercise course is empty and the exercise sheets and solutions are in the lecture course itself.

When such a pair is among the courses you'd download (also for a whole semester) and was not downloaded before, ask the user in the same message as step 2:

- **Lecture course only** (recommended when they say the exercise course is empty): the exercises are in the lecture course.
- **Both**: if they aren't sure or the exercise course has its own material.

If the user asks for one of the two by name, still mention the other one and ask. When they download both and the exercise course comes back with nothing added, tell them it's empty and that the exercises are in the lecture course's folder.

Later, when the user asks about a course's exercises (sheets, solutions, Übungsblätter), look in the lecture course's folder if its exercise course is empty or wasn't downloaded.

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

Re-running is safe: it only adds new content, never stores a file twice and never deletes local files. Files that changed on Moodle are updated in place, and every sync is a commit in the course folder's git repo, so earlier versions stay in the history (see section 5).

If the tool says git is missing, tell the user how to install it (the error says how) and stop.

If the result lists courses under **Not downloaded yet**, ask the user where to save those and call again with `destination`.

## 4. Report

Summarize briefly per course: the folder, how many files were added, updated (earlier versions in the history) or unchanged, what was not downloaded (e.g. quizzes, or forums without the extra), files not regenerated because the user edited them, and any errors. Each course folder's `README.md` links to every section's `_section.md`.

## 5. Changes and older versions

Each course folder (`downloadedTo` in `listCourses`) is a git repo with one commit per sync. When the user asks what changed in a course or wants an earlier version of a file, use git on that folder yourself:

- What the last sync changed: `git -C "<folder>" show --stat --format="%s%n%n%b" HEAD`
- What changed since a date: `git -C "<folder>" log --since="2026-10-01" --name-status --format="%ad %s" --date=short`
- History of one file: `git -C "<folder>" log --follow --format="%h %ad %s" --date=short -- "<file>"`
- What changed inside a text file (markdown pages, forum discussions, `_section.md`): `git -C "<folder>" diff <commit>~1 <commit> -- "<file>"`
- An earlier version: show text with `git -C "<folder>" show <commit>:"<file>"`. For the user to open it, save a copy next to the file: `git -C "<folder>" show <commit>:"<file>" > "<folder>/<dir>/<name> (version <date>).<ext>"`.

Only read from the history. Never run `checkout`, `reset`, `restore`, `stash` or `commit` there: the folder must keep the latest version, and the user's own notes and edits are not in the history.

Files over 100 MB (listed in `.gitignore`) have no history. When one of them changed on Moodle, or a downloaded file the user edited changed there, the previous version is kept next to it as `<name> (old <date>).<ext>`.
