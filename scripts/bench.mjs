#!/usr/bin/env node
/**
 * 可靠性/性能基线：反复 open + screenshot，输出 ok 率与 p50/p95 耗时。
 * 用法：
 *   node scripts/bench.mjs                     # 默认 6 轮，file:// 夹具与 example.com 交替
 *   node scripts/bench.mjs --rounds 10
 *   node scripts/bench.mjs --only fixture      # 只跑本地夹具（无需模型与外网）
 * 退出码：0 = 全部成功；1 = 有失败（用于手工回归，不进 CI，避免外网抖动）。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(join(import.meta.dirname, '..'));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const rounds = Number(flag('rounds', '6')) || 6;
const only = flag('only', 'both');
const fixture = pathToFileURL(join(ROOT, 'fixtures', 'states.html')).href;
const external = 'https://example.com';
const urls = only === 'fixture' ? [fixture] : only === 'external' ? [external] : [fixture, external];

const bridge = spawn(process.execPath, [join(ROOT, 'runner', 'bridge.mjs')], {
  cwd: ROOT,
  env: { ...process.env, DSH_MIDSCENE_WORKSPACE: ROOT },
  stdio: ['pipe', 'pipe', 'inherit'],
});
let buffer = '';
const pending = new Map();
let nextId = 1;
bridge.stdout.setEncoding('utf8');
bridge.stdout.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    const resolveCall = pending.get(message.id);
    if (resolveCall) { pending.delete(message.id); resolveCall(message); }
  }
});
function call(cmd, payload = {}, timeoutMs = 180000) {
  const id = nextId;
  nextId += 1;
  return new Promise((resolveCall) => {
    pending.set(id, resolveCall);
    bridge.stdin.write(`${JSON.stringify({ id, cmd, args: payload })}\n`);
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        resolveCall({ ok: false, error: { class: 'TIMEOUT', message: `timeout ${cmd}` } });
      }
    }, timeoutMs);
  });
}

const samples = [];
try {
  for (let i = 0; i < rounds; i += 1) {
    const url = urls[i % urls.length];
    const openStart = Date.now();
    const open = await call('open', { url });
    const openMs = Date.now() - openStart;
    const shotStart = Date.now();
    const shot = await call('screenshot', {});
    const shotMs = Date.now() - shotStart;
    samples.push({
      round: i + 1,
      url: url === fixture ? 'fixture' : 'external',
      openMs: open.ok ? openMs : null,
      shotMs: shot.ok ? shotMs : null,
      ok: open.ok && shot.ok,
      error: open.error?.message?.slice(0, 160) || shot.error?.message?.slice(0, 160) || null,
    });
  }
} finally {
  await call('close', {}, 10000).catch(() => {});
  bridge.stdin.end();
  setTimeout(() => bridge.kill(), 800);
}

const pct = (list, q) => {
  if (list.length === 0) return '-';
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const okCount = samples.filter((s) => s.ok).length;
const opens = samples.filter((s) => s.ok).map((s) => s.openMs);
const shots = samples.filter((s) => s.ok).map((s) => s.shotMs);
const summary = {
  at: new Date().toISOString(),
  rounds,
  ok: `${okCount}/${samples.length}`,
  open: { p50: pct(opens, 0.5), p95: pct(opens, 0.95) },
  screenshot: { p50: pct(shots, 0.5), p95: pct(shots, 0.95) },
  samples,
};
mkdirSync(join(ROOT, '..', '..', '_analysis', 'midscene'), { recursive: true });
const outFile = join(ROOT, '..', '..', '_analysis', 'midscene', 'bench-latest.json');
writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`);

for (const s of samples) {
  console.log(
    `${String(s.round).padStart(2)} ${s.url.padEnd(8)} open=${String(s.openMs ?? 'ERR').padStart(5)}ms shot=${String(s.shotMs ?? 'ERR').padStart(5)}ms ${s.ok ? 'ok' : `FAIL ${s.error}`}`,
  );
}
console.log(`\nok ${summary.ok}  open p50/p95 = ${summary.open.p50}/${summary.open.p95}ms  screenshot p50/p95 = ${summary.screenshot.p50}/${summary.screenshot.p95}ms`);
console.log(`结果写入 ${outFile}`);
process.exit(okCount === samples.length ? 0 : 1);
