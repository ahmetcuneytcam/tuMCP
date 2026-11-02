import { spawn } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MANIFEST_FILE, TRACK_LIMIT } from "./store.js";

/** Thrown when the `git` program isn't installed; every course folder is a git repo, so nothing can be saved. */
export class GitMissingError extends Error {
  constructor() {
    super(
      "Downloading courses needs git, which keeps the history of every course. Install it " +
        "(macOS: run `xcode-select --install`; Windows and Linux: https://git-scm.com/downloads) and try again.",
    );
  }
}

/** The user's own git settings (signing, hooks, line endings) must not change or break a sync. */
const CONFIG = [
  "-c", "user.name=tumcp",
  "-c", "user.email=tumcp@localhost",
  "-c", "commit.gpgsign=false",
  "-c", "core.quotepath=false",
  "-c", "core.autocrlf=false",
  "-c", "core.safecrlf=false",
  "-c", "core.hooksPath=.git/tumcp-no-hooks",
  "-c", "init.defaultBranch=main",
];

/** Without GIT_* variables from the environment (e.g. GIT_DIR), git can only act on the course folder. */
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function run(cwd: string | undefined, args: string[], input = ""): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...CONFIG, ...args], { cwd, env: ENV, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const r = await run(cwd, args, input);
  if (r.code !== 0) throw new Error(`git ${args.find((a) => !a.startsWith("-"))} failed: ${r.stderr.trim() || `exit code ${r.code}`}`);
  return r.stdout;
}

const nul = (paths: string[]) => paths.map((p) => `${p}\0`).join("");
const fromNul = (out: string) => out.split("\0").filter(Boolean);

export async function ensureGit(): Promise<void> {
  try {
    if ((await run(undefined, ["--version"])).code === 0) return;
  } catch {
    // spawn failed: git is not installed
  }
  throw new GitMissingError();
}

const exists = (path: string) => stat(path).then(() => true, () => false);

const BLOCK_START = "# >>> tumcp (managed automatically; add your own lines outside this block)";
const BLOCK_END = "# <<< tumcp";

/** A path relative to the folder as a .gitignore line that matches only that file. */
const ignoreLine = (path: string) => "/" + path.replace(/[\\*?[\]!#]/g, "\\$&").replace(/ $/, "\\ ");

/** Writes the tool's block in .gitignore; the user's own lines around it stay as they are. */
async function writeIgnoreBlock(folder: string, tooLarge: string[], limit: number): Promise<void> {
  const file = join(folder, ".gitignore");
  const current = await readFile(file, "utf8").catch(() => "");
  const start = current.indexOf(BLOCK_START);
  const end = current.indexOf(BLOCK_END, start);
  const own = start >= 0 && end >= 0 ? current.slice(0, start) + current.slice(end + BLOCK_END.length).replace(/^\r?\n/, "") : current;
  const block = [
    BLOCK_START,
    `/${MANIFEST_FILE}`,
    "/.tumcp-*.part",
    ...(tooLarge.length ? [`# Over ${Math.round(limit / 1024 / 1024)} MB, so not kept in the history:`, ...tooLarge.sort().map(ignoreLine)] : []),
    BLOCK_END,
  ].join("\n");
  const next = (own.trimEnd() ? `${own.trimEnd()}\n\n` : "") + block + "\n";
  if (next !== current) await writeFile(file, next);
}

export interface SyncCommit {
  /** Every file the tool keeps in the folder (relative paths), staged on a course's first commit. */
  tracked: string[];
  /** The files the tool wrote in this sync, staged on every later commit. */
  written: string[];
  /** The commit message, given whether this is the course's first commit. */
  message: (first: boolean) => string;
  /** Files over this many bytes are listed in .gitignore instead of being committed. */
  limit?: number;
}

/**
 * Commits a sync in the course folder's repo (created if needed). Only the tool's files are committed, so the
 * user's own notes stay out of it; after the first commit only the files written in this sync are, so a downloaded
 * file the user edited is never committed as if it came from Moodle. Returns whether a commit was made.
 */
export async function commitSync(folder: string, c: SyncCommit): Promise<boolean> {
  const limit = c.limit ?? TRACK_LIMIT;
  if (!(await exists(join(folder, ".git")))) await git(folder, ["init", "-q"]);
  const first = (await run(folder, ["rev-parse", "-q", "--verify", "HEAD"])).code !== 0;

  const sizes = new Map<string, number>();
  for (const path of new Set([...c.tracked, ...c.written])) {
    const size = await stat(join(folder, ...path.split("/"))).then((s) => s.size, () => undefined);
    if (size !== undefined) sizes.set(path, size);
  }
  const tooLarge = [...sizes].filter(([, size]) => size > limit).map(([path]) => path);
  await writeIgnoreBlock(folder, tooLarge, limit);

  // A file that was committed before and has grown too large leaves the history from now on (its old versions stay).
  const tracked = new Set(fromNul(await git(folder, ["ls-files", "-z"])));
  const untrack = tooLarge.filter((p) => tracked.has(p));
  if (untrack.length) await git(folder, ["--literal-pathspecs", "rm", "--cached", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], nul(untrack));

  // Files ignored by .gitignore (too large, or by the user's own lines) are left out.
  const candidates = [...new Set(first ? c.tracked : c.written)].filter((p) => sizes.has(p));
  const check = await run(folder, ["check-ignore", "-z", "--stdin", "--no-index"], nul(candidates));
  if (check.code > 1) throw new Error(`git check-ignore failed: ${check.stderr.trim()}`);
  const ignored = new Set(fromNul(check.stdout));
  const stage = [".gitignore", ...candidates.filter((p) => !ignored.has(p))];
  await git(folder, ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"], nul(stage));

  if ((await run(folder, ["diff", "--cached", "--quiet"])).code === 0) return false;
  await git(folder, ["commit", "-q", "--no-verify", "-F", "-"], c.message(first));
  return true;
}
