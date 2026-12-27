import { test } from "node:test";
import assert from "node:assert/strict";
import { posix } from "node:path";
import { parse } from "node-html-parser";
import { sectionIndexes, uniqueLinks } from "../dist/download.js";

const section = (id, number, title, cmlist, parentsectionid = null) => ({
  id, number, title, cmlist, parentsectionid, component: null, sectionurl: `https://moodle/s${id}`,
});

test("a subsection is linked from its parent where its activity is, and listed under it in the README", () => {
  const week = section("1", 1, "Week 1", ["10", "11", "12"]);
  const exercises = section("2", 5, "Exercises", ["20"], "1");
  const ordered = [week, exercises];
  const cms = new Map([
    ["10", { id: "10", name: "Slides", module: "resource" }],
    ["11", { id: "11", name: "Exercises", module: "subsection" }],
    ["12", { id: "12", name: "Notes", module: "resource" }],
    ["20", { id: "20", name: "Sheet 1", module: "resource" }],
  ]);
  const blocks = new Map([["10", "### Slides"], ["12", "### Notes"], ["20", "### Sheet 1"]]);
  const dirs = new Map([["1", "01 - Week 1"], ["2", "01 - Week 1/Exercises"]]);
  const { files, links } = sectionIndexes({
    ordered, cms, blocks, summary: () => "", dirOf: (s) => dirs.get(s.id), titleOf: (s) => s.title,
  });

  const parent = files.get(posix.join("01 - Week 1", "_section.md"));
  assert.match(parent, /### Slides\n\n### \[Exercises\]\(<Exercises\/_section\.md>\)\n\n### Notes/);
  assert.match(files.get("01 - Week 1/Exercises/_section.md"), /### Sheet 1/);
  assert.deepEqual(links, [
    "- [Week 1](<01 - Week 1/_section.md>)",
    "  - [Exercises](<01 - Week 1/Exercises/_section.md>)",
  ]);
});

test("an empty subsection is not linked", () => {
  const week = section("1", 1, "Week 1", ["10", "11"]);
  const empty = section("2", 5, "Later", [], "1");
  const { files, links } = sectionIndexes({
    ordered: [week, empty],
    cms: new Map([["10", { id: "10", name: "Slides", module: "resource" }], ["11", { id: "11", name: "Later", module: "subsection" }]]),
    blocks: new Map([["10", "### Slides"]]),
    summary: () => "",
    dirOf: (s) => (s.id === "1" ? "w1" : "w1/later"),
    titleOf: (s) => s.title,
  });
  assert.equal(files.size, 1);
  assert.doesNotMatch(files.get("w1/_section.md"), /Later/);
  assert.equal(links.length, 1);
});

test("only links to Moodle itself count as course files", () => {
  const html = `
    <a href="https://www.moodle.tum.de/pluginfile.php/1/mod_folder/content/0/a.pdf?forcedownload=1">a</a>
    <a href="/pluginfile.php/1/mod_folder/content/0/a.pdf">same file</a>
    <a href="https://evil.example/mod_folder/content/0/b.pdf">other site</a>`;
  assert.deepEqual(uniqueLinks(parse(html).querySelectorAll("a")).map(String), [
    "https://www.moodle.tum.de/pluginfile.php/1/mod_folder/content/0/a.pdf",
  ]);
});
