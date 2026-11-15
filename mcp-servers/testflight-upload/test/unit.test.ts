import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createAscToken } from "../src/asc.ts";
import { archiveAndUpload, exportOptionsPlist, timestampBuildNumber, validateBuildNumber } from "../src/build.ts";
import { defaultEnvFiles, LEGACY_CONFIG_DIR, loadAscCredentials, loadEnvFiles, loadProjectConfig, testflightDefaults } from "../src/config.ts";
import { summarizeFailure } from "../src/exec.ts";
import { detectXcodeDir, findAppIcons, parseJsonOutput, pickAppSettings, pickScheme, resolveProject } from "../src/project.ts";
import { creds, fakeExec, files, privateKey, tmp, xcodebuildResponder } from "./helpers.ts";

test("loadEnvFiles: resolves relative *_PATH against the file and never overrides", () => {
  const dir = files(tmp(), { "config/.env": "ASC_KEY_ID=NEW\nASC_KEY_PATH=keys/AuthKey_X.p8\nOTHER=~/x\n" });
  const env: NodeJS.ProcessEnv = { ASC_KEY_ID: "SET" };
  const loaded = loadEnvFiles([join(dir, "config/.env"), join(dir, "missing.env")], env);
  assert.deepEqual(loaded, [join(dir, "config/.env")]);
  assert.equal(env.ASC_KEY_ID, "SET");
  assert.equal(env.ASC_KEY_PATH, join(dir, "config/keys/AuthKey_X.p8"));
  assert.equal(env.OTHER, "~/x");
});

test("defaultEnvFiles: MoonPool secrets.env before the tool .env and the legacy package config", () => {
  const home = tmp();
  assert.deepEqual(defaultEnvFiles({ HOME: home }), [
    join(home, ".config/moonpool/secrets.env"),
    join(home, ".config/testflight-upload/.env"),
    join(LEGACY_CONFIG_DIR, ".env"),
  ]);
  assert.deepEqual(defaultEnvFiles({ HOME: home, MOONPOOL_SECRETS_FILE: "/s.env", TESTFLIGHT_ENV_FILE: "/x.env", TESTFLIGHT_CONFIG_DIR: "/cfg" }), [
    "/x.env",
    "/s.env",
    "/cfg/.env",
  ]);
});

test("loadEnvFiles: process env > MoonPool secrets.env > tool .env, key path aliases resolve from one source", () => {
  const home = tmp();
  files(home, {
    ".config/moonpool/secrets.env": "ASC_KEY_ID=CENTRAL\nASC_PRIVATE_KEY_PATH=~/.config/moonpool/keys/AuthKey_CENTRAL.p8\nTESTFLIGHT_GROUP=Central\n",
    ".config/testflight-upload/.env": "ASC_KEY_ID=TOOL\nASC_KEY_PATH=keys/AuthKey_TOOL.p8\nTESTFLIGHT_GROUP=Tool\nTESTFLIGHT_LOCALE=en-US\nASC_ISSUER_ID=tool-issuer\n",
    ".config/moonpool/keys/AuthKey_CENTRAL.p8": privateKey,
  });
  const env: NodeJS.ProcessEnv = { HOME: home, TESTFLIGHT_GROUP: "Process" };
  const loaded = loadEnvFiles(undefined, env);
  assert.deepEqual(loaded, [join(home, ".config/moonpool/secrets.env"), join(home, ".config/testflight-upload/.env")]);
  assert.equal(env.TESTFLIGHT_GROUP, "Process");
  assert.equal(env.ASC_KEY_ID, "CENTRAL");
  assert.equal(env.ASC_ISSUER_ID, "tool-issuer");
  assert.equal(env.TESTFLIGHT_LOCALE, "en-US");
  assert.equal(env.ASC_KEY_PATH, undefined, "alias from the lower-precedence file must not shadow the central key");
  const c = loadAscCredentials(env, join(home, "none"));
  assert.equal(c.keyId, "CENTRAL");
  assert.equal(c.privateKey, privateKey);
});

test("loadAscCredentials: ASC_PRIVATE_KEY_PATH alias and the MoonPool key directory", () => {
  const home = tmp();
  files(home, { "k.p8": privateKey, ".config/moonpool/keys/AuthKey_DDKEY12345.p8": privateKey });
  assert.equal(loadAscCredentials({ HOME: home, ASC_KEY_ID: "A", ASC_PRIVATE_KEY_PATH: join(home, "k.p8") }, join(home, "none")).keyPath, join(home, "k.p8"));
  assert.equal(
    loadAscCredentials({ HOME: home, ASC_KEY_ID: "DDKEY12345" }, join(home, "none")).keyPath,
    join(home, ".config/moonpool/keys/AuthKey_DDKEY12345.p8"),
  );
});

test("loadAscCredentials: env with key path", () => {
  const dir = files(tmp(), { "k.p8": privateKey });
  const c = loadAscCredentials({ ASC_KEY_ID: "KEY1234567", ASC_ISSUER_ID: "iss", ASC_KEY_PATH: join(dir, "k.p8") }, join(dir, "none"));
  assert.equal(c.keyId, "KEY1234567");
  assert.equal(c.issuerId, "iss");
  assert.equal(c.keyPath, join(dir, "k.p8"));
});

test("loadAscCredentials: ~/.appconnect layout prefers the Admin key", () => {
  const dir = files(tmp(), {
    "keyID.md": "App Connect: App Manager: MANAGER123\nApp Connect: Admin: ADMIN12345\nAPNs: APNS123456\n",
    "issuerID.md": " 11111111-2222-3333-4444-555555555555\n",
    "AuthKey_ADMIN12345.p8": privateKey,
  });
  const c = loadAscCredentials({}, dir);
  assert.equal(c.keyId, "ADMIN12345");
  assert.equal(c.issuerId, "11111111-2222-3333-4444-555555555555");
  assert.equal(c.keyPath, join(dir, "AuthKey_ADMIN12345.p8"));
});

test("loadAscCredentials: inline key and missing configuration", () => {
  assert.equal(loadAscCredentials({ ASC_KEY_ID: "K", ASC_PRIVATE_KEY: "a\\nb" }, "/nonexistent").privateKey, "a\nb");
  assert.throws(() => loadAscCredentials({}, "/nonexistent"), /No App Store Connect API key configured/);
});

test("createAscToken: ES256 JWT with issuer", () => {
  const [h, p, s] = createAscToken(creds, 1000).split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h!, "base64url").toString()), { alg: "ES256", kid: "ABCDEFGHIJ", typ: "JWT" });
  const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
  assert.equal(payload.iss, "issuer-1");
  assert.equal(payload.exp, 1900);
  assert.equal(Buffer.from(s!, "base64url").length, 64);
});

test("testflightDefaults + project config", () => {
  const d = testflightDefaults({ TESTFLIGHT_TESTERS: "a@x.de, b@x.de", TESTFLIGHT_TESTER_MODE: "exact" });
  assert.deepEqual(d.testers, ["a@x.de", "b@x.de"]);
  assert.equal(d.testerMode, "exact");
  assert.equal(d.group, "Intern");
  assert.equal(testflightDefaults({ TESTFLIGHT_TESTER_MODE: "bogus" }).testerMode, "add");

  const dir = files(tmp(), { ".testflight.json": JSON.stringify({ scheme: "App", testflight: { group: "QA" } }), "sub/x": "" });
  const { config, configPath } = loadProjectConfig(join(dir, "sub"), { testflight: { whatToTest: "w", group: undefined } });
  assert.equal(configPath, join(dir, ".testflight.json"));
  assert.equal(config.testflight.group, "QA");
  assert.equal(config.testflight.whatToTest, "w");
  assert.equal(config.configuration, "Release");
  assert.throws(() => loadProjectConfig(dir, { platform: "android" }), /Invalid configuration/);
});

test("detectXcodeDir: root, ios/ and single child", () => {
  const a = files(tmp(), { "App.xcodeproj/project.pbxproj": "" });
  assert.equal(detectXcodeDir(a), a);
  const b = files(tmp(), { "ios/project.yml": "name: App" });
  assert.equal(detectXcodeDir(b), join(b, "ios"));
  const c = files(tmp(), { "Mobile/App.xcworkspace/contents.xcworkspacedata": "" });
  assert.equal(detectXcodeDir(c), join(c, "Mobile"));
  const d = files(tmp(), { "A/A.xcodeproj/x": "", "B/B.xcodeproj/x": "" });
  assert.throws(() => detectXcodeDir(d), /Several Xcode projects/);
  assert.throws(() => detectXcodeDir(tmp()), /No Xcode project/);
});

test("pickScheme / pickAppSettings / parseJsonOutput", () => {
  assert.equal(pickScheme(["MoonPool", "MoonPoolNotify", "MoonPoolWatch"], "MoonPool"), "MoonPool");
  assert.equal(pickScheme(["AppTests", "AppWidgets", "Main"], "Project"), "Main");
  const s = pickAppSettings(
    [
      { target: "Ext", buildSettings: { WRAPPER_EXTENSION: "appex" } },
      { target: "Main", buildSettings: { WRAPPER_EXTENSION: "app", PRODUCT_BUNDLE_IDENTIFIER: "x" } },
    ],
    "Other",
  );
  assert.equal(s?.PRODUCT_BUNDLE_IDENTIFIER, "x");
  assert.deepEqual(parseJsonOutput("2026 warning\n{\"a\":1}"), { a: 1 });
});

test("resolveProject: xcodegen project in ios/, scheme + settings detected, defaults applied", async () => {
  const root = files(tmp(), { "ios/project.yml": "name: App" });
  const { exec, calls } = fakeExec((c) => {
    if (c.cmd === "xcodegen") {
      files(join(root, "ios"), { "App.xcodeproj/project.pbxproj": "" });
      return [0, "generated"];
    }
    return xcodebuildResponder()(c);
  });
  const p = await resolveProject(root, { exec, env: { TESTFLIGHT_TESTERS: "a@x.de", TESTFLIGHT_GROUP: "Beta" } });
  assert.equal(p.xcodeDir, join(root, "ios"));
  assert.equal(p.xcodegen, true);
  assert.deepEqual(p.container, { kind: "project", path: join(root, "ios/App.xcodeproj") });
  assert.equal(p.scheme, "App");
  assert.equal(p.bundleId, "com.example.app");
  assert.equal(p.teamId, "TEAM123456");
  assert.equal(p.marketingVersion, "1.2.0");
  assert.equal(p.testflight.group, "Beta");
  assert.deepEqual(p.testflight.testers, ["a@x.de"]);
  assert.deepEqual(
    calls.map((c) => c.cmd + " " + c.args[0]),
    ["xcodegen generate", "xcodebuild -list", "xcodebuild -showBuildSettings"],
  );
});

test("findAppIcons skips dark/tinted variants", () => {
  const root = files(tmp(), {
    "App/Assets.xcassets/AppIcon.appiconset/Contents.json": JSON.stringify({
      images: [{ filename: "Icon.png" }, { filename: "Dark.png", appearances: [{ appearance: "luminosity", value: "dark" }] }],
    }),
    "App/Assets.xcassets/AppIcon.appiconset/Icon.png": "",
    "App/Assets.xcassets/AppIcon.appiconset/Dark.png": "",
    "build/Assets.xcassets/AppIcon.appiconset/Contents.json": JSON.stringify({ images: [{ filename: "I.png" }] }),
    "build/Assets.xcassets/AppIcon.appiconset/I.png": "",
  });
  assert.deepEqual(
    findAppIcons(root, (p) => JSON.parse(readFileSync(p, "utf8"))),
    [join(root, "App/Assets.xcassets/AppIcon.appiconset/Icon.png")],
  );
});

test("exportOptionsPlist + build numbers", () => {
  const plist = exportOptionsPlist({ teamId: "TEAM123456", upload: true, extra: { testFlightInternalTestingOnly: true, note: "a&b" } });
  assert.match(plist, /<key>method<\/key>\n\t<string>app-store-connect<\/string>/);
  assert.match(plist, /<key>destination<\/key>\n\t<string>upload<\/string>/);
  assert.match(plist, /<key>teamID<\/key>\n\t<string>TEAM123456<\/string>/);
  assert.match(plist, /<key>testFlightInternalTestingOnly<\/key>\n\t<true\/>/);
  assert.match(plist, /a&amp;b/);
  assert.match(exportOptionsPlist({ upload: false }), /<string>export<\/string>/);
  assert.equal(timestampBuildNumber(new Date(2026, 0, 2, 3, 4)), "202601020304");
  assert.equal(validateBuildNumber("1.2.3"), "1.2.3");
  assert.throws(() => validateBuildNumber("12a"), /numeric/);
});

test("archiveAndUpload: xcodegen, icon check, archive + export with API key", async () => {
  const root = files(tmp(), { "App.xcodeproj/x": "" });
  const out = tmp();
  const { exec, calls } = fakeExec((c) => (c.cmd === "sips" ? [0, "hasAlpha: no"] : undefined));
  const project = {
    rootDir: root,
    configPath: null,
    xcodeDir: root,
    container: { kind: "project" as const, path: join(root, "App.xcodeproj") },
    xcodegen: true,
    scheme: "App",
    configuration: "Release",
    platform: "iOS" as const,
    destination: "generic/platform=iOS",
    bundleId: "com.example.app",
    teamId: "TEAM123456",
    checkIconAlpha: true,
    exportOptions: {},
    outputRoot: out,
    testflight: { group: "Intern", testers: [], testerMode: "add" as const, locale: "de-DE", usesNonExemptEncryption: false, distribute: true },
  };
  const credsNoFile = { ...creds };
  const r = await archiveAndUpload(project, { build: "42", upload: true, creds: credsNoFile, exec });
  assert.equal(r.outDir, join(out, "42"));
  const archive = calls.find((c) => c.args[0] === "archive")!;
  assert.ok(archive.args.includes("CURRENT_PROJECT_VERSION=42"));
  assert.ok(archive.args.includes("-allowProvisioningUpdates"));
  const keyArg = archive.args[archive.args.indexOf("-authenticationKeyPath") + 1]!;
  assert.equal(keyArg, join(out, "42", "AuthKey_ABCDEFGHIJ.p8"));
  assert.equal(existsSync(keyArg), false, "temporary key file is removed");
  assert.equal(archive.args[archive.args.indexOf("-authenticationKeyIssuerID") + 1], "issuer-1");
  const exp = calls.find((c) => c.args[0] === "-exportArchive")!;
  assert.match(readFileSync(exp.args[exp.args.indexOf("-exportOptionsPlist") + 1]!, "utf8"), /<string>upload<\/string>/);
  assert.equal(calls[0]!.cmd, "xcodegen");
});

test("archiveAndUpload: fails on archive error with summary and on alpha icons", async () => {
  const root = files(tmp(), {
    "A/AppIcon.appiconset/Contents.json": JSON.stringify({ images: [{ filename: "i.png" }] }),
    "A/AppIcon.appiconset/i.png": "",
  });
  const base = {
    rootDir: root,
    configPath: null,
    xcodeDir: root,
    container: { kind: "project" as const, path: join(root, "App.xcodeproj") },
    xcodegen: false,
    scheme: "App",
    configuration: "Release",
    platform: "iOS" as const,
    destination: "generic/platform=iOS",
    bundleId: "b",
    checkIconAlpha: true,
    exportOptions: {},
    outputRoot: tmp(),
    testflight: { group: "Intern", testers: [], testerMode: "add" as const, locale: "de-DE", usesNonExemptEncryption: false, distribute: true },
  };
  const alpha = fakeExec((c) => (c.cmd === "sips" ? [0, "  hasAlpha: yes"] : undefined));
  await assert.rejects(archiveAndUpload(base, { build: "1", upload: false, exec: alpha.exec }), /alpha channel/);

  const failing = fakeExec((c) =>
    c.args[0] === "archive" ? [65, "Compiling\n/x/A.swift:3:1: error: cannot find 'foo' in scope\n** ARCHIVE FAILED **"] : [0, "hasAlpha: no"],
  );
  await assert.rejects(archiveAndUpload(base, { build: "1", upload: false, exec: failing.exec }), /archive failed[\s\S]*cannot find 'foo'/);
});

test("summarizeFailure collects error lines", () => {
  const s = summarizeFailure("a\nerror: one\nb\nerror: one\n** EXPORT FAILED **");
  assert.match(s, /errors:\nerror: one\n\*\* EXPORT FAILED \*\*/);
});
