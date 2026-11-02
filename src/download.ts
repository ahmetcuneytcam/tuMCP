import { parse, type HTMLElement } from "node-html-parser";
import TurndownService from "turndown";
import { access } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { MOODLE_URL, NotAuthenticatedError } from "./auth.js";
import { CourseLookup, getCourseState, moodleFetch, moodlePage, semesterOf, type CourseState } from "./moodle.js";
import { Registry, RegistryDamagedError } from "./registry.js";
import { semesterFolder } from "./semester.js";
import { commitSync, ensureGit } from "./git.js";
import { CourseStore, sanitize } from "./store.js";

export const EXTRAS = ["links", "assignments", "forums"] as const;
export type Extra = (typeof EXTRAS)[number];

export interface DownloadOptions {
  courseId: number;
  destination: string;
  extras: Extra[];
  /** The course folder of an earlier download, if known, so it is updated in place. */
  knownFolder?: string;
  /** Shared by the courses of a batch, so the course list and semesters are loaded once. */
  lookup?: CourseLookup;
  onProgress?: (done: number, total: number, message: string) => void;
}

type Cm = CourseState["cm"][number];
type Section = CourseState["section"][number];

const CONCURRENCY = 4;
const MAX_FORUM_PAGES = 50;
/** Discussions loaded at once per forum, on top of the activity downloads already running. */
const FORUM_CONCURRENCY = 2;
/** Files loaded at once per folder or assignment, on top of the activity downloads already running. */
const FILE_CONCURRENCY = 2;

const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
turndown.remove(["script", "style"]);
const toMarkdown = (html: string | undefined) => (html ? turndown.turndown(html).trim() : "");
const decode = (text: string) => parse(text).text.trim();
const mdLink = (text: string, target: string) => `[${text.replace(/[[\]]/g, "\\$&")}](<${target}>)`;

/** Decoded last path segment of a pluginfile.php URL, i.e. the file name. */
const fileNameOf = (url: URL) => decodeURIComponent(url.pathname.split("/").pop() || "file");

class Downloader {
  private readonly summaries = new Map<string, string>();
  private readonly cmElements = new Map<string, HTMLElement>();
  readonly skipped = new Map<string, number>();
  readonly errors: string[] = [];

  constructor(
    private readonly store: CourseStore,
    private readonly extras: Set<Extra>,
  ) {}

  /** Indexes section summaries and activity elements (labels, descriptions) from a course page. */
  indexCoursePage(html: string) {
    const root = parse(html);
    for (const section of root.querySelectorAll("[data-for='section']")) {
      const id = section.getAttribute("data-id");
      if (!id || this.summaries.has(id)) continue;
      const summary = section.querySelector(".summarytext");
      const own = summary && summary.closest("[data-for='section']") === section;
      this.summaries.set(id, own ? toMarkdown(summary.innerHTML) : "");
    }
    for (const cm of root.querySelectorAll("[data-for='cmitem']")) {
      const id = cm.getAttribute("data-id");
      if (id && !this.cmElements.has(id)) this.cmElements.set(id, cm);
    }
  }

  hasSection(id: string) {
    return this.summaries.has(id);
  }

  summary(id: string) {
    return this.summaries.get(id) ?? "";
  }

  /** Text shown for the activity on the course page: a label's content or an activity's description. */
  private description(cm: Cm) {
    return toMarkdown(this.cmElements.get(cm.id)?.querySelector(".activity-altcontent")?.innerHTML);
  }

  /** Downloads one activity into `dir` and returns its markdown block for the section index. */
  async activity(cm: Cm, dir: string): Promise<string> {
    const name = decode(cm.name);
    const description = this.description(cm);
    const block = (title: string, ...body: string[]) => [`### ${title}`, ...body].filter(Boolean).join("\n\n");
    // A folder or forum with nothing in it has no local folder to link to.
    const dirBlock = (local: string | undefined, empty: string) =>
      local ? block(mdLink(name, posix.relative(dir, local) + "/"), description) : block(name, empty, description);
    const notDownloaded = (why: string) => {
      this.skipped.set(why, (this.skipped.get(why) ?? 0) + 1);
      return block(name, `*${why}, not downloaded:* <${cm.url ?? ""}>`, description);
    };

    if (!cm.uservisible) return notDownloaded("Restricted");
    try {
      switch (cm.module) {
        case "label":
          return description;
        case "resource":
          return block(mdLink(name, posix.relative(dir, await this.resource(cm, dir))), description);
        case "folder":
          return dirBlock(await this.folder(cm, dir, name), "*Empty folder on Moodle.*");
        case "page":
          return block(mdLink(name, posix.relative(dir, await this.page(cm, dir, name))), description);
        case "url":
          if (!this.extras.has("links")) return notDownloaded("Link");
          return block(mdLink(name, await this.url(cm)), description);
        case "assign":
          if (!this.extras.has("assignments")) return notDownloaded("Assignment");
          return block(mdLink(name, posix.relative(dir, await this.assignment(cm, dir, name)) + "/"), description);
        case "forum": {
          // The announcements forum is always included; other forums only with the "forums" extra.
          const firstPage = await moodlePage(`/mod/forum/view.php?id=${cm.id}&p=0`);
          const announcements = /<body[^>]*class="[^"]*\bforumtype-news\b/.test(firstPage);
          if (!announcements && !this.extras.has("forums")) return notDownloaded("Forum");
          return dirBlock(await this.forum(cm, dir, name, firstPage), "*No discussions on Moodle yet.*");
        }
        default:
          return notDownloaded(`Unsupported activity type "${cm.module}"`);
      }
    } catch (e) {
      if (e instanceof NotAuthenticatedError) throw e;
      const message = e instanceof Error ? e.message : String(e);
      this.errors.push(`${name} (${cm.module}): ${message}`);
      return block(name, `*Download failed: ${message}* <${cm.url ?? ""}>`, description);
    }
  }

  /** Downloads a pluginfile.php file (or a URL redirecting to one) with a conditional request. */
  private async file(key: string, dir: string, url: string): Promise<string> {
    const known = await this.store.knownSha1(key);
    const res = await moodleFetch(url, { headers: known ? { "If-None-Match": `"${known}"` } : {} });
    if (res.status === 304) return this.store.unchanged(key);
    const landed = new URL(res.url);
    if (!landed.pathname.includes("/pluginfile.php/")) {
      await res.body?.cancel();
      throw new Error("did not resolve to a file");
    }
    return this.store.put(key, dir, fileNameOf(landed), res);
  }

  private resource(cm: Cm, dir: string) {
    return this.file(`resource:${cm.id}`, dir, `/mod/resource/view.php?id=${cm.id}&redirect=1`);
  }

  private async folder(cm: Cm, dir: string, name: string): Promise<string | undefined> {
    const folderDir = this.store.dir(`folder:${cm.id}`, dir, name);
    const root = parse(await moodlePage(`/mod/folder/view.php?id=${cm.id}`));
    const urls = uniqueLinks(root.querySelectorAll("#region-main a[href*='/mod_folder/content/']"));
    await runPool(urls, FILE_CONCURRENCY, async (url) => {
      const segments = url.pathname.split("/mod_folder/content/")[1].split("/").slice(1).map(decodeURIComponent);
      const subdir = posix.join(folderDir, ...segments.slice(0, -1).map((s) => sanitize(s)));
      await this.file(`folder:${cm.id}/${segments.join("/")}`, subdir, url.href);
    });
    return urls.length ? folderDir : undefined;
  }

  private async page(cm: Cm, dir: string, name: string): Promise<string> {
    const root = parse(await moodlePage(`/mod/page/view.php?id=${cm.id}`));
    const content = toMarkdown(root.querySelector("#region-main .generalbox")?.innerHTML);
    const md = `# ${name}\n\n${content}\n\nSource: <${cm.url}>\n`;
    return this.store.put(`page:${cm.id}`, dir, `${name}.md`, Buffer.from(md));
  }

  private async url(cm: Cm): Promise<string> {
    const res = await moodleFetch(`/mod/url/view.php?id=${cm.id}&redirect=1`, { redirect: "manual" });
    const location = res.headers.get("location");
    if (location) {
      await res.body?.cancel();
      return location;
    }
    const link = parse(await res.text()).querySelector(".urlworkaround a")?.getAttribute("href");
    if (!link) throw new Error("could not resolve the link target");
    return link;
  }

  private async assignment(cm: Cm, dir: string, name: string): Promise<string> {
    const assignDir = this.store.dir(`assign:${cm.id}`, dir, name);
    const root = parse(await moodlePage(`/mod/assign/view.php?id=${cm.id}`));
    const dates = root
      .querySelectorAll("[data-region='activity-dates'] > div")
      .map((d) => `- ${d.text.replace(/\s+/g, " ").trim()}`)
      .join("\n");
    const intro = toMarkdown(root.querySelector("#region-main .activity-description")?.innerHTML);
    const md = [`# ${name}`, dates, intro, `Source: <${cm.url}>`].filter(Boolean).join("\n\n") + "\n";
    await this.store.put(`assign:${cm.id}`, assignDir, "description.md", Buffer.from(md));

    const attachments = uniqueLinks(root.querySelectorAll("#region-main a[href*='/mod_assign/introattachment/']"));
    await runPool(attachments, FILE_CONCURRENCY, (url) => this.file(`assign:${cm.id}/${fileNameOf(url)}`, assignDir, url.href).then(() => {}));
    return assignDir;
  }

  private async forum(cm: Cm, dir: string, name: string, firstPage: string): Promise<string | undefined> {
    const forumDir = this.store.dir(`forum:${cm.id}`, dir, name);
    const discussions = new Set<string>();
    for (let page = 0; page < MAX_FORUM_PAGES; page++) {
      const root = parse(page === 0 ? firstPage : await moodlePage(`/mod/forum/view.php?id=${cm.id}&p=${page}`));
      const before = discussions.size;
      // Only the forum's own list: side blocks such as "Latest announcements" link to other forums' discussions.
      for (const a of root.querySelectorAll("#region-main a[href*='discuss.php?d=']")) {
        const url = new URL(a.getAttribute("href")!, cm.url ?? MOODLE_URL);
        if (!url.searchParams.has("parent")) discussions.add(url.searchParams.get("d")!);
      }
      if (discussions.size === before) break;
    }
    await runPool([...discussions], FORUM_CONCURRENCY, (id) => this.discussion(id, forumDir));
    return discussions.size ? forumDir : undefined;
  }

  private async discussion(id: string, forumDir: string) {
    const root = parse(await moodlePage(`/mod/forum/discuss.php?d=${id}`));
    const posts = root.querySelectorAll("[data-region='post']");
    if (!posts.length) return;

    const subjectOf = (p: HTMLElement) => decode(p.querySelector("[data-region-content='forum-post-core-subject']")?.innerHTML ?? "");
    const timeOf = (p: HTMLElement) => p.querySelector("header time")?.getAttribute("datetime") ?? "";
    const subject = subjectOf(posts[0]) || `Discussion ${id}`;
    const date = timeOf(posts[0]).slice(0, 10);

    const sections: string[] = [`# ${subject}`];
    for (const post of posts) {
      const author = post.querySelector("header .mb-3 a")?.text.trim() ?? "";
      const attachments: string[] = [];
      for (const a of post.querySelectorAll("a[href*='/mod_forum/attachment/']")) {
        if (a.closest("[data-region='post']") !== post) continue;
        const url = new URL(a.getAttribute("href")!, MOODLE_URL);
        const path = await this.file(`forumpost:${post.getAttribute("data-post-id")}/${fileNameOf(url)}`, posix.join(forumDir, "attachments"), url.href);
        attachments.push(`- ${mdLink(fileNameOf(url), posix.relative(forumDir, path))}`);
      }
      sections.push(
        [`## ${subjectOf(post)}`, `*${[author, timeOf(post)].filter(Boolean).join(", ")}*`, toMarkdown(post.querySelector(".post-content-container")?.innerHTML), attachments.join("\n")]
          .filter(Boolean)
          .join("\n\n"),
      );
    }
    sections.push(`Source: <https://www.moodle.tum.de/mod/forum/discuss.php?d=${id}>`);
    await this.store.put(`forum:d${id}`, forumDir, `${date} ${subject}.md`.trim(), Buffer.from(sections.join("\n\n") + "\n"));
  }
}

function uniqueLinks(anchors: HTMLElement[]): URL[] {
  const seen = new Map<string, URL>();
  for (const a of anchors) {
    const url = new URL(a.getAttribute("href")!, MOODLE_URL);
    url.search = "";
    seen.set(url.href, url);
  }
  return [...seen.values()];
}

/**
 * Runs `fn` on all items, at most `limit` at a time. After a failure no new items start, but it waits for the
 * running ones to finish before rethrowing, so nothing is still writing files when the manifest is saved.
 */
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  let failure: { error: unknown } | undefined;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (!failure && next < items.length) {
        try {
          await fn(items[next++]);
        } catch (error) {
          failure ??= { error };
        }
      }
    }),
  );
  if (failure) throw failure.error;
}

/**
 * Sections in display order. Subsections (Moodle 4.5+) may be missing from `sectionlist`; each one is placed
 * right after its parent (and that parent's other subsections), so its content is downloaded into the parent's folder.
 */
export function orderSections(state: CourseState): Section[] {
  const byId = new Map(state.section.map((s) => [s.id, s]));
  const listed = new Set(state.course.sectionlist);
  const children = new Map<string, Section[]>();
  for (const s of state.section) {
    if (listed.has(s.id) || !s.parentsectionid) continue;
    children.set(s.parentsectionid, [...(children.get(s.parentsectionid) ?? []), s]);
  }
  const ordered: Section[] = [];
  const visit = (s: Section | undefined) => {
    if (!s || ordered.includes(s)) return;
    ordered.push(s);
    for (const child of children.get(s.id) ?? []) visit(child);
  };
  for (const id of state.course.sectionlist) visit(byId.get(id));
  return ordered;
}

export interface IndexInput {
  /** Sections in display order (see orderSections). */
  ordered: Section[];
  cms: Map<string, Cm>;
  /** Each activity's markdown block, by cm id. */
  blocks: Map<string, string>;
  summary: (sectionId: string) => string;
  dirOf: (s: Section) => string;
  titleOf: (s: Section) => string;
}

/**
 * The text of each section's _section.md (by path) and the README's list of sections. A subsection is linked from
 * its parent's _section.md where its activity is on Moodle, and listed indented under its parent in the README.
 */
export function sectionIndexes(o: IndexInput): { files: Map<string, string>; links: string[] } {
  const byId = new Map(o.ordered.map((s) => [s.id, s]));
  const children = new Map<string, Section[]>();
  for (const s of o.ordered) {
    if (s.parentsectionid && byId.has(s.parentsectionid)) children.set(s.parentsectionid, [...(children.get(s.parentsectionid) ?? []), s]);
  }

  // Which child section each "subsection" activity stands for: the one with the same name, else the next one left.
  const subsectionOf = new Map<string, Section>();
  for (const [parentId, kids] of children) {
    const subCms = byId.get(parentId)!.cmlist.map((id) => o.cms.get(id)).filter((c): c is Cm => c?.module === "subsection");
    const free = [...kids];
    for (const cm of subCms) {
      const i = free.findIndex((k) => o.titleOf(k) === decode(cm.name));
      if (i >= 0) subsectionOf.set(cm.id, free.splice(i, 1)[0]);
    }
    for (const cm of subCms) if (!subsectionOf.has(cm.id) && free.length) subsectionOf.set(cm.id, free.shift()!);
  }
  const placed = new Set(subsectionOf.values());

  const pathOf = (s: Section) => posix.join(o.dirOf(s), "_section.md");
  const files = new Map<string, string>();
  // Children come after their parent, so going backwards each child is done before its parent links to it.
  for (const s of [...o.ordered].reverse()) {
    const link = (k: Section) => (files.has(pathOf(k)) ? `### ${mdLink(o.titleOf(k), posix.relative(o.dirOf(s), pathOf(k)))}` : undefined);
    const body = s.cmlist.map((id) => {
      const k = subsectionOf.get(id);
      return k ? link(k) : o.blocks.get(id);
    });
    for (const k of children.get(s.id) ?? []) if (!placed.has(k)) body.push(link(k));
    const summary = o.summary(s.id);
    if (!summary && !body.some(Boolean)) continue;
    files.set(pathOf(s), [`# ${o.titleOf(s)}`, summary, ...body, `Source: <${s.sectionurl}>`].filter(Boolean).join("\n\n") + "\n");
  }

  const depth = (s: Section): number => {
    const parent = s.parentsectionid ? byId.get(s.parentsectionid) : undefined;
    return parent ? depth(parent) + 1 : 0;
  };
  const shown = o.ordered.filter((s) => files.has(pathOf(s)));
  return {
    files: new Map(shown.map((s) => [pathOf(s), files.get(pathOf(s))!])), // in display order
    links: shown.map((s) => `${"  ".repeat(depth(s))}- ${mdLink(o.titleOf(s), pathOf(s))}`),
  };
}

export interface DownloadResult {
  courseId: number;
  name: string;
  folder: string;
  store: CourseStore;
  /** Whether the sync made a commit in the course's history (false when nothing changed). */
  committed: boolean;
  skipped: Map<string, number>;
  errors: string[];
}

export async function downloadCourse(o: DownloadOptions): Promise<DownloadResult> {
  // All three load in parallel, but the course lookup's error ("not among your enrolled courses") is the clearest, so it's awaited first.
  const lookup = o.lookup ?? new CourseLookup();
  const others = Promise.all([getCourseState(o.courseId), lookup.semesters()]);
  others.catch(() => {});
  const course = await lookup.course(o.courseId);
  const [state, semesters] = await others;
  const semester = semesterOf(course, semesters);
  const courseName = decode(course.fullname);

  // <destination>/<semester>/<course>/; a download made before semester folders existed is still found and kept.
  const parent = join(o.destination, semester ? semesterFolder(semester) : "Other semesters");
  const store = await CourseStore.open(parent, o.courseId, courseName, [o.destination, ...(o.knownFolder ? [dirname(o.knownFolder)] : [])]);
  const downloader = new Downloader(store, new Set(o.extras));

  let completed = false;
  let committed = false;
  try {
    downloader.indexCoursePage(await moodlePage(`/course/view.php?id=${o.courseId}`));
    // Courses that show one section per page only render the current one on the main page.
    const missing = state.section.filter((s) => !downloader.hasSection(s.id));
    const pages = new Map<string, string>();
    await runPool(missing, CONCURRENCY, async (s) => void pages.set(s.id, await moodlePage(s.sectionurl)));
    for (const s of missing) downloader.indexCoursePage(pages.get(s.id)!);

    const byId = new Map(state.section.map((s) => [s.id, s]));
    const cms = new Map(state.cm.map((c) => [c.id, c]));
    const ordered = orderSections(state);
    const titleOf = (s: Section) => decode(s.rawtitle ?? s.title) || `Section ${s.number}`;
    const dirs = new Map<string, string>();
    const dirOf = (s: Section): string => {
      let dir = dirs.get(s.id);
      if (dir) return dir;
      const parent = s.parentsectionid ? byId.get(s.parentsectionid) : undefined;
      dir = parent
        ? store.dir(`section:${s.id}`, dirOf(parent), titleOf(s))
        : store.dir(`section:${s.id}`, "", `${String(s.number).padStart(2, "0")} - ${titleOf(s)}`);
      dirs.set(s.id, dir);
      return dir;
    };

    store.reserveIndex("README.md");
    for (const s of ordered) store.reserveIndex(posix.join(dirOf(s), "_section.md"));

    const jobs = ordered.flatMap((s) =>
      s.cmlist.map((id) => cms.get(id)).filter((c): c is Cm => !!c && c.module !== "subsection").map((cm) => ({ s, cm })),
    );
    const blocks = new Map<string, string>();
    let done = 0;
    await runPool(jobs, CONCURRENCY, async ({ s, cm }) => {
      blocks.set(cm.id, await downloader.activity(cm, dirOf(s)));
      o.onProgress?.(++done, jobs.length, decode(cm.name));
    });

    // Regenerated every sync: they also reflect the chosen extras, so a diff isn't necessarily a Moodle change.
    const indexes = sectionIndexes({ ordered, cms, blocks, summary: (id) => downloader.summary(id), dirOf, titleOf });
    for (const [path, md] of indexes.files) await store.writeIndex(path, md);

    const skipped = [...downloader.skipped].map(([what, n]) => `- ${what}: ${n}`);
    const readme = [
      `# ${courseName}`,
      // No sync date here: README would change on every sync, and the git log has the dates.
      `Moodle: <${course.viewurl}>${semester ? `  \nSemester: ${semester}` : ""}`,
      toMarkdown(course.summary),
      `## Sections\n\n${indexes.links.join("\n")}`,
      skipped.length ? `## Not downloaded\n\n${skipped.join("\n")}` : "",
    ];
    await store.writeIndex("README.md", readme.filter(Boolean).join("\n\n") + "\n");
    completed = true;
  } finally {
    await store.save();
    // Also after a failed download, so the files it did write are in the history.
    try {
      committed = await commitSync(store.root, {
        tracked: store.trackedPaths(),
        written: store.writtenPaths(),
        message: (first) => commitMessage(store, first, completed),
      });
    } catch (e) {
      if (completed) throw new Error(`The course was downloaded, but saving its history failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return { courseId: o.courseId, name: courseName, folder: store.root, store, committed, skipped: downloader.skipped, errors: downloader.errors };
}

function commitMessage(store: CourseStore, first: boolean, completed: boolean): string {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const { added, updated } = store.results;
  const incomplete = completed ? "" : " (incomplete, the download stopped early)";
  if (first) return `${store.existedBefore ? "Start history" : "First download"} ${date}${incomplete}`;
  const counts = [added.length && `${added.length} added`, updated.length && `${updated.length} updated`].filter(Boolean).join(", ");
  const list = (title: string, items: string[]) => (items.length ? `${title}:\n${items.map((i) => `- ${i}`).join("\n")}` : "");
  return [`Sync ${date}: ${counts || "section notes changed"}${incomplete}`, list("Added", added), list("Updated", updated)]
    .filter(Boolean)
    .join("\n\n");
}

export function formatReport(r: DownloadResult): string {
  const { results } = r.store;
  const list = (items: string[], max = 30) =>
    items.slice(0, max).map((i) => `  - ${i}`).join("\n") + (items.length > max ? `\n  - … and ${items.length - max} more` : "");
  const lines = [`## ${r.name} (${r.courseId})`, `Course folder: ${r.folder}`];
  if (results.added.length) lines.push(`Added (${results.added.length}):`, list(results.added));
  if (results.updated.length) {
    lines.push(`Updated to the newer Moodle version, earlier version in the git history (${results.updated.length}):`, list(results.updated));
  }
  lines.push(`Unchanged: ${results.unchanged.length}`);
  if (results.duplicate.length) lines.push(`Not stored again, identical content already downloaded (${results.duplicate.length}):`, list(results.duplicate));
  if (r.skipped.size) lines.push("Not downloaded:", list([...r.skipped].map(([what, n]) => `${what}: ${n}`)));
  if (results.keptLocalEdits.length)
    lines.push(`Not regenerated because they were edited locally (${results.keptLocalEdits.length}):`, list(results.keptLocalEdits));
  if (r.errors.length) lines.push(`Errors (${r.errors.length}):`, list(r.errors, 100));
  lines.push(r.committed ? "History: this sync is saved as a new git commit." : "History: nothing changed, no new git commit.");
  return lines.join("\n");
}

export interface DownloadManyOptions {
  courseIds: number[];
  /** Folder for courses not downloaded before. Courses downloaded before go back to their own folder. */
  destination?: string;
  /** Extras for every course; when left out, each course keeps the extras chosen last time (none for new courses). */
  extras?: Extra[];
  registry?: Registry;
  onProgress?: (done: number, total: number, message: string) => void;
}

const courseLocks = new Map<number, Promise<void>>();

/** Runs `fn` once no other download of the same course is running in this process. */
async function withCourseLock<T>(courseId: number, fn: () => Promise<T>): Promise<T> {
  const previous = courseLocks.get(courseId) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  courseLocks.set(courseId, mine);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (courseLocks.get(courseId) === mine) courseLocks.delete(courseId);
  }
}

const folderExists = (path: string) => access(join(path, ".tumcp-manifest.json")).then(() => true, () => false);

/**
 * Downloads or updates several courses one after another and returns one report. Each course is remembered in
 * the registry, so later updates need neither a destination nor the extras again. A failing course doesn't stop
 * the others, but an expired session does.
 */
export async function downloadCourses(o: DownloadManyOptions): Promise<string> {
  // Loaded first, so a damaged courses.json stops everything before any download.
  const loadRegistry = () => (o.registry ? Promise.resolve(o.registry) : Registry.load());
  await ensureGit();
  await loadRegistry();
  const lookup = new CourseLookup();
  const reports: string[] = [];
  const needDestination: number[] = [];
  for (const [i, courseId] of o.courseIds.entries()) {
    try {
      // Another call downloading the same course at the same time finishes first; its record is then read here.
      const report = await withCourseLock(courseId, async () => {
        const registry = await loadRegistry();
        const known = registry.get(courseId);
        const knownFolder = known && (await folderExists(known.folder)) ? known.folder : undefined;
        const destination = knownFolder ? known!.destination : o.destination;
        if (!destination) return undefined;
        const extras = o.extras ?? known?.extras ?? [];
        const result = await downloadCourse({
          courseId,
          destination,
          extras,
          knownFolder,
          lookup,
          onProgress: (done, total, message) => o.onProgress?.(i + done / total, o.courseIds.length, message),
        });
        await registry.update(courseId, { name: result.name, destination, folder: result.folder, extras, lastSynced: new Date().toISOString() });
        return formatReport(result);
      });
      if (report === undefined) needDestination.push(courseId);
      else reports.push(report);
    } catch (e) {
      if (e instanceof NotAuthenticatedError || e instanceof RegistryDamagedError) throw e;
      reports.push(`## Course ${courseId}\nFailed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (needDestination.length) {
    reports.push(
      `## Not downloaded yet: ${needDestination.join(", ")}\n` +
        "These courses were never downloaded (or their folder is gone), so a destination is needed. " +
        "Ask the user where to save them and call again with `destination`.",
    );
  }
  return reports.join("\n\n");
}
