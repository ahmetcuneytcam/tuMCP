#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { isAbsolute } from "node:path";
import { login } from "./auth.js";
import { downloadCourse, EXTRAS, formatReport } from "./download.js";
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
    description: "List the TUM Moodle courses the user is enrolled in.",
    inputSchema: {
        classification: z
            .enum(["all", "inprogress", "past", "future"])
            .default("all")
            .describe("Which courses to return, based on course start/end dates"),
    },
}, async ({ classification }) => {
    try {
        return text(JSON.stringify(await listCourses(classification), null, 2));
    }
    catch (e) {
        return errorText(e);
    }
});
server.registerTool("downloadCourse", {
    description: "Download a TUM Moodle course into a local folder: files, folders, pages, section texts and labels, plus optional extras. " +
        "Re-running syncs additively: only new content is downloaded, nothing is stored twice, and local files are never deleted. " +
        "Before calling, ask the user where to save it (never guess a destination) and which extras they want. " +
        "Files that changed on Moodle are not overwritten on the first call; the result lists them so you can confirm with the user.",
    inputSchema: {
        courseId: z.number().int().describe("Moodle course id, from listCourses"),
        destination: z
            .string()
            .describe("Absolute path of the folder the user chose. The course gets its own subfolder in it"),
        extras: z
            .array(z.enum(EXTRAS))
            .default([])
            .describe("Optional content the user opted into: links (external URL activities, listed in the section notes), " +
            "assignments (descriptions and instructor attachments, not submissions), forums (all discussions as markdown)"),
        overwriteAll: z
            .boolean()
            .default(false)
            .describe("Overwrite all local files that changed on Moodle. Only after the user was told and didn't object"),
        overwritePaths: z
            .array(z.string())
            .default([])
            .describe("Overwrite only these changed files (paths as reported by a previous call)"),
    },
}, async ({ courseId, destination, extras, overwriteAll, overwritePaths }, extra) => {
    if (!isAbsolute(destination))
        return text("`destination` must be an absolute path. Ask the user where to save the course.", true);
    const progressToken = extra._meta?.progressToken;
    try {
        const result = await downloadCourse({
            courseId,
            destination,
            extras,
            overwriteAll,
            overwritePaths,
            onProgress: (progress, total, message) => {
                if (progressToken === undefined)
                    return;
                void extra
                    .sendNotification({ method: "notifications/progress", params: { progressToken, progress, total, message } })
                    .catch(() => { });
            },
        });
        return text(formatReport(result));
    }
    catch (e) {
        return errorText(e);
    }
});
await server.connect(new StdioServerTransport());
console.error("tumcp MCP server running on stdio");
