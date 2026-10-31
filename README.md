# tuMCP

A Claude Code plugin that gives agents tools for TUM services. Iteration 1 covers **TUM Moodle**.

## Tools

| Tool | Description |
| --- | --- |
| `tumLogin` | Opens Google Chrome on the TUM Shibboleth login page. After you sign in, the Moodle session is saved to `~/.tumcp/session.json`. |
| `listCourses` | Lists your enrolled Moodle courses. Optional `classification`: `all` (default), `inprogress`, `past`, `future`. |

## How it works

TUM Moodle has the Moodle mobile web service disabled, so there is no API token. Instead, `tumLogin` drives a real Chrome window (via `playwright-core`, using your installed Chrome). It captures the `MoodleSession` cookie and `sesskey`, and the tools then call Moodle's AJAX endpoint (`/lib/ajax/service.php`), the same API the Moodle web UI uses.

The Chrome profile lives in `~/.tumcp/chrome-profile`, so while your TUM IdP session is still valid, logging in again needs no typing. Moodle sessions expire after a while; tools then return an error telling the agent to call `login`.

## Requirements

- Node.js ≥ 20
- Google Chrome

## Usage

```sh
claude --plugin-dir /path/to/tuMCP
```

On first start the plugin runs `npm ci --omit=dev` to install its runtime dependencies. `dist/` is committed, so no build step is needed.

## Development

```sh
npm install
npm run build
npx @modelcontextprotocol/inspector node dist/index.js
```
