#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { login } from "./auth.js";
import { listCourses } from "./moodle.js";

const server = new McpServer({ name: "tumcp", version: "0.1.0" });

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });
const errorText = (e: unknown) => text(e instanceof Error ? e.message : String(e), true);

server.registerTool(
  "tumLogin",
  {
    description:
      "Log in to TUM Moodle via TUM Shibboleth. Opens a Chrome window where the user enters their TUM credentials; " +
      "the session is saved for later calls. Use when the user wants to authenticate or another tool reports the session expired.",
  },
  async () => {
    try {
      await login();
      return text("Logged in to TUM Moodle.");
    } catch (e) {
      return errorText(e);
    }
  },
);

server.registerTool(
  "listCourses",
  {
    description: "List the TUM Moodle courses the user is enrolled in.",
    inputSchema: {
      classification: z
        .enum(["all", "inprogress", "past", "future"])
        .default("all")
        .describe("Which courses to return, based on course start/end dates"),
    },
  },
  async ({ classification }) => {
    try {
      return text(JSON.stringify(await listCourses(classification), null, 2));
    } catch (e) {
      return errorText(e);
    }
  },
);

await server.connect(new StdioServerTransport());
console.error("tumcp MCP server running on stdio");
