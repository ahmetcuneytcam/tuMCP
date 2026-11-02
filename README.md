# tuMCP

An MCP server that gives coding agents tools for TUM services. It works with Claude Code, Codex, Antigravity CLI, OpenCode and any other MCP client. It covers **TUM Moodle** (MCP tools) and **thesis topic search** (a skill).

## Tools

| Tool | Description |
| --- | --- |
| `tumLogin` | Opens Google Chrome on the TUM Shibboleth login page. After you sign in, the Moodle session is saved to `~/.tumcp/session.json`. |
| `listCourses` | Lists your enrolled Moodle courses with their semester (as in Moodle's semester filter) and, if downloaded, `downloadedTo`. Optional `classification`: `all` (default), `inprogress`, `past`, `future`. Optional `semester`, e.g. `SoSe 2026`. |
| `downloadCourse` | Downloads or updates one or more courses (`courseIds`) into `<destination>/<semester>/<course name>/`: files, folders, pages, section texts, labels and announcements, plus optional `extras` (`links`, `assignments`, `forums`). Re-running only adds what's new, never stores a file twice, and never deletes anything. Files that changed on Moodle are updated and the old version is kept as `<name> (old <date>)`. Courses downloaded before are remembered in `~/.tumcp/courses.json`, so updating them needs no `destination` or `extras`. |

## Skills

| Skill | Description |
| --- | --- |
| `tum-download-course` | Guides the agent through `listCourses` and `downloadCourse`: picks the courses (one, a whole semester, or everything downloaded before) and, only for new courses, asks where to save them and which extras to include. |
| `tum-thesis-search` | Finds open thesis topics (Bachelor's, Master's, Guided Research, IDP) across all seven TUM schools. It searches the public API of [thesis.aet.cit.tum.de](https://thesis.aet.cit.tum.de) first, then the websites of every relevant chair, found via each school's chairs overview ([`references/schools.md`](skills/tum-thesis-search/references/schools.md)) or [professoren.tum.de](https://www.professoren.tum.de/en/professors/tum-schools). It needs no login, and the agent reads pages with its own web or shell tools. |

TODO: myTUM Schwarzes Brett (`portal.mytum.de/schwarzesbrett/diplomarbeiten`) is only reachable from the Munich university network or eduVPN, so it isn't searched yet.

## Requirements

- Node.js ≥ 20
- Google Chrome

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
    <course name>/
      README.md               course summary, links to all sections
      .tumcp-manifest.json    what was downloaded, used for updates
      00 - General/
        _section.md           section text, labels, activity descriptions and links
        Slides 1.pdf
        Slides 2 (old 2026-05-03).pdf   previous version, kept when the file changed on Moodle
        <folder name>/...
        <page name>.md
        Announcements/        one markdown file per discussion
```

The manifest gives every item a stable key and stores its SHA-1 (which Moodle sends as the file's ETag). Updates use conditional requests, so unchanged files aren't downloaded again, and identical files attached in several places are stored once. `README.md` and `_section.md` are regenerated on every sync, unless you edited them: then they're left alone and the report says so.

## Development

```sh
npm install
npm run build
npm test
npx @modelcontextprotocol/inspector node bin/tumcp.js
```

When releasing, keep `version` in sync across `package.json`, `src/index.ts`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` and `.antigravity-plugin/plugin.json`.
