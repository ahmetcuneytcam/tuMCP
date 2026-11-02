import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, type HTMLElement } from "node-html-parser";
import type { Page } from "playwright-core";
import { DATA_DIR, openChrome } from "./auth.js";

const API_URL = "https://campus.tum.de/tumonline/";
const CAMPUS_URL = "https://campus.tum.de";
const TOKEN_FILE = join(DATA_DIR, "campus.json");
const TOKEN_NAME = "tuMCP";
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_MS = 3000;

/*
 * TUMonline's web services (the API the TUM Campus App uses) authenticate with a personal token. The TUM ID and the
 * token are only ever handled here and in the Chrome window: they are never tool arguments and never part of a tool's
 * result or error, so they don't reach the model.
 */

interface CampusToken {
  token: string;
  savedAt: string;
}

export class CampusNotAuthenticatedError extends Error {
  constructor() {
    super("Not connected to TUMonline, or the TUMonline token is no longer valid. Call the `campusLogin` tool.");
  }
}

export class CampusTokenNotConfirmedError extends Error {
  constructor() {
    super("The TUMonline token isn't activated yet. Call the `campusLogin` tool to finish activating it.");
  }
}

export class CampusNoPermissionError extends Error {
  constructor(readonly fn: string) {
    super(
      `The TUMonline token isn't allowed to use "${fn}". Call the \`campusLogin\` tool, ` +
        "which opens TUMonline so the user can allow it under Token management.",
    );
  }
}

/** Parses a TUMonline response, throwing the error it reports, if any. */
export function parseResponse(xml: string, fn: string): HTMLElement {
  const root = parse(xml);
  const error = root.querySelector("error");
  if (!error) return root;
  const message = (error.querySelector("message")?.text ?? error.text).trim();
  if (/Token ist ungültig/i.test(message)) throw new CampusNotAuthenticatedError();
  if (/Token ist nicht bestätigt/i.test(message)) throw new CampusTokenNotConfirmedError();
  if (/Keine Rechte für Funktion|Funktion nicht erlaubt/i.test(message)) throw new CampusNoPermissionError(fn);
  throw new Error(`TUMonline error (${fn}): ${message}`);
}

/** Calls the TUMonline web service `wbservicesbasic.<fn>`. Error messages never include the URL, as it holds the token. */
export async function campusRequest(
  fn: string,
  params: Record<string, string>,
  token?: string,
): Promise<HTMLElement> {
  const url = new URL(`wbservicesbasic.${fn}`, API_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (token !== undefined) url.searchParams.set("pToken", token);
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new Error(`Could not reach TUMonline (${fn}): ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`TUMonline request failed (${fn}): HTTP ${res.status}`);
  }
  return parseResponse(await res.text(), fn);
}

async function readToken(): Promise<CampusToken | null> {
  try {
    const saved = JSON.parse(await readFile(TOKEN_FILE, "utf8")) as CampusToken;
    return typeof saved.token === "string" && saved.token ? saved : null;
  } catch {
    return null;
  }
}

async function saveToken(token: string): Promise<void> {
  const saved: CampusToken = { token, savedAt: new Date().toISOString() };
  await writeFile(TOKEN_FILE, JSON.stringify(saved, null, 2), { mode: 0o600 });
}

async function getToken(): Promise<string> {
  const saved = await readToken();
  if (!saved) throw new CampusNotAuthenticatedError();
  return saved.token;
}

// ---------------------------------------------------------------------------------------------------------------
// Calendar

export interface CalendarEvent {
  title: string;
  /** Local time in Europe/Berlin, `YYYY-MM-DD HH:MM:SS`, as TUMonline sends it. */
  start: string;
  end: string;
  locations: string[];
  cancelled: boolean;
  description?: string;
  /** TUMonline course number (LV-Nr.), if the event belongs to a course. */
  lvNr?: string;
}

export function parseEvents(root: HTMLElement): CalendarEvent[] {
  const field = (e: HTMLElement, name: string) => e.querySelector(name)?.text.trim() || undefined;
  return root.querySelectorAll("event").map((e) => {
    const url = field(e, "url");
    const description = field(e, "description");
    return {
      title: field(e, "title") ?? "(untitled)",
      start: field(e, "dtstart") ?? "",
      end: field(e, "dtend") ?? field(e, "dtstart") ?? "",
      locations: e
        .querySelectorAll("location")
        .map((l) => l.text.trim())
        .filter(Boolean),
      cancelled: field(e, "status") === "CANCEL",
      ...(description && { description }),
      ...(lvNrOf(url) && { lvNr: lvNrOf(url) }),
    };
  });
}

function lvNrOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).searchParams.get("LvNr") || undefined;
  } catch {
    return undefined;
  }
}

/** Events that take place on any day from `from` to `to` (both `YYYY-MM-DD`, inclusive), sorted by start. */
export function eventsBetween(events: CalendarEvent[], from: string, to: string): CalendarEvent[] {
  return events
    .filter((e) => e.start.slice(0, 10) <= to && e.end.slice(0, 10) >= from)
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** The date (`YYYY-MM-DD`) in Munich at `now`, whatever the server's time zone is. */
export function berlinToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(now);
}

function ymd(date: string): [number, number, number] {
  const [y, m, d] = date.split("-").map(Number);
  return [y, m, d];
}

function formatUtc(t: Date): string {
  return t.toISOString().slice(0, 10);
}

/** `date` (`YYYY-MM-DD`) plus `days` calendar days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = ymd(date);
  return formatUtc(new Date(Date.UTC(y, m - 1, d + days)));
}

/** True if `date` is `YYYY-MM-DD` and names a day that exists (no 2026-02-30 or 2026-13-01). */
export function isRealDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = ymd(date);
  return formatUtc(new Date(Date.UTC(y, m - 1, d))) === date;
}

/** Whole months from `a` to `b` (both `YYYY-MM-DD`), counting a started month as a full one. */
function monthsBetween(a: string, b: string): number {
  const [ay, am, ad] = ymd(a);
  const [by, bm, bd] = ymd(b);
  return (by - ay) * 12 + (bm - am) + (bd > ad ? 1 : 0);
}

/**
 * The months before and after `today` that TUMonline's `kalender` must return to cover `from`..`to`, with one month
 * of margin. Without these, TUMonline only returns its default window and anything outside it is silently missing.
 */
export function kalenderParams(from: string, to: string, today: string): { pMonateVor: string; pMonateNach: string } {
  return {
    pMonateVor: String(Math.max(0, monthsBetween(from, today)) + 1),
    pMonateNach: String(Math.max(0, monthsBetween(today, to)) + 1),
  };
}

export async function getCalendar(from: string, to: string): Promise<CalendarEvent[]> {
  const root = await campusRequest("kalender", kalenderParams(from, to, berlinToday()), await getToken());
  return eventsBetween(parseEvents(root), from, to);
}

// ---------------------------------------------------------------------------------------------------------------
// Login

type TokenState =
  | { kind: "ready" | "invalid" | "notConfirmed" | "noPermission" }
  | { kind: "unreachable"; message: string };

/** Checks the token with the smallest calendar request. Network and server errors give `unreachable`, never throw. */
async function tokenState(token: string): Promise<TokenState> {
  try {
    await campusRequest("kalender", { pMonateVor: "1", pMonateNach: "1" }, token);
    return { kind: "ready" };
  } catch (e) {
    if (e instanceof CampusNotAuthenticatedError) return { kind: "invalid" };
    if (e instanceof CampusTokenNotConfirmedError) return { kind: "notConfirmed" };
    if (e instanceof CampusNoPermissionError) return { kind: "noPermission" };
    return { kind: "unreachable", message: e instanceof Error ? e.message : String(e) };
  }
}

const TUM_ID = /^[a-z]{2}[0-9]{2}[a-z]{3}$/;

const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>tuMCP – TUMonline</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.4rem; } input { font: inherit; padding: .4rem .6rem; width: 12rem; }
  button { font: inherit; padding: .4rem 1rem; } .error { color: #b00020; } .muted { color: #666; font-size: .9rem; }
  li { margin: .3rem 0; } #status { font-weight: 600; }
</style></head><body>${body}</body></html>`;

const FORM = page(`
<h1>Connect tuMCP to TUMonline</h1>
<p>Enter your TUM ID. tuMCP uses it once to request a TUMonline token named “${TOKEN_NAME}”.
It isn't stored and isn't sent to the AI model.</p>
<form id="f"><input id="id" placeholder="ab12cde" autocomplete="username" autofocus required>
<button>Request token</button></form>
<p id="err" class="error"></p>
<script>
  document.getElementById("f").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const button = ev.target.querySelector("button");
    button.disabled = true;
    document.getElementById("err").textContent = "";
    const error = await window.tumcpSubmit(document.getElementById("id").value);
    if (error) { document.getElementById("err").textContent = error; button.disabled = false; }
  });
</script>`);

const INSTRUCTIONS = page(`
<h1>Activate the token</h1>
<p>TUMonline has created a token named “${TOKEN_NAME}” and sent you an email. In the other tab (campus.tum.de):</p>
<ol>
  <li>Log in, if you aren't already.</li>
  <li>Open the <b>Token-Management</b> application.</li>
  <li>Activate the token “${TOKEN_NAME}” and allow at least <b>Kalender</b> (calendar).</li>
</ol>
<p id="status">Waiting for activation…</p>
<p class="muted">This window closes by itself when the token works. You can also close it to stop.</p>`);

/**
 * Connects tuMCP to TUMonline: asks for the TUM ID in Chrome, requests a token, and waits until the user has
 * activated it (with calendar permission) on campus.tum.de. Reuses a saved token that is still valid.
 * Returns a message for the model, which never includes the TUM ID or the token.
 */
export async function campusLogin(): Promise<string> {
  const saved = await readToken();
  let state: TokenState = saved ? await tokenState(saved.token) : { kind: "invalid" };
  if (state.kind === "ready") return "Already connected to TUMonline; the saved token works.";
  if (state.kind === "unreachable") {
    throw new Error(`TUMonline can't be reached right now (${state.message}). Try \`campusLogin\` again later.`);
  }

  const context = await openChrome();
  // One deadline for the whole login (TUM ID form and activation), so the tool call doesn't block for too long.
  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  const timer = loginTimeout(LOGIN_TIMEOUT_MS);
  try {
    const tab = context.pages()[0] ?? (await context.newPage());
    const closed = new Promise<never>((_, reject) =>
      context.on("close", () => reject(new Error("The Chrome window was closed before TUMonline was connected."))),
    );
    closed.catch(() => {});
    const interrupted = Promise.race([closed, timer.promise]);

    let token = saved?.token;
    if (!token || state.kind === "invalid") {
      token = await Promise.race([askForToken(tab), interrupted]);
      await saveToken(token);
      state = { kind: "notConfirmed" };
    }

    await tab.setContent(INSTRUCTIONS);
    const campus = await context.newPage();
    await campus.goto(CAMPUS_URL).catch(() => {});

    for (;;) {
      state = await Promise.race([tokenState(token), closed]);
      if (state.kind === "ready") return "Connected to TUMonline. The token is saved for later calls.";
      if (state.kind === "invalid") {
        throw new Error("TUMonline no longer accepts the new token (it may have been deleted). Call `campusLogin` again.");
      }
      const status =
        state.kind === "notConfirmed"
          ? "Waiting for activation…"
          : state.kind === "unreachable"
            ? "Can't reach TUMonline right now, retrying…"
            : "The token is active, but it isn't allowed to read the calendar yet. Allow “Kalender” for it.";
      await tab.evaluate((s) => (document.getElementById("status")!.textContent = s), status).catch(() => {});
      if (Date.now() > deadline) {
        throw new Error(
          state.kind === "noPermission"
            ? "The TUMonline token is active but may not read the calendar. Allow “Kalender” for it under " +
                "Token-Management on campus.tum.de, then call `campusLogin` again."
            : "Timed out waiting for the TUMonline token to be activated. Call `campusLogin` again to continue.",
        );
      }
      await Promise.race([new Promise((r) => setTimeout(r, POLL_MS)), closed]);
    }
  } finally {
    timer.clear();
    await context.close().catch(() => {});
  }
}

/** A promise that rejects after `ms`, with `clear()` to cancel it once the login is over. */
function loginTimeout(ms: number): { promise: Promise<never>; clear: () => void } {
  let t: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error("Timed out waiting for the TUM ID in the Chrome window.")), ms);
  });
  promise.catch(() => {});
  return { promise, clear: () => clearTimeout(t) };
}

/** Shows the TUM ID form and requests a token for the ID the user enters. TUMonline's errors are shown in the form. */
async function askForToken(tab: Page): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    tab
      .exposeFunction("tumcpSubmit", async (input: unknown): Promise<string> => {
        const tumId = String(input).trim().toLowerCase();
        if (!TUM_ID.test(tumId)) return "That doesn't look like a TUM ID (e.g. ab12cde).";
        try {
          const root = await campusRequest("requestToken", { pUsername: tumId, pTokenName: TOKEN_NAME });
          const token = root.querySelector("token")?.text.trim();
          if (!token) return "TUMonline didn't return a token. Please try again.";
          resolve(token);
          return "";
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      })
      .then(() => tab.setContent(FORM))
      .catch(reject);
  });
}
