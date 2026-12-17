#!/usr/bin/env node
// 站点级回归基线执行器：起一个 runner 常驻桥，按 baseline/sites.mjs 逐个站点跑门禁断言。
// 用法：node baseline/run.mjs [--headed] [--fail-fast]
// 退出码：0 全部通过；1 有门禁失败或执行错误。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sites } from './sites.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const WORKSPACE = resolve(PLUGIN_ROOT, '..', '..');
const RUNNER = join(PLUGIN_ROOT, 'runner', 'bridge.mjs');
const ENV_FILE = join(homedir(), '.dsh', 'secrets', 'midscene-model.env');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const OUT_DIR = join(WORKSPACE, '_analysis', 'midscene', 'baseline', stamp);

const args = process.argv.slice(2);
const headed = args.includes('--headed');
const failFast = args.includes('--fail-fast');

function loadEnv() {
  const env = { ...process.env };
  if (existsSync(ENV_FILE)) {
    for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2];
    }
  }
  return env;
}

function startRunner() {
  const child = spawn(process.execPath, [RUNNER], {
    cwd: WORKSPACE,
    env: loadEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(d));
  let seq = 0;
  let buf = '';
  const waiters = new Map();
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        waiters.get(msg.id)?.(msg);
        waiters.delete(msg.id);
      } catch {}
    }
  });
  const call = (cmd, cmdArgs = {}, budgetMs = 180000) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => rej(new Error(`${cmd} 超时`)), budgetMs);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        res(msg);
      });
      child.stdin.write(`${JSON.stringify({ id, cmd, args: { workspace: WORKSPACE, ...cmdArgs } })}\n`);
    });
  return { child, call };
}

const results = [];
const started = Date.now();
const { child, call } = startRunner();

try {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const site of sites) {
    const row = { site: site.name, url: site.url, checks: [], ok: true, error: null };
    const t0 = Date.now();
    const opened = await call('open', { url: site.url, headless: !headed });
    if (!opened.ok) {
      row.ok = false;
      row.error = opened.error?.message ?? 'open failed';
      results.push(row);
      console.log(`✗ ${site.name}: open 失败 ${row.error}`);
      if (failFast) break;
      continue;
    }
    const shot = join(OUT_DIR, `${site.name}.png`);
    await call('screenshot', { outPath: shot });
    for (const check of site.checks) {
      const t = Date.now();
      let item;
      if (check.type === 'assert') {
        const r = await call('assert', { prompt: check.prompt });
        item = { kind: 'assert', prompt: check.prompt, ok: r.ok === true, detail: r.error?.message ?? null };
      } else if (check.type === 'boolean') {
        const r = await call('boolean', { prompt: check.prompt });
        const value = r.ok ? r.result?.answer : null;
        item = { kind: 'boolean', prompt: check.prompt, ok: value === check.expect, value, expect: check.expect, detail: r.error?.message ?? null };
      } else {
        const r = await call('query', { demand: check.demand });
        item = { kind: 'query', prompt: check.demand, ok: r.ok === true, value: r.ok ? r.result?.answer : null, recordedOnly: true };
      }
      item.ms = Date.now() - t;
      row.checks.push(item);
      if (!item.ok && !item.recordedOnly) row.ok = false;
      const mark = item.recordedOnly ? '•' : item.ok ? '✓' : '✗';
      console.log(`${mark} ${site.name} ${item.kind}: ${item.prompt}（${item.ms}ms）${item.ok ? '' : ` → ${item.detail ?? item.value}`}`);
    }
    row.ms = Date.now() - t0;
    results.push(row);
    console.log(`${row.ok ? 'PASS' : 'FAIL'} ${site.name}（${row.ms}ms）`);
    if (!row.ok && failFast) break;
  }
} finally {
  try {
    await call('close', {}, 30000);
  } catch {}
  child.stdin.end();
  setTimeout(() => child.kill(), 500).unref();
}

const passed = results.filter((r) => r.ok).length;
const report = {
  generatedAt: new Date().toISOString(),
  totalMs: Date.now() - started,
  passed,
  failed: results.length - passed,
  results,
};
mkdirSync(OUT_DIR, { recursive: true });
const reportPath = join(OUT_DIR, 'baseline.json');
writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
console.log(`\n基线：${passed}/${results.length} 通过，报告 ${reportPath}`);
process.exit(passed === results.length ? 0 : 1);