import { test } from "node:test";
import assert from "node:assert/strict";
import { frameKind, frameUrl, parseRawLink } from "./webviewUrl.ts";

const origin = "https://moon.example";

test("frameUrl accepts same-origin /web and /raw paths", () => {
  assert.equal(frameUrl("/web/pi/", origin), "/web/pi/");
  assert.equal(frameUrl("/web/pi/?session=a#x", origin), "/web/pi/?session=a#x");
  assert.equal(frameUrl("https://moon.example/raw/abc/index.html", origin), "/raw/abc/index.html");
  assert.equal(frameUrl("/web", origin), "/web/");
});

test("frameUrl rejects other origins and app paths", () => {
  assert.equal(frameUrl("https://evil.example/web/pi/", origin), null);
  assert.equal(frameUrl("//evil.example/web/pi/", origin), null);
  assert.equal(frameUrl("/api/status", origin), null);
  assert.equal(frameUrl("/", origin), null);
  assert.equal(frameUrl("javascript:alert(1)", origin), null);
  assert.equal(frameUrl("", origin), null);
});

test("frameKind", () => {
  assert.equal(frameKind("/web/pi/"), "web");
  assert.equal(frameKind("/raw/x/y"), "raw");
  assert.equal(frameKind("/api"), null);
});

test("parseRawLink decodes root and rel", () => {
  const root = Buffer.from("/Users/me/dev/proj").toString("base64url");
  const exp = (1_800_000_000_000).toString(36);
  const info = parseRawLink(`/raw/${exp}.${root}.sigsig/docs/a%20b.html`);
  assert.deepEqual(info, { expires: 1_800_000_000_000, root: "/Users/me/dev/proj", rel: "docs/a b.html", path: "/Users/me/dev/proj/docs/a b.html" });
  assert.equal(parseRawLink(`/raw/${exp}.${root}.sigsig/`)?.path, "/Users/me/dev/proj");
  assert.equal(parseRawLink("/raw/nonsense/x"), null);
  assert.equal(parseRawLink("/web/pi/"), null);
});
