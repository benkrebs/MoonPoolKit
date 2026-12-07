import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAY,
  HOUR,
  bandPath,
  bucketAt,
  bucketTimes,
  cacheShare,
  closeArea,
  countdown,
  fromDateInput,
  heatGrid,
  labelIndices,
  linePath,
  monthKey,
  monthStart,
  niceMax,
  niceTicks,
  pivotSeries,
  planLines,
  previousRange,
  rangeBounds,
  shiftMonth,
  shortModel,
  startOfDay,
  stepPath,
  sumTokens,
  toDateInput,
  trend,
} from "./stats.ts";

test("rangeBounds presets", () => {
  const now = new Date(2026, 11, 7, 15, 30).getTime();
  assert.deepEqual(rangeBounds("today", now), { from: new Date(2026, 11, 7).getTime(), to: now });
  assert.deepEqual(rangeBounds("7d", now), { from: now - 7 * DAY, to: now });
  assert.deepEqual(rangeBounds("month", now), { from: new Date(2026, 11, 1).getTime(), to: now });
  assert.equal(rangeBounds("all", now).from, 0);
  assert.equal(rangeBounds("all", now, undefined, now - 3 * DAY).from, startOfDay(now - 3 * DAY));
  assert.deepEqual(rangeBounds("custom", now, { from: now - 2 * DAY, to: now + DAY }), { from: now - 2 * DAY, to: now });
  const bad = rangeBounds("custom", now, { from: now + 5, to: now });
  assert.ok(bad.from < bad.to);
});

test("previousRange has the same span", () => {
  assert.deepEqual(previousRange({ from: 100, to: 300 }), { from: -100, to: 100 });
});

test("trend", () => {
  assert.equal(trend(5, 0), null);
  assert.deepEqual(trend(112, 100), { text: "+12 %", dir: "up", change: 0.12 });
  assert.equal(trend(70, 100)?.text, "−30 %");
  assert.equal(trend(70, 100)?.dir, "down");
  assert.equal(trend(102, 100)?.dir, "flat");
  assert.equal(trend(400, 100)?.text, "×4");
});

test("token helpers", () => {
  assert.equal(cacheShare({ input: 10, cache_read: 30, cache_write: 0 }), 0.75);
  assert.equal(cacheShare({ input: 0, cache_read: 0, cache_write: 0 }), 0);
  const s = sumTokens([{ input: 1, output: 2, cache_read: 3, cache_write: 4, cost: 0.5 }, { input: 1, cost: 0.25 }]);
  assert.deepEqual(s, { input: 2, output: 2, cache_read: 3, cache_write: 4, cost: 0.75, total: 11 });
});

test("nice scales", () => {
  assert.equal(niceMax(0), 1);
  assert.equal(niceMax(7), 10);
  assert.equal(niceMax(180), 200);
  assert.equal(niceMax(0.23), 0.25);
  assert.deepEqual(niceTicks(100, 4), [0, 25, 50, 75, 100]);
  assert.deepEqual(niceTicks(30, 4), [0, 10, 20, 30]);
  const t = niceTicks(1234, 4);
  assert.ok(t[t.length - 1]! >= 1234);
});

test("bucketTimes aligns like the gateway", () => {
  const tz = 60 * 60_000;
  const times = bucketTimes(10 * DAY + 5 * HOUR, 13 * DAY, DAY, tz);
  assert.equal(times.length, 4);
  assert.equal(times[0], 10 * DAY - tz);
  assert.equal((times[1]! + tz) % DAY, 0);
  assert.deepEqual(bucketTimes(10, 5, DAY, 0), []);
});

test("pivotSeries fills gaps and orders providers", () => {
  const points = [
    { t: 0, provider: "a", total: 1 },
    { t: 2, provider: "b", total: 5 },
    { t: 2, provider: "a", total: 2 },
  ];
  const { providers, rows } = pivotSeries(points, [0, 1, 2], (p) => p.total);
  assert.deepEqual(providers, ["b", "a"]);
  assert.equal(rows.length, 3);
  assert.equal(rows[1]!.total, 0);
  assert.deepEqual(rows[2]!.values, { b: 5, a: 2 });
  assert.equal(rows[2]!.total, 7);
});

test("labelIndices", () => {
  assert.deepEqual(labelIndices(3, 5), [0, 1, 2]);
  assert.deepEqual(labelIndices(10, 3), [0, 4, 8]);
  assert.deepEqual(labelIndices(0, 3), []);
});

test("paths", () => {
  assert.equal(linePath([[0, 0], [10, 5.555]]), "M0,0L10,5.56");
  assert.equal(stepPath([[0, 10], [5, 4]], 9), "M0,10H5V4H9");
  assert.equal(stepPath([]), "");
  assert.equal(closeArea("M0,1L2,3", 0, 2, 10), "M0,1L2,3L2,10L0,10Z");
  assert.equal(bandPath([[0, 1], [2, 1]], [[0, 5], [2, 5]]), "M0,1L2,1L2,5L0,5Z");
});

test("countdown", () => {
  assert.equal(countdown(40_000), "40 s");
  assert.equal(countdown(12 * 60_000), "12 min");
  assert.equal(countdown(3 * HOUR + 5 * 60_000), "3:05 h");
  assert.equal(countdown(2 * DAY + 3 * HOUR, "T"), "2T 3h");
  assert.equal(countdown(-1), "0 s");
});

test("months", () => {
  const t = new Date(2026, 0, 15).getTime();
  assert.equal(monthKey(t), "2026-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(monthStart("2026-03"), new Date(2026, 2, 1).getTime());
});

test("heatGrid is Monday first with peak", () => {
  const g = heatGrid([
    { weekday: 0, hour: 3, total: 10, cost: 1, requests: 1 },
    { weekday: 1, hour: 9, total: 40, cost: 2, requests: 3 },
  ]);
  assert.equal(g.rows.length, 7);
  assert.equal(g.rows[0]!.weekday, 1);
  assert.equal(g.rows[6]!.weekday, 0);
  assert.equal(g.rows[0]!.cells[9]!.v, 1);
  assert.equal(g.rows[0]!.cells[0]!.v, 0);
  assert.equal(g.peak?.hour, 9);
  assert.equal(heatGrid([]).peak, null);
});

test("planLines groups equal thresholds", () => {
  const plans = [
    { plan_id: "plus", name: "Plus", threshold: 1, hits: 3, current: true },
    { plan_id: "biz", name: "Business", threshold: 1, hits: 3, current: false },
    { plan_id: "pro", name: "Pro", threshold: 6, hits: 0, current: false },
    { plan_id: "go", name: "Go", threshold: 0.5, hits: 9, current: false },
  ];
  const { lines, hidden } = planLines(plans, 2);
  assert.deepEqual(
    lines.map((l) => [l.name, l.current]),
    [
      ["Go", false],
      ["Plus / Business", true],
    ],
  );
  assert.deepEqual(hidden.map((p) => p.plan_id), ["pro"]);
});

test("misc", () => {
  assert.equal(shortModel("anthropic/claude-opus-4-5"), "opus-4-5");
  assert.equal(bucketAt(55, 100, 10), 5);
  assert.equal(bucketAt(150, 100, 10), 9);
  assert.equal(bucketAt(5, 100, 0), -1);
  const t = new Date(2026, 4, 3).getTime();
  assert.equal(toDateInput(t), "2026-05-03");
  assert.equal(fromDateInput("2026-05-03"), t);
  assert.equal(fromDateInput("2026-05-03", true), new Date(2026, 4, 4).getTime());
  assert.equal(fromDateInput("x"), null);
});
