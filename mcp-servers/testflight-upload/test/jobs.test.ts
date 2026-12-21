import assert from "node:assert/strict";
import { test } from "node:test";
import { jobArgs } from "../src/jobs.ts";

test("jobArgs: an empty tester list is passed on, an omitted one uses the configured default", () => {
  assert.deepEqual(jobArgs({ projectDir: "/p", testers: [] }), ["--project", "/p", "--json", "--no-testers"]);
  assert.deepEqual(jobArgs({ projectDir: "/p" }), ["--project", "/p", "--json"]);
  assert.deepEqual(jobArgs({ projectDir: "/p", testers: ["a@x.de"], testerMode: "add" }), ["--project", "/p", "--json", "--tester-mode", "add", "--tester", "a@x.de"]);
});
