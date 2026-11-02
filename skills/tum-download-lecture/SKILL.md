---
name: tum-download-lecture
description: Download lecture recordings (videos), one, several or all of a course or semester, from TUM-Live (live.rbg.tum.de) as MP4 files with the tuMCP `listLectures` and `downloadLecture` tools. Use when the user wants to download, save or keep lecture videos, recordings or streams of a TUM course for offline viewing.
---

# Download TUM-Live lecture videos

## 1. Find the lectures

Call `listLectures` (optionally with `semester`, e.g. "WiSe 2025/2026"; it defaults to the current semester). It returns the user's TUM-Live courses, each with `slug`, `downloadsEnabled` and its recordings: `streamId`, `title`, `start` (Munich local time), `durationMin`, the officially downloadable `views` and the `streamViews` available from the stream.

If a tool says the user isn't logged in, call `liveLogin` and retry.

If the course the user means isn't listed, ask whether it's from another semester. TUM-Live only lists courses the user is enrolled in on TUMonline, or pinned on live.rbg.tum.de.

If `downloadsEnabled` is false, the lecturer turned off downloads for the course. Its lectures can still be saved from the stream the player plays, but only with the user's consent (see step 2).

## 2. Ask what's still open, in one message

Use your question/choice UI if you have one, and skip anything the user already said:

- **Which lectures.** Offer: all of them (the default), the ones since a date, or specific ones. If you list them, show the date and the title. For "everything this semester", take every course.
- **Courses with downloads turned off** (`downloadsEnabled: false`), only if any are among them: ask once whether to save those lectures from the stream. Say that the lecturer turned downloads off, so the copies are for the user's own viewing only and must not be shared or uploaded. This needs ffmpeg. If the user says no, leave those courses out.
- **Which version.** Only offer the views the lectures have:
  - **Combined** (the default): slides and camera together
  - **Presentation**: slides only
  - **Camera**: lecturer only
- **Where to save them.** Never guess a location. Each course gets its own folder inside a semester folder there, e.g. `<folder>/WiSe 2025-2026/<course>/`. If the user downloads Moodle courses with `downloadCourse`, suggest that same folder (see `downloadedTo` in `listCourses`). The videos then sit next to the Moodle course folders, which have slightly different names.

## 3. Download

Call `downloadLecture` once per course, with `course` (the slug), `semester`, `all: true` or `streamIds`, `view` and `destination` (an absolute path). Add `fromStream: true` only for courses with downloads turned off, and only if the user agreed.

If the tool says ffmpeg is missing, tell the user how to install it (the error says how) and stop.

Before calling it, tell the user it takes a while. TUM-Live converts each official download before sending it, which takes about a minute; stream downloads load in about 20-second parts. A lecture is a few hundred MB to over 1 GB. If many lectures are selected, mention the total time.

Re-running is safe: files that are already there are skipped. To get new lectures later, call `downloadLecture` again with `all: true` and the same folder: only the new ones are downloaded.

## 4. Report

Summarize briefly: the folder, which lectures were downloaded (and how big they were), which came from the stream (remind the user once that those are for personal use only), which were skipped because they were already there, any lecture downloaded in Combined because the chosen view was missing, and any errors. If TUM-Live was busy, suggest trying the failed lectures again later.
