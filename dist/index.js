#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { login } from "./auth.js";
import { addDays, berlinToday, campusLogin, getCalendar, isRealDate } from "./campus.js";
import { downloadCourses, EXTRAS } from "./download.js";
import { downloadLectures, liveLogin, listLectures, streamAllowed, VIEWS } from "./live.js";
import { listCourses } from "./moodle.js";
// The version lives only in package.json, which release-please bumps.
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const server = new McpServer({ name: "tumcp", version });
// Saving lectures whose lecturer turned downloads off is only offered when the user enabled it in the client config.
const allowStream = streamAllowed();
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], isError });
const errorText = (e) => text(e instanceof Error ? e.message : String(e), true);
server.registerTool("tumLogin", {
    description: "Log in to TUM Moodle via TUM Shibboleth. Opens a Chrome window where the user enters their TUM credentials; " +
        "the session is saved for later calls. Use when the user wants to authenticate or another tool reports the session expired.",
}, async () => {
    try {
        await login();
        return text("Logged in to TUM Moodle.");
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("listCourses", {
    description: "List the TUM Moodle courses the user is enrolled in, each with its semester as Moodle shows it (e.g. \"SoSe 2026\", \"WiSe 2025/2026\").",
    inputSchema: {
        classification: z
            .enum(["all", "inprogress", "past", "future"])
            .default("all")
            .describe("Which courses to return, based on course start/end dates"),
        semester: z
            .string()
            .optional()
            .describe("Only courses of this semester, e.g. \"SoSe 2026\" or \"WiSe 2025/2026\" (short forms like \"S26\", \"W25/26\" work too)"),
    },
}, async ({ classification, semester }) => {
    try {
        const { courses, notice } = await listCourses(classification, semester);
        return text((notice ? `Note: ${notice}\n\n` : "") + JSON.stringify(courses, null, 2));
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("downloadCourse", {
    description: "Download or update one or more TUM Moodle courses into local folders: files, folders, pages, section texts, labels and " +
        "announcements, plus optional extras. Each course goes to <destination>/<semester>/<course>/. " +
        "Re-running syncs additively: only new content is downloaded, nothing is stored twice, and local files are never deleted. " +
        "Each course folder is a git repo and every sync is a commit, so files that changed on Moodle are updated in place " +
        "and earlier versions are in the git history (use git to show what changed or an older version). Requires git. " +
        "Courses downloaded before (see `downloadedTo` in listCourses) go back to their folder with the extras chosen last time, " +
        "so no destination or extras are needed to update them. For a course not downloaded before, ask the user where to save it " +
        "(never guess a destination) and which extras they want.",
    inputSchema: {
        courseIds: z.array(z.number().int()).min(1).describe("Moodle course ids, from listCourses"),
        destination: z
            .string()
            .optional()
            .describe("Absolute path of the folder the user chose, needed only for courses not downloaded before. " +
            "Each course gets its own subfolder in a semester folder inside it"),
        extras: z
            .array(z.enum(EXTRAS))
            .optional()
            .describe("Optional content the user opted into: links (external URL activities, listed in the section notes), " +
            "assignments (descriptions and instructor attachments, not submissions), forums (all other forums as markdown; " +
            "announcements are always included). Leave out to keep each course's earlier choice"),
    },
}, async ({ courseIds, destination, extras }, extra) => {
    if (destination !== undefined && !isAbsolute(destination)) {
        return text("`destination` must be an absolute path. Ask the user where to save the course.", true);
    }
    const progressToken = extra._meta?.progressToken;
    try {
        const report = await downloadCourses({
            courseIds,
            destination,
            extras,
            onProgress: (progress, total, message) => {
                if (progressToken === undefined)
                    return;
                void extra
                    .sendNotification({ method: "notifications/progress", params: { progressToken, progress, total, message } })
                    .catch(() => { });
            },
        });
        return text(report);
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("campusLogin", {
    description: "Connect to TUMonline (campus.tum.de) with a personal TUMonline token, needed by getCalendar. Opens a Chrome window " +
        "where the user enters their TUM ID and then activates the token on campus.tum.de; the token is saved for later calls. " +
        "Takes no arguments: never ask the user for their TUM ID in the chat. Use when a TUMonline tool says it isn't connected.",
}, async () => {
    try {
        return text(await campusLogin());
    }
    catch (e) {
        return errorText(e);
    }
});
const DATE = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .refine(isRealDate, "Not a real date");
server.registerTool("getCalendar", {
    description: "Get the user's personal TUMonline calendar (lectures, exercises, exams and own appointments, as on " +
        "campus.tum.de's \"My calendar\") for a date range. Times are local time in Munich (Europe/Berlin). " +
        "`cancelled: true` means the event was cancelled; `lvNr` is the TUMonline course number. Requires campusLogin.",
    inputSchema: {
        from: DATE.optional().describe("First day, YYYY-MM-DD. Defaults to today"),
        to: DATE.optional().describe("Last day (inclusive), YYYY-MM-DD. Defaults to 7 days after `from`"),
    },
}, async ({ from, to }) => {
    const start = from ?? berlinToday();
    const end = to ?? addDays(start, 7);
    if (end < start)
        return text("`to` must not be before `from`.", true);
    try {
        const events = await getCalendar(start, end);
        return text(JSON.stringify({ from: start, to: end, timeZone: "Europe/Berlin", events }, null, 2));
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("liveLogin", {
    description: "Log in to TUM-Live (live.rbg.tum.de, lecture recordings) via TUM Shibboleth. Opens a Chrome window where the user " +
        "enters their TUM credentials if needed; the session is saved for later calls. Use when a TUM-Live tool says it isn't logged in.",
}, async () => {
    try {
        await liveLogin();
        return text("Logged in to TUM-Live.");
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("listLectures", {
    description: "List the user's TUM-Live (live.rbg.tum.de) courses of a semester with their lecture recordings: `streamId`, title, " +
        "start (Munich local time), duration and the officially downloadable `views` (Combined, Camera, Presentation)" +
        (allowStream ? ", and the `streamViews` available with downloadLecture's `fromStream`" : "") +
        ". `downloadsEnabled: false` means the lecturer turned off downloads for that course. Requires liveLogin.",
    inputSchema: {
        semester: z
            .string()
            .optional()
            .describe("e.g. \"WiSe 2025/2026\" or \"SoSe 2026\" (short forms like \"W25/26\" work too). Defaults to the current semester"),
        course: z.string().optional().describe("Only this course, by its TUM-Live slug from an earlier listLectures call"),
    },
}, async ({ semester, course }) => {
    try {
        return text(JSON.stringify(await listLectures(semester, course), null, 2));
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("downloadLecture", {
    description: "Download lecture recordings of one TUM-Live course as MP4 files into <destination>/<semester>/<course>/. " +
        "Before calling, ask the user which lectures they want (`all`, or `streamIds` from listLectures), which view " +
        "(Combined, Camera or Presentation) and where to save them; never guess a destination. Each lecture takes a " +
        "minute or more. Files already there are skipped." +
        (allowStream
            ? " For courses with `downloadsEnabled: false`, lectures can only be saved from the stream with " +
                "`fromStream: true` (needs ffmpeg): pass it only after the user agreed, as the lecturer turned downloads off " +
                "and the copies are for the user's own viewing only."
            : " Courses with `downloadsEnabled: false` can't be downloaded."),
    inputSchema: {
        course: z.string().describe("TUM-Live course slug, from listLectures"),
        semester: z.string().optional().describe("The course's semester as listLectures showed it. Defaults to the current semester"),
        streamIds: z
            .array(z.number().int())
            .min(1)
            .optional()
            .describe("streamIds of the lectures to download, from listLectures. Leave out with `all`"),
        all: z.boolean().optional().describe("Download every recording of the course instead of `streamIds`"),
        view: z.enum(VIEWS).default("Combined").describe("Which version to download; falls back to Combined when missing"),
        destination: z.string().describe("Absolute path of the folder the user chose"),
        // Only offered when the user allowed it, so the agent can't ask for it otherwise.
        ...(allowStream && {
            fromStream: z
                .boolean()
                .default(false)
                .describe("Save lectures without an official download from the stream (needs ffmpeg). Only after the user agreed"),
        }),
    },
}, async ({ course, semester, streamIds, all, view, destination, fromStream }, extra) => {
    if (!all === !streamIds)
        return text("Pass either `streamIds` or `all: true`.", true);
    if (!isAbsolute(destination)) {
        return text("`destination` must be an absolute path. Ask the user where to save the lectures.", true);
    }
    const progressToken = extra._meta?.progressToken;
    try {
        const report = await downloadLectures({
            course,
            semester,
            streamIds,
            all,
            view,
            destination,
            fromStream,
            onProgress: (progress, total, message) => {
                if (progressToken === undefined)
                    return;
                void extra
                    .sendNotification({ method: "notifications/progress", params: { progressToken, progress, total, message } })
                    .catch(() => { });
            },
        });
        return text(report);
    }
    catch (e) {
        return errorText(e);
    }
});
await server.connect(new StdioServerTransport());
console.error("tumcp MCP server running on stdio");
