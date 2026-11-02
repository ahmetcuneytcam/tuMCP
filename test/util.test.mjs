import { test } from "node:test";
import assert from "node:assert/strict";
import { withLock } from "../dist/util.js";

test("withLock runs calls with the same key one after another, other keys in parallel", async () => {
  const log = [];
  const task = (name, ms) => async () => {
    log.push(`${name} start`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`${name} end`);
    return name;
  };
  const results = await Promise.all([withLock("a", task("a1", 30)), withLock("a", task("a2", 0)), withLock("b", task("b1", 0))]);
  assert.deepEqual(results, ["a1", "a2", "b1"]);
  assert.ok(log.indexOf("a2 start") > log.indexOf("a1 end"));
  assert.ok(log.indexOf("b1 end") < log.indexOf("a1 end"));
});

test("withLock releases the key when a call fails", async () => {
  await assert.rejects(withLock("c", async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await withLock("c", async () => "ok"), "ok");
});
