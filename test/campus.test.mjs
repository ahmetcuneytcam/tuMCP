import { test } from "node:test";
import assert from "node:assert/strict";
import {
  campusRequest,
  CampusNoPermissionError,
  CampusNotAuthenticatedError,
  CampusTokenNotConfirmedError,
  addDays,
  berlinToday,
  eventsBetween,
  isRealDate,
  kalenderParams,
  parseEvents,
  parseResponse,
} from "../dist/campus.js";

// Shape of wbservicesbasic.kalender, as the TUM Campus App reads it.
const calendar = `<?xml version="1.0" encoding="utf-8"?>
<events>
  <event>
    <nr>900001</nr><status>FT</status>
    <url>https://campus.tum.de/tumonline/wbLv.wbShowLVDetail?pStpSpNr=950000000&amp;LvNr=950000000</url>
    <title>Analysis f&#252;r Informatik [MA0902] VO</title>
    <description>fix; Abhaltung;</description>
    <dtstart>2026-11-04 10:15:00</dtstart><dtend>2026-11-04 11:45:00</dtend>
    <location>Interims I, H&#246;rsaal 1 (5620.01.101)</location>
    <location>Livestream</location>
  </event>
  <event>
    <nr>900002</nr><status>CANCEL</status>
    <title>Tutorial</title>
    <dtstart>2026-11-02 08:00:00</dtstart><dtend>2026-11-02 10:00:00</dtend>
  </event>
  <event>
    <nr>900003</nr><status>FT</status>
    <title>Block course</title>
    <dtstart>2026-10-30 09:00:00</dtstart><dtend>2026-11-03 17:00:00</dtend>
    <location></location>
  </event>
  <event>
    <nr>900004</nr><status>FT</status>
    <title>Later</title>
    <dtstart>2026-12-01 09:00:00</dtstart><dtend>2026-12-01 10:00:00</dtend>
  </event>
</events>`;

const error = (message) => `<?xml version="1.0" encoding="utf-8"?>\n<error>\n<message>${message}</message>\n</error>`;

test("reads calendar events", () => {
  const [lecture, tutorial, block] = parseEvents(parseResponse(calendar, "kalender"));
  assert.deepEqual(lecture, {
    title: "Analysis für Informatik [MA0902] VO",
    start: "2026-11-04 10:15:00",
    end: "2026-11-04 11:45:00",
    locations: ["Interims I, Hörsaal 1 (5620.01.101)", "Livestream"],
    cancelled: false,
    description: "fix; Abhaltung;",
    lvNr: "950000000",
  });
  assert.equal(tutorial.cancelled, true);
  assert.equal(tutorial.lvNr, undefined);
  assert.deepEqual(block.locations, []);
});

test("keeps events that touch the range, sorted by start", () => {
  const events = parseEvents(parseResponse(calendar, "kalender"));
  const titles = eventsBetween(events, "2026-11-02", "2026-11-08").map((e) => e.title);
  assert.deepEqual(titles, ["Block course", "Tutorial", "Analysis für Informatik [MA0902] VO"]);
  assert.deepEqual(eventsBetween(events, "2026-11-05", "2026-11-30"), []);
  assert.deepEqual(eventsBetween(events, "2026-12-01", "2026-12-01").map((e) => e.title), ["Later"]);
});

test("turns TUMonline errors into clear errors", () => {
  assert.throws(() => parseResponse(error("Token ist ungültig!"), "kalender"), CampusNotAuthenticatedError);
  assert.throws(() => parseResponse(error("Token ist nicht bestätigt!"), "kalender"), CampusTokenNotConfirmedError);
  assert.throws(() => parseResponse(error("Keine Rechte für Funktion kalender"), "kalender"), CampusNoPermissionError);
  assert.throws(() => parseResponse(error("Funktion nicht erlaubt"), "kalender"), CampusNoPermissionError);
  assert.throws(() => parseResponse(error("Kein Benutzer angegeben (requestToken)"), "requestToken"), /Kein Benutzer angegeben/);
});

test("sends the token but never puts it in an error", async (t) => {
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(String(url));
    return new Response("Bad gateway", { status: 502 });
  });
  await assert.rejects(campusRequest("kalender", {}, "SECRET-TOKEN"), (e) => !e.message.includes("SECRET-TOKEN"));
  assert.equal(urls[0], "https://campus.tum.de/tumonline/wbservicesbasic.kalender?pToken=SECRET-TOKEN");
});

test("uses Munich's date, not the server's", () => {
  assert.equal(berlinToday(new Date("2026-11-01T23:30:00Z")), "2026-11-02"); // CET, UTC+1
  assert.equal(berlinToday(new Date("2026-07-01T22:30:00Z")), "2026-07-02"); // CEST, UTC+2
  assert.equal(berlinToday(new Date("2026-07-01T21:30:00Z")), "2026-07-01");
});

test("adds calendar days", () => {
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
  assert.equal(addDays("2026-03-25", 7), "2026-04-01"); // across the switch to summer time
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
});

test("rejects dates that don't exist", () => {
  assert.equal(isRealDate("2026-02-30"), false);
  assert.equal(isRealDate("2026-13-01"), false);
  assert.equal(isRealDate("2026-00-10"), false);
  assert.equal(isRealDate("2027-02-29"), false);
  assert.equal(isRealDate("2028-02-29"), true);
  assert.equal(isRealDate("2026-11-02"), true);
});

test("asks TUMonline for enough months to cover the range", () => {
  assert.deepEqual(kalenderParams("2026-11-02", "2026-11-09", "2026-11-02"), { pMonateVor: "1", pMonateNach: "2" });
  assert.deepEqual(kalenderParams("2027-03-01", "2027-03-07", "2026-11-02"), { pMonateVor: "1", pMonateNach: "6" });
  assert.deepEqual(kalenderParams("2026-04-15", "2026-07-31", "2026-11-02"), { pMonateVor: "8", pMonateNach: "1" });
  assert.deepEqual(kalenderParams("2026-10-01", "2027-01-15", "2026-11-02"), { pMonateVor: "3", pMonateNach: "4" });
});

test("reads the course number only from the LvNr parameter", () => {
  const event = (url) => `<events><event><title>x</title><dtstart>2026-11-04 10:00:00</dtstart><url>${url}</url></event></events>`;
  const lvNr = (url) => parseEvents(parseResponse(event(url), "kalender"))[0].lvNr;
  assert.equal(lvNr("https://campus.tum.de/x?pSpLvNr=1&amp;LvNr=2"), "2");
  assert.equal(lvNr("https://campus.tum.de/x?pSpLvNr=1"), undefined);
  assert.equal(lvNr("not a url"), undefined);
});
