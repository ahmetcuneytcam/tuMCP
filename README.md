# tuMCP

An MCP server that gives coding agents tools for TUM services. It works with Claude Code, Codex, Antigravity CLI, OpenCode and any other MCP client. Iteration 1 covers **TUM Moodle**.

## Tools

| Tool | Description |
| --- | --- |
| `tumLogin` | Opens Google Chrome on the TUM Shibboleth login page. After you sign in, the Moodle session is saved to `~/.tumcp/session.json`. |
| `listCourses` | Lists your enrolled Moodle courses. Optional `classification`: `all` (default), `inprogress`, `past`, `future`. |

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

### Any other MCP client
Use a stdio server with command `node` and args `["/path/to/tuMCP/bin/tumcp.js"]`.

## How it works

TUM Moodle has the Moodle mobile web service disabled, so there is no API token. Instead, `tumLogin` drives a real Chrome window (via `playwright-core`, using your installed Chrome). It captures the `MoodleSession` cookie and `sesskey`, and the tools then call Moodle's AJAX endpoint (`/lib/ajax/service.php`), the same API the Moodle web UI uses.

The Chrome profile lives in `~/.tumcp/chrome-profile`, so while your TUM IdP session is still valid, logging in again needs no typing. Moodle sessions expire after a while; tools then return an error telling the agent to call `tumLogin`.

## Development

```sh
npm install
npm run build
npx @modelcontextprotocol/inspector node bin/tumcp.js
```

When releasing, keep `version` in sync across `package.json`, `src/index.ts`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` and `.antigravity-plugin/plugin.json`.
