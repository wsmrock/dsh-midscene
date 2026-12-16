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

// 解析与聚合逻辑统一放在 lib/actions.mjs（runner 的 status/report 也用同一实现）。
import { emptyTool, parseActions, percentile, summarize } from '../lib/actions.mjs';
export { parseActions, percentile, summarize };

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
