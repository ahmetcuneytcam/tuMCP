# tuMCP

Your TUM Moodle courses, TUMonline calendar and TUM-Live lecture recordings, inside your AI agent. tuMCP is an MCP server that works with Claude Code, Codex, Cursor, VS Code, Claude Desktop, Antigravity, Gemini CLI, OpenCode and any other MCP client.

> **Unofficial.** tuMCP is an independent project. It is not made, endorsed or supported by the Technical University of Munich (TUM). See the [legal notice](#legal-notice).

[![npm](https://img.shields.io/npm/v/tumcp-server)](https://www.npmjs.com/package/tumcp-server)
[![CI](https://github.com/ahmetcuneytcam/tuMCP/actions/workflows/ci.yml/badge.svg)](https://github.com/ahmetcuneytcam/tuMCP/actions/workflows/ci.yml)

## What you can ask

- *"When are my exams? Make me a study plan for each one, based on the slides and exercises in my Moodle courses."*
- *"I missed Tuesday's lecture. Download the recording and summarize the slides for me."*
- *"Update my courses. What's new since last week, and did I miss any announcements?"*
- *"Quiz me on the last three lectures of my networks course."*
- *"Find open Master's thesis topics that fit the courses I've taken."*

tuMCP gets the dates, files and recordings; your agent does the planning, summarizing and quizzing.

## Install

You need:

- [Node.js](https://nodejs.org) 22.12 or newer
- [Google Chrome](https://www.google.com/chrome/), for the TUM login
- [Git](https://git-scm.com/downloads), to download courses

**Easiest:** paste this into your agent and let it do the setup:

```text
Install the tuMCP MCP server for me. It is the npm package "tumcp-server", a stdio server started with
"npx -y tumcp-server", named "tumcp". Instructions for each client: https://github.com/ahmetcuneytcam/tuMCP#install
```

Or pick your client:

<details>
<summary><b>Claude Code</b></summary>

As a plugin, with the skills included:

```sh
claude plugin marketplace add ahmetcuneytcam/tuMCP
claude plugin install tumcp@tumcp
```

Only the MCP server: `claude mcp add --scope user tumcp -- npx -y tumcp-server`
</details>

<details>
<summary><b>Codex</b></summary>

As a plugin, with the skills included:

```sh
codex plugin marketplace add ahmetcuneytcam/tuMCP
codex plugin add tumcp@tumcp
```

Only the MCP server: `codex mcp add tumcp -- npx -y tumcp-server`
</details>

<details>
<summary><b>Cursor</b></summary>

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=tumcp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInR1bWNwLXNlcnZlciJdfQ==)

Or add this to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "tumcp": { "command": "npx", "args": ["-y", "tumcp-server"] }
  }
}
```
</details>

<details>
<summary><b>VS Code (GitHub Copilot)</b></summary>

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_tuMCP-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect/mcp/install?name=tumcp&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22tumcp-server%22%5D%7D)

Or run:

```sh
code --add-mcp '{"name":"tumcp","type":"stdio","command":"npx","args":["-y","tumcp-server"]}'
```
</details>

<details>
<summary><b>Claude Desktop</b></summary>

Open Settings → Developer → Edit Config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows), add this, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "tumcp": { "command": "npx", "args": ["-y", "tumcp-server"] }
  }
}
```
</details>

<details>
<summary><b>Antigravity CLI</b></summary>

```sh
agy mcp add tumcp -- npx -y tumcp-server
```

To install it as a plugin with the skills, see [Install from source](#install-from-source).
</details>

<details>
<summary><b>Gemini CLI</b></summary>

Add this to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "tumcp": { "command": "npx", "args": ["-y", "tumcp-server"] }
  }
}
```
</details>

<details>
<summary><b>OpenCode</b></summary>

Add this to `~/.config/opencode/opencode.json` (or `opencode.json` in a project):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "tumcp": { "type": "local", "command": ["npx", "-y", "tumcp-server"] }
  }
}
```
</details>

<details>
<summary><b>Any other MCP client</b></summary>

Add a stdio server named `tumcp` with command `npx` and arguments `-y tumcp-server`. On Windows, if the client can't find `npx`, use command `cmd` with arguments `/c npx -y tumcp-server`.
</details>

## Privacy

- **Your password:** you enter it on TUM's own login page in Chrome. tuMCP doesn't read or store it.
- **Your sessions and tokens** are saved on your computer, in `~/.tumcp`, and are only sent to TUM's services. Delete that folder to remove them.
- **tuMCP never passes** your TUM ID, sessions or tokens to your AI agent.
- **Your AI agent does see the results,** such as course names, calendar entries and the files it opens. Your AI provider processes them like the rest of your chat.

## Tools

| Tool | What it does |
| --- | --- |
| `tumLogin` | Logs you in to TUM Moodle. |
| `listCourses` | Lists your Moodle courses, by semester if you like. |
| `downloadCourse` | Downloads courses to your computer, or updates them with what's new. |
| `campusLogin` | Connects tuMCP to TUMonline. |
| `getCalendar` | Shows your lectures, exercises, exams and appointments for any dates. |
| `liveLogin` | Logs you in to TUM-Live. |
| `listLectures` | Lists the lecture recordings of your TUM-Live courses. |
| `downloadLecture` | Downloads recordings as MP4 files. |

Skills, included in the Claude Code and Codex plugins (otherwise run `npx skills add ahmetcuneytcam/tuMCP -g`):

- **`tum-download-course`** picks the right courses, and asks where to save them and what to include.
- **`tum-download-lecture`** asks which recordings and which view (combined, slides or camera) you want.
- **`tum-thesis-search`** finds open thesis topics across all TUM schools. It needs no login.

## Good to know

### How downloaded courses are organized

Updating a course only adds what's new and never deletes anything. Each course folder is a git repo, so you can always go back to an earlier version of a file.

<details>
<summary>Folder structure and history</summary>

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
</details>

### Saving lectures with downloads turned off

Some lecturers turn off downloads for their TUM-Live course. tuMCP can still save those lectures from the stream the video player plays, for your own viewing. **This is off by default, and it can't be turned on through the tool; it's meant to be set by you.** The setting is an environment variable of the MCP server, not a tool option, and as long as it is off, the agent doesn't even see the option.

To turn it on, set `TUMCP_ALLOW_STREAM=1` for tuMCP and restart your client. It also needs ffmpeg (e.g. `brew install ffmpeg`).

- **Claude Code:** `claude mcp add --scope user -e TUMCP_ALLOW_STREAM=1 tumcp -- npx -y tumcp-server`, or with the plugin: add `export TUMCP_ALLOW_STREAM=1` to your shell profile (e.g. `~/.zshrc`).
- **Codex:** `codex mcp add --env TUMCP_ALLOW_STREAM=1 tumcp -- npx -y tumcp-server`, or with the plugin: add `export TUMCP_ALLOW_STREAM=1` to your shell profile.
- **Clients with a JSON config** (Cursor, VS Code, Claude Desktop, Gemini CLI, …): add `"env": { "TUMCP_ALLOW_STREAM": "1" }` next to `"command"` and `"args"`. OpenCode uses `"environment"` instead of `"env"`.

Every lecture saved this way carries this notice, in the tool's report, in the MP4 file's metadata (`comment` and `copyright`) and in a `NOTICE.txt` in the course folder:

> These lectures were saved from the TUM-Live stream although the lecturer did not offer a download. They are protected by copyright (the lecturer and TUM hold the rights) and are only for your own study: do not share, upload or publish them, not even in part.

### How it works

<details>
<summary>Moodle, TUMonline and TUM-Live in detail</summary>

**Moodle**

TUM Moodle has the Moodle mobile web service disabled, so there is no API token. Instead, `tumLogin` drives a real Chrome window (via `playwright-core`, using your installed Chrome). It captures the `MoodleSession` cookie and `sesskey`, and the tools then call Moodle's AJAX endpoint (`/lib/ajax/service.php`), the same API the Moodle web UI uses.

The Chrome profile lives in `~/.tumcp/chrome-profile`, so while your TUM IdP session is still valid, logging in again needs no typing. Moodle sessions expire after a while; tools then return an error telling the agent to call `tumLogin`.

`downloadCourse` reads the course structure from `core_courseformat_get_state` (AJAX) and fetches pages and files with the session cookie, the same way your browser does. The semester comes from the "Semester" filter of "Meine Kursübersicht" on Moodle's start page.

**TUMonline**

TUMonline has a separate web-service API (`campus.tum.de/tumonline/wbservicesbasic.*`), the one the [TUM Campus App](https://github.com/TUM-Dev/campus_flutter) uses. It doesn't use the Moodle session. It uses a personal token instead:

1. `campusLogin` opens Chrome with a small local form where you enter your TUM ID. tuMCP calls `requestToken` with it, and TUMonline creates a token named "tuMCP" and emails you.
2. A second tab opens campus.tum.de. There you activate the token under Token-Management and allow *Kalender*. Chrome uses the same profile as `tumLogin`, so you are usually already logged in.
3. tuMCP checks every few seconds and closes the window as soon as the token can read your calendar.

Your TUM ID and the token never reach the AI model. They are not tool arguments, they are not in any tool result or error, and the TUM ID isn't stored. If you delete the token in TUMonline, `getCalendar` asks the agent to call `campusLogin` again. A saved token that isn't activated yet is reused, so you don't collect extra tokens (TUMonline allows 10 per user).

`getCalendar` calls `wbservicesbasic.kalender` and returns only the events in the requested range.

**TUM-Live**

TUM-Live (live.rbg.tum.de) runs [gocast](https://github.com/TUM-Dev/gocast). `liveLogin` opens its TUM login (`/saml/out`) in the same Chrome profile, so you are usually signed in right away, and saves the `jwt` session cookie (valid for 7 days). `listLectures` reads `/api/v2/courses/enrolled` and `/api/v2/courses/{slug}`, the API the website uses.

Each recording comes with signed download links, one per version (combined, camera, presentation). TUM-Live only adds these links when the lecturer has enabled downloads for the course; by default, tuMCP only downloads lectures that have them. TUM-Live's server converts each recording to an MP4 before sending it, so no ffmpeg is needed locally. When too many downloads are running, the server asks the client to wait, and `downloadLecture` retries.

When the lecturer turned downloads off, the API still gives the signed HLS playlist the player uses. Only if you [turned it on](#saving-lectures-with-downloads-turned-off) (`TUMCP_ALLOW_STREAM=1`), `downloadLecture` offers `fromStream`, and the agent asks you before using it. It then fetches the playlist's MPEG-TS segments (about 20 seconds each, three at a time, in order, with retries) and remuxes them into an MP4 with `ffmpeg -c copy`, which doesn't re-encode, writing the personal-use notice into the file's metadata. ffmpeg only reads the local file, so the signed links never appear in a process list. The lecturer chose not to offer downloads, so these copies are for your own viewing only: don't share or upload them.

Files are written as `<name>.part` and renamed when complete, so a file with the final name is always whole and re-running skips it. The cookie and the signed links never reach the AI model.
</details>

## Development

```sh
npm install
npm run build
npm test
npm run smoke   # packs the package and starts it with npx, like a new user's client
npx @modelcontextprotocol/inspector node bin/tumcp.js
```

Commit `dist/` together with your `src/` changes; CI checks that they match.

### Install from source

Clone the repo. Every client runs the same launcher, `node /path/to/tuMCP/bin/tumcp.js`. On first start it installs the runtime dependencies (`npm ci --omit=dev`). `dist/` is committed, so there is no build step.

- **Claude Code:** `claude --plugin-dir /path/to/tuMCP`. Manifests: `.claude-plugin/` + `.mcp.json`.
- **Codex:** `codex plugin marketplace add /path/to/tuMCP`, then `codex plugin add tumcp@tumcp`. Manifests: `.agents/plugins/marketplace.json`, `.codex-plugin/plugin.json` + `.codex-mcp.json`.
- **Antigravity CLI:** `agy plugin install /path/to/tuMCP` (with the skills). Manifests: `.antigravity-plugin/plugin.json` + `mcp_config.json`.
- **Any other client:** a stdio server with command `node` and args `["/path/to/tuMCP/bin/tumcp.js"]`. If the client supports `SKILL.md` skills, point it at `skills/`.

### Releasing

Releases are automated with [release-please](https://github.com/googleapis/release-please) and need [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `feat!:` …). After every merge to `main`, release-please opens or updates a release PR that bumps the version in `package.json` and the plugin manifests and writes `CHANGELOG.md`. While the version is below 1.0, `feat` bumps the minor version and `fix` the patch version. Merging the release PR tags the release, and CI publishes it to npm (trusted publishing with provenance, no token).

## Legal notice

- **Unofficial.** tuMCP is an independent open-source project. It is not made, endorsed or supported by TUM, its IT services (including the RBG, which runs TUM-Live) or the TUM-Live team. "TUM" is only used to say which services it works with.
- **For your own study only.** Moodle files, pages and lecture recordings are protected by copyright; the rights belong to the lecturers and TUM. tuMCP only downloads what your own TUM account can already open, for your personal use. Don't share, upload or publish what it downloads. This applies most of all to [lectures saved from the stream](#saving-lectures-with-downloads-turned-off): their lecturer chose not to offer a download.
- **Your responsibility.** You are responsible for using tuMCP in line with the law and TUM's rules for its IT services. tuMCP is provided "as is", without any warranty, under the [MIT license](LICENSE).
