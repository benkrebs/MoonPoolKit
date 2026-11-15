import assert from "node:assert/strict";
import { test } from "node:test";
import { detectLang } from "../src/i18n.ts";

test("detectLang: MOONPOOL_LANG, then LC_ALL/LANG, default de", () => {
  assert.equal(detectLang({}), "de");
  assert.equal(detectLang({ MOONPOOL_LANG: "en" }), "en");
  assert.equal(detectLang({ MOONPOOL_LANG: "de", LANG: "en_US.UTF-8" }), "de");
  assert.equal(detectLang({ LANG: "en_GB.UTF-8" }), "en");
  assert.equal(detectLang({ LANG: "de_DE.UTF-8", LC_ALL: "en_US.UTF-8" }), "en");
  assert.equal(detectLang({ LANG: "C.UTF-8" }), "de");
  assert.equal(detectLang({ LANG: "fr_FR.UTF-8" }), "de");
});
