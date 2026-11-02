# tuMCP

An MCP server that gives coding agents tools for TUM services. It works with Claude Code, Codex, Antigravity CLI, OpenCode and any other MCP client. It covers **TUM Moodle**, the **TUMonline calendar** and **TUM-Live lecture recordings** (MCP tools), and **thesis topic search** (a skill).

## Tools

| Tool | Description |
| --- | --- |
| `tumLogin` | Opens Google Chrome on the TUM Shibboleth login page. After you sign in, the Moodle session is saved to `~/.tumcp/session.json`. |
| `listCourses` | Lists your enrolled Moodle courses with their semester (as in Moodle's semester filter) and, if downloaded, `downloadedTo`. Optional `classification`: `all` (default), `inprogress`, `past`, `future`. Optional `semester`, e.g. `SoSe 2026`. |
| `downloadCourse` | Downloads or updates one or more courses (`courseIds`) into `<destination>/<semester>/<course name>/`: files, folders, pages, section texts, labels and announcements, plus optional `extras` (`links`, `assignments`, `forums`). Re-running only adds what's new, never stores a file twice, and never deletes anything. Each course folder is a git repo and every sync is a commit, so files that changed on Moodle are updated in place and their earlier versions stay in the git history. Courses downloaded before are remembered in `~/.tumcp/courses.json`, so updating them needs no `destination` or `extras`. |
| `campusLogin` | Connects to TUMonline (campus.tum.de). Opens Chrome, where you enter your TUM ID and then activate the new token "tuMCP" (with the *Kalender* permission) under Token-Management. The token is saved to `~/.tumcp/campus.json`. |
| `getCalendar` | Your personal TUMonline calendar (lectures, exercises, exams, own appointments) for a date range: optional `from` and `to` (`YYYY-MM-DD`), by default today and the next 7 days. Times are Munich local time. Cancelled events have `cancelled: true`. |
| `liveLogin` | Logs in to TUM-Live (live.rbg.tum.de) via TUM Shibboleth in Chrome. The session is saved to `~/.tumcp/live.json`. |
| `listLectures` | Your TUM-Live courses of a semester (optional `semester`, by default the current one; optional `course` slug) with their recordings: `streamId`, title, start, duration the officially downloadable `views` (`Combined`, `Camera`, `Presentation`) and the `streamViews` available with `fromStream`. `downloadsEnabled: false` means the lecturer turned off downloads. |
| `downloadLecture` | Downloads recordings of one course (`course` slug, `semester`), either `all: true` or the given `streamIds`, as MP4 files into `<destination>/<semester>/<course name>/<date> <time> – <title> (<view>).mp4`. Optional `view`, by default `Combined`. Files already there are skipped. With `fromStream: true`, lectures of courses with downloads turned off are saved from the stream the player plays (needs ffmpeg). |

## Skills

| Skill | Description |
| --- | --- |
| `tum-download-course` | Guides the agent through `listCourses` and `downloadCourse`: picks the courses (one, a whole semester, or everything downloaded before), asks whether to skip an empty separate exercise course whose exercises are in the lecture course, and, only for new courses, asks where to save them and which extras to include. |
| `tum-download-lecture` | Guides the agent through `listLectures` and `downloadLecture`: asks which lectures, which version (combined, slides or camera) and where to save them, and explains that each lecture takes about a minute. |
| `tum-thesis-search` | Finds open thesis topics (Bachelor's, Master's, Guided Research, IDP) across all seven TUM schools. It searches the public API of [thesis.aet.cit.tum.de](https://thesis.aet.cit.tum.de) first, then the websites of every relevant chair, found via each school's chairs overview ([`references/schools.md`](skills/tum-thesis-search/references/schools.md)) or [professoren.tum.de](https://www.professoren.tum.de/en/professors/tum-schools). It needs no login, and the agent reads pages with its own web or shell tools. |

TODO: myTUM Schwarzes Brett (`portal.mytum.de/schwarzesbrett/diplomarbeiten`) is only reachable from the Munich university network or eduVPN, so it isn't searched yet.

## Requirements

- Node.js ≥ 20
- Google Chrome
- git (`downloadCourse` keeps each course's history in a git repo)
- ffmpeg, only for `downloadLecture` with `fromStream` (`brew install ffmpeg`)

## Install

Clone the repo. Every client runs the same launcher, `node /path/to/tuMCP/bin/tumcp.js`. On first start it installs the runtime dependencies (`npm ci --omit=dev`). `dist/` is committed, so there is no build step.

### Claude Code
```sh
claude plugin marketplace add ahmetcuneytcam/tuMCP
claude plugin install tumcp@tumcp
```
Or for local development: `claude --plugin-dir /path/to/tuMCP`. Manifests: `.claude-plugin/` + `.mcp.json`.

### Codex
```sh
codex plugin marketplace add ahmetcuneytcam/tuMCP   # or a local path
codex plugin add tumcp@tumcp
```
Manifests: `.agents/plugins/marketplace.json`, `.codex-plugin/plugin.json` + `.codex-mcp.json`.

### Antigravity CLI (`agy`)
```sh
agy plugin install /path/to/tuMCP
```
Manifests: `.antigravity-plugin/plugin.json` + `mcp_config.json`. Without the plugin: `agy mcp add tum node /path/to/tuMCP/bin/tumcp.js`.

### OpenCode
Add to `opencode.json`:
```json
{
  "mcp": {
    "tum": { "type": "local", "command": ["node", "/path/to/tuMCP/bin/tumcp.js"] }
  }
}
```

The skills live in `skills/`. Copy or symlink them into OpenCode's skills directory (e.g. `~/.config/opencode/skills/`).

### Any other MCP client
Use a stdio server with command `node` and args `["/path/to/tuMCP/bin/tumcp.js"]`. If the client supports `SKILL.md` skills, point it at `skills/`.

## How it works

TUM Moodle has the Moodle mobile web service disabled, so there is no API token. Instead, `tumLogin` drives a real Chrome window (via `playwright-core`, using your installed Chrome). It captures the `MoodleSession` cookie and `sesskey`, and the tools then call Moodle's AJAX endpoint (`/lib/ajax/service.php`), the same API the Moodle web UI uses.

The Chrome profile lives in `~/.tumcp/chrome-profile`, so while your TUM IdP session is still valid, logging in again needs no typing. Moodle sessions expire after a while; tools then return an error telling the agent to call `tumLogin`.

`downloadCourse` reads the course structure from `core_courseformat_get_state` (AJAX) and fetches pages and files with the session cookie, the same way your browser does. The semester comes from the "Semester" filter of "Meine Kursübersicht" on Moodle's start page. The folders look like this:

```
<destination>/
  SoSe 2026/
    <course name>/            a git repo, one commit per sync
      README.md               course summary, links to all sections
      .gitignore              lists files over 100 MB, which are left out of the history
      .tumcp-manifest.json    what was downloaded, used for updates
      00 - General/
        _section.md           section text, labels, activity descriptions and links
        Slides 1.pdf
        Slides 2.pdf
        <folder name>/...
        <page name>.md
        Announcements/        one markdown file per discussion
```

The manifest gives every item a stable key and stores its SHA-1 (which Moodle sends as the file's ETag). Updates use conditional requests, so unchanged files aren't downloaded again, and identical files attached in several places are stored once. `README.md` and `_section.md` are regenerated on every sync, unless you edited them: then they're left alone and the report says so.

Each sync is committed to the course folder's git repo (`Sync 2026-11-02: 3 added, 1 updated`, with the files listed in the message), so `git log` shows what changed and when, and `git show` brings back any earlier version. Only files the tool downloaded or generated in that sync are committed: your own notes in the folder, and your edits to downloaded files, stay out of it. Files over 100 MB are listed in `.gitignore` instead. When one of them changes on Moodle, or a file you edited changes there, the previous version is kept next to it as `<name> (old <date>)`. The commits use the author `tumcp` and ignore your git hooks and signing settings.

### TUMonline

TUMonline has a separate web-service API (`campus.tum.de/tumonline/wbservicesbasic.*`), the one the [TUM Campus App](https://github.com/TUM-Dev/campus_flutter) uses. It doesn't use the Moodle session. It uses a personal token instead:

1. `campusLogin` opens Chrome with a small local form where you enter your TUM ID. tuMCP calls `requestToken` with it, and TUMonline creates a token named "tuMCP" and emails you.
2. A second tab opens campus.tum.de. There you activate the token under Token-Management and allow *Kalender*. Chrome uses the same profile as `tumLogin`, so you are usually already logged in.
3. tuMCP checks every few seconds and closes the window as soon as the token can read your calendar.

Your TUM ID and the token never reach the AI model. They are not tool arguments, they are not in any tool result or error, and the TUM ID isn't stored. If you delete the token in TUMonline, `getCalendar` asks the agent to call `campusLogin` again. A saved token that isn't activated yet is reused, so you don't collect extra tokens (TUMonline allows 10 per user).

`getCalendar` calls `wbservicesbasic.kalender` and returns only the events in the requested range.

### TUM-Live

TUM-Live (live.rbg.tum.de) runs [gocast](https://github.com/TUM-Dev/gocast). `liveLogin` opens its TUM login (`/saml/out`) in the same Chrome profile, so you are usually signed in right away, and saves the `jwt` session cookie (valid for 7 days). `listLectures` reads `/api/v2/courses/enrolled` and `/api/v2/courses/{slug}`, the API the website uses.

Each recording comes with signed download links, one per version (combined, camera, presentation). TUM-Live only adds these links when the lecturer has enabled downloads for the course. tuMCP doesn't work around this. TUM-Live's server converts each recording to an MP4 before sending it, so no ffmpeg is needed locally. When too many downloads are running, the server asks the client to wait, and `downloadLecture` retries. When the lecturer turned downloads off, the API still gives the signed HLS playlist the player uses. With `fromStream: true`, `downloadLecture` fetches its MPEG-TS segments (about 20 seconds each, three at a time, in order, with retries) and remuxes them into an MP4 with `ffmpeg -c copy`, which doesn't re-encode. ffmpeg only reads the local file, so the signed links never appear in a process list. The lecturer chose not to offer downloads, so these copies are for your own viewing only: don't share or upload them. The agent asks you before using this option.

Files are written as `<name>.part` and renamed when complete, so a file with the final name is always whole and re-running skips it. The cookie and the signed links never reach the AI model.

## Development

```sh
npm install
npm run build
npm test
npx @modelcontextprotocol/inspector node bin/tumcp.js
```

When releasing, keep `version` in sync across `package.json`, `src/index.ts`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` and `.antigravity-plugin/plugin.json`.
