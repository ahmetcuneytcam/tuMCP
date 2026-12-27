// End-to-end check of the published package: packs tuMCP, starts it the way a new user's MCP client does
// (`npx -y tumcp-server`, from an empty directory with an empty npm cache) and lists its tools over stdio.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_TOOLS = [
  "tumLogin", "listCourses", "downloadCourse", "campusLogin",
  "getCalendar", "liveLogin", "listLectures", "downloadLecture",
];

const fail = (msg) => {
  console.error(`smoke: FAIL: ${msg}`);
  process.exitCode = 1;
};

const work = mkdtempSync(join(tmpdir(), "tumcp-smoke-"));
const npm = (args, cwd) =>
  execFileSync("npm", args, { cwd, encoding: "utf8", shell: process.platform === "win32" });

try {
  // 1. Pack and check the tarball contents.
  const [pack] = JSON.parse(npm(["pack", "--json", "--pack-destination", work], root));
  const files = pack.files.map((f) => f.path.replaceAll("\\", "/"));
  for (const need of ["bin/tumcp.js", "dist/index.js", "package.json", "README.md", "LICENSE"]) {
    if (!files.includes(need)) fail(`tarball lacks ${need}`);
  }
  if (!files.some((f) => f.startsWith("skills/") && f.endsWith("SKILL.md"))) fail("tarball lacks skills/");
  for (const bad of ["src/", "test/", "scripts/", "node_modules/", ".github/"]) {
    if (files.some((f) => f.startsWith(bad))) fail(`tarball includes ${bad}`);
  }
  console.error(`smoke: packed ${pack.filename} (${files.length} files)`);

  // 2. Start it like `npx -y tumcp-server`, with a fresh cache so nothing from this machine is reused.
  const transport = new StdioClientTransport({
    command: "npx",
    args: ["-y", `file:${join(work, pack.filename)}`], // without "file:", npx runs the path as a command
    cwd: work,
    env: { ...process.env, npm_config_cache: join(work, "npm-cache"), npm_config_update_notifier: "false" },
    stderr: "inherit",
  });
  // Anything on stdout that isn't JSON-RPC breaks MCP clients; the SDK reports it as a transport error.
  transport.onerror = (e) => fail(`transport error (non-JSON-RPC output on stdout?): ${e.message}`);
  const client = new Client({ name: "tumcp-smoke", version: "0" });
  await client.connect(transport, { timeout: 180_000 });

  const { version } = client.getServerVersion();
  if (version !== pack.version) fail(`server reports version ${version}, package is ${pack.version}`);

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const t of EXPECTED_TOOLS) if (!names.includes(t)) fail(`tool ${t} missing`);
  console.error(`smoke: server ${version} lists ${names.length} tools`);
  await client.close();
} catch (e) {
  fail(e instanceof Error ? e.stack : String(e));
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}

if (!process.exitCode) console.error("smoke: OK");
