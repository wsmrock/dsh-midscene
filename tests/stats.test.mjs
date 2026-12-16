import test from "node:test";
import assert from "node:assert/strict";
import { mergeRuns, parseActions, percentile, summarize } from "../scripts/stats.mjs";

const FIXTURE = [
  { tool: "ui_open", ok: true, durationMs: 100 },
  { tool: "ui_open", ok: true, durationMs: 300 },
  { tool: "ui_act", ok: false, durationMs: 5000, error: { class: "E_ACT_STUCK", message: "stuck" } },
  { tool: "ui_act", ok: true, durationMs: 7000 },
];

test("parseActions 跳过坏行", () => {
  const text = `${JSON.stringify(FIXTURE[0])}\n{broken\n\n${JSON.stringify(FIXTURE[1])}\n`;
  assert.equal(parseActions(text).length, 2);
});

test("percentile 返回排序后的分位值", () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
  assert.equal(percentile([], 50), 0);
});

test("summarize 汇总成功率、错误类与按工具统计", () => {
  const stats = summarize(FIXTURE);
  assert.equal(stats.calls, 4);
  assert.equal(stats.ok, 3);
  assert.equal(stats.okRate, 0.75);
  assert.deepEqual(stats.errorClasses, { E_ACT_STUCK: 1 });
  const act = stats.tools.find((row) => row.tool === "ui_act");
  assert.equal(act.calls, 2);
  assert.equal(act.fail, 1);
  assert.deepEqual(act.latencies, [5000, 7000]);
});

test("mergeRuns 跨轮合并延迟与错误", () => {
  const a = summarize(FIXTURE.slice(0, 2));
  const b = summarize(FIXTURE.slice(2));
  const merged = mergeRuns([{ ...a }, { ...b }]);
  assert.equal(merged.calls, 4);
  assert.equal(merged.ok, 3);
  assert.equal(merged.errorClasses.E_ACT_STUCK, 1);
  const open = merged.tools.find((row) => row.tool === "ui_open");
  assert.deepEqual(open.latencies, [100, 300]);
});