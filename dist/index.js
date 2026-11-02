#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { isAbsolute } from "node:path";
import { login } from "./auth.js";
import { downloadCourses, EXTRAS } from "./download.js";
import { listCourses } from "./moodle.js";
const server = new McpServer({ name: "tumcp", version: "0.3.0" });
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
await server.connect(new StdioServerTransport());
console.error("tumcp MCP server running on stdio");
