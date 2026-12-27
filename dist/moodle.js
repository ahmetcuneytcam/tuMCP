import { getSession, isLoggedInUrl, isMoodleUrl, MOODLE_HOST, MOODLE_URL, NotAuthenticatedError } from "./auth.js";
import { Registry, RegistryDamagedError } from "./registry.js";
import { parseSemesters, semesterFromShortname, semesterKey } from "./semester.js";
const SESSION_ERRORS = new Set(["servicerequireslogin", "invalidsesskey", "requireloginerror"]);
/** Calls a Moodle external function through the web UI's AJAX endpoint. */
async function call(methodname, args) {
    const { cookie, sesskey } = await getSession();
    const url = `${MOODLE_URL}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${methodname}`;
    const res = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json", Cookie: `MoodleSession=${cookie}` },
        body: JSON.stringify([{ index: 0, methodname, args }]),
    });
    if (res.status >= 300 && res.status < 400)
        throw new NotAuthenticatedError();
    if (!res.ok)
        throw new Error(`Moodle request failed: HTTP ${res.status}`);
    const body = (await res.json());
    const result = Array.isArray(body) ? body[0] : body;
    if (result.error) {
        if (SESSION_ERRORS.has(result.exception?.errorcode ?? ""))
            throw new NotAuthenticatedError();
        throw new Error(`Moodle error: ${result.exception?.message ?? JSON.stringify(result)}`);
    }
    return result.data;
}
const MAX_REDIRECTS = 10;
/**
 * Fetches a Moodle page or file with the session cookie, following redirects within Moodle only.
 * Refuses any other site: links in course content are written by users and must not receive the cookie.
 * With `redirect: "manual"` the first redirect is returned as is (e.g. to read a link's target).
 * Throws NotAuthenticatedError when Moodle bounces the request to a login page.
 */
export async function moodleFetch(pathOrUrl, opts = {}) {
    const { cookie } = await getSession();
    let url = new URL(pathOrUrl, MOODLE_URL);
    if (!isMoodleUrl(url))
        throw new Error(`Refused to send the Moodle session outside Moodle: ${url.href}`);
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
        const res = await fetch(url, {
            redirect: "manual",
            headers: { ...opts.headers, Cookie: `MoodleSession=${cookie}` },
        });
        const location = res.headers.get("location");
        if (res.status < 300 || res.status >= 400 || res.status === 304 || !location) {
            if (res.status >= 400) {
                await res.body?.cancel();
                throw new Error(`Moodle request failed: HTTP ${res.status} for ${url.href}`);
            }
            return res;
        }
        await res.body?.cancel();
        const next = new URL(location, url);
        const toLogin = next.host === MOODLE_HOST && !isLoggedInUrl(next);
        if (opts.redirect === "manual") {
            // A link activity may itself point at a Moodle login page, so only blame the session if it really expired.
            if (toLogin)
                await (await moodleFetch("/my/")).body?.cancel();
            return new Response(null, { status: res.status, headers: res.headers });
        }
        if (toLogin)
            throw new NotAuthenticatedError();
        if (!isMoodleUrl(next))
            throw new Error(`${url.href} redirected outside Moodle to ${next.href}`);
        url = next;
    }
    throw new Error(`Too many redirects for ${pathOrUrl}`);
}
export async function moodlePage(pathOrUrl) {
    return (await moodleFetch(pathOrUrl)).text();
}
/** Course structure (sections and activities in display order), as used by the course page itself. */
export async function getCourseState(courseId) {
    return JSON.parse(await call("core_courseformat_get_state", { courseid: courseId }));
}
const toIso = (unix) => (unix ? new Date(unix * 1000).toISOString() : null);
async function enrolledCourses(classification) {
    const { courses } = await call("core_course_get_enrolled_courses_by_timeline_classification", { classification, limit: 0, offset: 0, sort: "fullname" });
    return courses;
}
/** Calls `load` once and reuses its result; after a failure the next call tries again. */
function once(load) {
    let result;
    return () => (result ??= load().catch((e) => {
        result = undefined;
        throw e;
    }));
}
/** Finds enrolled courses and their semesters, loading each list from Moodle at most once (e.g. for a batch). */
export class CourseLookup {
    all = once(() => enrolledCourses("all"));
    hidden = once(() => enrolledCourses("hidden"));
    semesters = once(getSemesters);
    async course(courseId) {
        // "all" leaves out courses the user hid on their dashboard.
        const course = (await this.all()).find((c) => c.id === courseId) ?? (await this.hidden()).find((c) => c.id === courseId);
        if (!course)
            throw new Error(`Course ${courseId} is not among your enrolled courses. Use listCourses to find the id.`);
        return course;
    }
}
/** The semester of each course, as in the "Semester" filter on Moodle's start page. */
export async function getSemesters() {
    return parseSemesters(await moodlePage("/my/"));
}
export function semesterOf(course, semesters) {
    return semesters.byCourse.get(course.id) ?? semesterFromShortname(course.shortname) ?? null;
}
/** Courses, plus a notice when the saved download folders couldn't be read. */
export async function listCourses(classification = "all", semester) {
    const [courses, semesters, registry] = await Promise.all([
        enrolledCourses(classification),
        // Semesters are extra information: without them courses are still listed, only with fewer semesters known.
        getSemesters().catch((e) => {
            if (e instanceof NotAuthenticatedError)
                throw e;
            return { byCourse: new Map(), labels: [] };
        }),
        Registry.load().catch((e) => {
            if (e instanceof RegistryDamagedError)
                return e;
            throw e;
        }),
    ]);
    const notice = registry instanceof RegistryDamagedError
        ? `Saved download folders couldn't be read, so downloadedTo is null for every course. ${registry.message}`
        : undefined;
    const wanted = semester ? semesterKey(semester) : undefined;
    if (semester && !wanted) {
        throw new Error(`Unknown semester "${semester}". Use the form "SoSe 2026" or "WiSe 2025/2026". Known: ${semesters.labels.join(", ")}`);
    }
    const list = courses
        .map((c) => ({
        id: c.id,
        fullname: c.fullname,
        shortname: c.shortname,
        semester: semesterOf(c, semesters),
        url: c.viewurl,
        startdate: toIso(c.startdate),
        enddate: toIso(c.enddate),
        progress: c.progress ?? null,
        downloadedTo: registry instanceof Registry ? (registry.get(c.id)?.folder ?? null) : null,
    }))
        .filter((c) => !wanted || (c.semester && semesterKey(c.semester) === wanted));
    return { courses: list, notice };
}
