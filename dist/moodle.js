import { getSession, MOODLE_URL, NotAuthenticatedError } from "./auth.js";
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
const toIso = (unix) => (unix ? new Date(unix * 1000).toISOString() : null);
export async function listCourses(classification = "all") {
    const { courses } = await call("core_course_get_enrolled_courses_by_timeline_classification", { classification, limit: 0, offset: 0, sort: "fullname" });
    return courses.map((c) => ({
        id: c.id,
        fullname: c.fullname,
        shortname: c.shortname,
        url: c.viewurl,
        startdate: toIso(c.startdate),
        enddate: toIso(c.enddate),
        progress: c.progress ?? null,
    }));
}
