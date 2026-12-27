import { chromium, type BrowserContext } from "playwright-core";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const MOODLE_URL = "https://www.moodle.tum.de";
export const MOODLE_HOST = new URL(MOODLE_URL).host;
const LOGIN_URL =
  `${MOODLE_URL}/Shibboleth.sso/Login` +
  `?providerId=${encodeURIComponent("https://tumidp.lrz.de/idp/shibboleth")}` +
  `&target=${encodeURIComponent(`${MOODLE_URL}/auth/shibboleth/index.php`)}`;

export const DATA_DIR = join(homedir(), ".tumcp");
const SESSION_FILE = join(DATA_DIR, "session.json");
const PROFILE_DIR = join(DATA_DIR, "chrome-profile");
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

export interface Session {
  cookie: string;
  sesskey: string;
  savedAt: string;
}

export class NotAuthenticatedError extends Error {
  constructor(message = "Not logged in to TUM Moodle or the session expired. Call the `tumLogin` tool.") {
    super(message);
  }
}

/** True for https URLs on Moodle itself, the only ones that may receive the session cookie. */
export function isMoodleUrl(url: URL): boolean {
  return url.origin === MOODLE_URL;
}

/** True once the browser has landed on a logged-in Moodle page. */
export function isLoggedInUrl(url: URL): boolean {
  return (
    url.host === MOODLE_HOST &&
    !url.pathname.startsWith("/auth/") &&
    !url.pathname.startsWith("/login/") &&
    !url.pathname.startsWith("/Shibboleth.sso")
  );
}

/** Opens the user's Chrome with tumcp's own profile, so TUM IdP (Shibboleth) logins are shared between tools. */
export async function openChrome(): Promise<BrowserContext> {
  // Chrome locks its profile directory, so only one login window can be open at a time.
  if (chromeOpen) {
    throw new Error("A tuMCP Chrome window is already open for another login. Finish or close it, then try again.");
  }
  chromeOpen = true;
  try {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const context = await chromium.launchPersistentContext(PROFILE_DIR, { channel: "chrome", headless: false });
    context.on("close", () => (chromeOpen = false));
    return context;
  } catch (e) {
    chromeOpen = false;
    throw e;
  }
}

let chromeOpen = false;

/** Opens Chrome for the TUM Shibboleth login and stores the resulting Moodle session. */
export async function login(): Promise<void> {
  const context = await openChrome();
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(LOGIN_URL);
    await page.waitForURL(isLoggedInUrl, { timeout: LOGIN_TIMEOUT_MS });
    const sesskey = await page.waitForFunction(
      () => (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M?.cfg?.sesskey,
      undefined,
      { timeout: 30_000 },
    );
    const cookies = await context.cookies(MOODLE_URL);
    const cookie = cookies.find((c) => c.name === "MoodleSession")?.value;
    if (!cookie) throw new Error("Login finished but no MoodleSession cookie was found.");

    const session: Session = {
      cookie,
      sesskey: String(await sesskey.jsonValue()),
      savedAt: new Date().toISOString(),
    };
    await writeFile(SESSION_FILE, JSON.stringify(session, null, 2), { mode: 0o600 });
  } finally {
    await context.close();
  }
}

export async function getSession(): Promise<Session> {
  try {
    return JSON.parse(await readFile(SESSION_FILE, "utf8")) as Session;
  } catch {
    throw new NotAuthenticatedError();
  }
}
