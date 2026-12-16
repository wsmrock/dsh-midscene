#!/usr/bin/env node
// 运行指标：从 actions.jsonl 汇总每一轮的调用量、成功率、延迟分位与错误分布。
// 用法：
//   node scripts/stats.mjs                      # 汇总工作区 _tmp/midscene_run 下全部 run
//   node scripts/stats.mjs --dir <runDir>       # 只汇总某一轮
//   node scripts/stats.mjs --json               # 机器可读输出
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RUNS_ROOT = resolve(HERE, '..', '..', '..', '_tmp', 'midscene_run');

/** 解析 actions.jsonl 文本，跳过坏行。 */
export function parseActions(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // 半截写入的行直接跳过
    }
  }
  return rows;
}

export function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function emptyTool(tool) {
  return { tool, calls: 0, ok: 0, fail: 0, latencies: [] };
}

/** 汇总一组 actions 记录（保留原始延迟数组，便于跨轮合并）。 */
export function summarize(rows) {
  const byToolMap = new Map();
  const errorClasses = {};
  const allLatencies = [];
  let ok = 0;
  for (const row of rows) {
    const tool = row.tool ?? 'unknown';
    const entry = byToolMap.get(tool) ?? emptyTool(tool);
    entry.calls += 1;
    if (row.ok) {
      entry.ok += 1;
      ok += 1;
    } else {
      entry.fail += 1;
      const cls = row.error?.class;
      if (cls) errorClasses[cls] = (errorClasses[cls] ?? 0) + 1;
    }
    const ms = Number.isFinite(row.latencyMs) ? row.latencyMs : row.durationMs;
    if (Number.isFinite(ms)) {
      entry.latencies.push(ms);
      allLatencies.push(ms);
    }
    byToolMap.set(tool, entry);
  }
  return {
    calls: rows.length,
    ok,
    fail: rows.length - ok,
    okRate: rows.length === 0 ? 0 : Math.round((ok / rows.length) * 1000) / 1000,
    p50ms: percentile(allLatencies, 50),
    p95ms: percentile(allLatencies, 95),
    errorClasses,
    tools: [...byToolMap.values()].sort((a, b) => b.calls - a.calls),
  };
}

/** 收集一个 runDir（或其下每个子目录）的 actions.jsonl。 */
export function collectRuns(root) {
  if (!existsSync(root)) return [];
  const runDirs = existsSync(join(root, 'actions.jsonl'))
    ? [root]
    : statSync(root).isDirectory()
      ? readdirSync(root)
          .map((name) => join(root, name))
          .filter((dir) => existsSync(join(dir, 'actions.jsonl')))
      : [];
  return runDirs.map((dir) => ({
    runId: dir.split(/[\\/]/).pop(),
    dir,
    ...summarize(parseActions(readFileSync(join(dir, 'actions.jsonl'), 'utf8'))),
  }));
}

export function mergeRuns(runs) {
  const byToolMap = new Map();
  const errorClasses = {};
  const latencies = [];
  let calls = 0;
  let ok = 0;
  for (const run of runs) {
    calls += run.calls;
    ok += run.ok;
    for (const [cls, count] of Object.entries(run.errorClasses)) errorClasses[cls] = (errorClasses[cls] ?? 0) + count;
    for (const row of run.tools) {
      const entry = byToolMap.get(row.tool) ?? emptyTool(row.tool);
      entry.calls += row.calls;
      entry.ok += row.ok;
      entry.fail += row.fail;
      entry.latencies.push(...row.latencies);
      byToolMap.set(row.tool, entry);
    }
    for (const row of run.tools) latencies.push(...row.latencies);
  }
  return {
    calls,
    ok,
    fail: calls - ok,
    okRate: calls === 0 ? 0 : Math.round((ok / calls) * 1000) / 1000,
    p50ms: percentile(latencies, 50),
    p95ms: percentile(latencies, 95),
    errorClasses,
    tools: [...byToolMap.values()].sort((a, b) => b.calls - a.calls),
  };
}

export function formatTable(stats, label = '') {
  const lines = [];
  if (label) lines.push(label);
  lines.push(`calls=${stats.calls}  okRate=${(stats.okRate * 100).toFixed(1)}%  p50=${stats.p50ms}ms  p95=${stats.p95ms}ms`);
  if (Object.keys(stats.errorClasses).length > 0) {
    lines.push(`errors: ${Object.entries(stats.errorClasses).map(([k, v]) => `${k}×${v}`).join(', ')}`);
  }
  lines.push('');
  lines.push('tool                 calls   ok  fail  p50     p95');
  for (const row of stats.tools) {
    const rate = row.calls === 0 ? 0 : row.ok / row.calls;
    lines.push(
      `${row.tool.padEnd(20)} ${String(row.calls).padStart(5)} ${String(row.ok).padStart(4)} ${String(row.fail).padStart(5)}  ${String(percentile(row.latencies, 50)).padStart(5)}ms ${String(percentile(row.latencies, 95)).padStart(5)}ms  ${(rate * 100).toFixed(0)}%`,
    );
  }
  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const dirIndex = args.indexOf('--dir');
  const root = dirIndex >= 0 ? resolve(args[dirIndex + 1]) : DEFAULT_RUNS_ROOT;
  const runs = collectRuns(root);
  if (runs.length === 0) {
    console.log(`没有找到 actions.jsonl：${root}`);
    return;
  }
  const merged = mergeRuns(runs);
  if (args.includes('--json')) {
    console.log(JSON.stringify({ root, runs: runs.length, ...merged }, null, 2));
    return;
  }
  console.log(formatTable(merged, `runs=${runs.length}  root=${root}`));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();
