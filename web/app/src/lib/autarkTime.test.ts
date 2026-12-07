import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addToQueue,
  axisFrom,
  axisPosition,
  changedSettings,
  covered,
  formatHHMM,
  minuteOfDay,
  moveItem,
  parseHHMM,
  relativeClock,
  settingsOf,
  spanSegments,
  suggestWindow,
  windowFromDrag,
  windowFromSpan,
  windowLength,
  windowSegments,
  wrap,
  type PlanSettings,
} from "./autarkTime.ts";

test("HH:MM parse/format", () => {
  assert.equal(parseHHMM("23:05"), 1385);
  assert.equal(parseHHMM("7:00"), 420);
  assert.equal(parseHHMM("24:00"), null);
  assert.equal(parseHHMM("12:5"), null);
  assert.equal(formatHHMM(1385), "23:05");
  assert.equal(formatHHMM(1440 + 60), "01:00");
  assert.equal(formatHHMM(-60), "23:00");
});

test("window length across midnight", () => {
  assert.equal(windowLength({ start: "23:00", end: "04:00" }), 300);
  assert.equal(windowLength({ start: "09:00", end: "17:30" }), 510);
  assert.equal(windowLength({ start: "10:00", end: "10:00" }), 1440);
});

test("wrap splits at the axis end", () => {
  assert.deepEqual(wrap(1380, 300), [
    { start: 1380, end: 1440 },
    { start: 0, end: 240 },
  ]);
  assert.deepEqual(wrap(60, 60), [{ start: 60, end: 120 }]);
});

test("axis from the current full hour (UTC)", () => {
  const now = Date.UTC(2026, 11, 7, 14, 37, 30);
  const axis = axisFrom(now, "UTC");
  assert.equal(axis.originMinute, 14 * 60);
  assert.equal(axis.startMs, Date.UTC(2026, 11, 7, 14, 0, 0));
  assert.equal(axisPosition(axis, 15 * 60), 60);
  assert.equal(axisPosition(axis, 13 * 60), 23 * 60);
  assert.deepEqual(windowSegments({ start: "23:00", end: "04:00" }, axis), [{ start: 540, end: 840 }]);
  assert.deepEqual(windowSegments({ start: "13:00", end: "15:00" }, axis), [
    { start: 1380, end: 1440 },
    { start: 0, end: 60 },
  ]);
});

test("minute of day honours the time zone", () => {
  const ms = Date.UTC(2026, 11, 7, 22, 30);
  assert.equal(minuteOfDay(ms, "UTC"), 22 * 60 + 30);
  assert.equal(minuteOfDay(ms, "Europe/Berlin"), 23 * 60 + 30);
});

test("spans clip to the axis and convert to windows", () => {
  const axis = { originMinute: 600, startMs: 0 };
  assert.deepEqual(spanSegments({ start: -60_000 * 30, end: 60_000 * 60 }, axis), [{ start: 0, end: 60 }]);
  assert.deepEqual(spanSegments({ start: 60_000 * 2000, end: 60_000 * 2100 }, axis), []);
  const start = Date.UTC(2026, 11, 7, 21, 0);
  assert.deepEqual(windowFromSpan({ start, end: start + 5 * 3_600_000 }, "UTC"), { start: "21:00", end: "02:00" });
});

test("drag creates snapped windows", () => {
  const axis = { originMinute: 14 * 60, startMs: 0 };
  assert.deepEqual(windowFromDrag(axis, 544, 840), { start: "23:00", end: "04:00" });
  assert.equal(windowFromDrag(axis, 10, 14), null);
});

test("covered and suggestion", () => {
  assert.equal(covered([{ start: 10, end: 20 }], [{ start: 0, end: 30 }]), true);
  assert.equal(covered([{ start: 10, end: 40 }], [{ start: 0, end: 30 }]), false);
  assert.deepEqual(suggestWindow([]), { start: "23:00", end: "04:00" });
  assert.deepEqual(suggestWindow([{ start: "23:00", end: "04:00" }]), { start: "04:00", end: "09:00" });
});

test("relative clock", () => {
  const now = Date.UTC(2026, 11, 7, 12, 0);
  const words = { tomorrow: "morgen", yesterday: "gestern", locale: "de-DE" };
  assert.equal(relativeClock(Date.UTC(2026, 11, 7, 23, 0), now, "UTC", words), "23:00");
  assert.equal(relativeClock(Date.UTC(2026, 11, 8, 4, 0), now, "UTC", words), "morgen 04:00");
  assert.equal(relativeClock(Date.UTC(2026, 11, 6, 4, 0), now, "UTC", words), "gestern 04:00");
});

test("queue move/add", () => {
  assert.deepEqual(moveItem([1, 2, 3, 4], 0, 2), [2, 1, 3, 4]);
  assert.deepEqual(moveItem([1, 2, 3, 4], 3, 0), [4, 1, 2, 3]);
  assert.deepEqual(moveItem([1, 2, 3, 4], 1, 4), [1, 3, 4, 2]);
  assert.deepEqual(
    addToQueue([{ number: 1, title: "a" }], [
      { number: 1, title: "a" },
      { number: 2, title: "b" },
    ]),
    [
      { number: 1, title: "a" },
      { number: 2, title: "b" },
    ],
  );
});

test("settings diff sends only changed fields", () => {
  const base: PlanSettings = {
    agent: "claude",
    provider: null,
    mode: "windows",
    windows: [{ start: "23:00", end: "04:00" }],
    caps: [{ provider: "anthropic", five_hour: null, seven_day: null }],
    on_question: "skip",
    question_timeout_min: 10,
    queue: [],
  };
  assert.deepEqual(settingsOf(base).caps, []);
  assert.deepEqual(changedSettings(base, { ...base }), {});
  assert.deepEqual(changedSettings(base, { ...base, agent: "codex", question_timeout_min: 15 }), { agent: "codex", question_timeout_min: 15 });
  assert.deepEqual(changedSettings(base, { ...base, caps: [{ provider: "anthropic", five_hour: 0.9, seven_day: null }] }), {
    caps: [{ provider: "anthropic", five_hour: 0.9, seven_day: null }],
  });
});
