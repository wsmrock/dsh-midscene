#!/usr/bin/env node
// dsh-midscene CLI：把 runner/bridge.mjs 当常驻子进程用，单次会话内可连续下命令。
// 用法示例：
//   node scripts/midscene-cli.mjs status
//   node scripts/midscene-cli.mjs open --url https://ecloud.10086.cn/portal
//   node scripts/midscene-cli.mjs act --prompt "点击 控制台"
//   node scripts/midscene-cli.mjs shot --out _tmp/cli-shot.png
//   node scripts/midscene-cli.mjs close
//   node scripts/midscene-cli.mjs run --file _tmp/ops.json   # 同一会话连续执行多条命令
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNNER = resolve(HERE, '..', 'runner', 'bridge.mjs');
const CMD_MAP = {
  open: 'open', act: 'act', assert: 'assert', ask: 'ask', query: 'ask',
  shot: 'screenshot', screenshot: 'screenshot', tabs: 'tabs',
  record: 'record', login: 'login', 'login-code': 'login_code',
  status: 'status', report: 'report', close: 'close', ping: 'status',
  run: 'run',
};

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
    } else {
      const num = Number(next);
      out[key] = Number.isFinite(num) ? num : next;
      i += 1;
    }
  }
  return out;
}

function toArgs(cmd, f) {
  switch (cmd) {
    case 'open':
      return {
        url: f.url,
        headless: f.headed ? false : true,
        cdpEndpoint: f.cdp,
        storageStatePath: f.state,
        persistentProfile: f.profile,
      };
    case 'act':
      return { prompt: f.prompt, back: !!f.back, deepThink: !!f.think, deepLocate: !!f.locate, timeoutMs: f.timeout };
    case 'assert':
      return { assertion: f.assertion, message: f.message, image: f.image, timeoutMs: f.timeout };
    case 'ask':
      return { demand: f.demand };
    case 'screenshot':
      return { outPath: f.out, fullPage: !!f['full-page'] };
    case 'tabs':
      return { index: f.index };
    case 'record':
      return f.stop ? { stop: true } : { start: true, outDir: f.out };
    case 'login':
      return { main: f.main, ramUser: f['ram-user'], password: f.password, storageStatePath: f.state, headless: !f.headed };
    case 'login_code':
      return { code: f.code, storageStatePath: f.state };
    default:
      return {};
  }
}

const [cmdRaw, ...rest] = process.argv.slice(2);
const cmd = CMD_MAP[cmdRaw];
if (!cmd) {
  console.error(`未知子命令：${cmdRaw || '(空)'}\n可用：${Object.keys(CMD_MAP).join(' ')}`);
  process.exit(2);
}

const child = spawn(process.execPath, [RUNNER], { stdio: ['pipe', 'pipe', 'pipe'] });
let buffer = '';
const pending = new Map();

child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.error('[bridge] 非 JSON 输出:', line); continue; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve: done } = pending.get(msg.id);
      pending.delete(msg.id);
      done(msg);
    }
  }
});
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => process.stderr.write(`[runner] ${d}`));

function call(c, args) {
  const id = `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((done, fail) => {
    pending.set(id, { resolve: done });
    const timer = setTimeout(() => {
      pending.delete(id);
      fail(new Error(`超时：${c}`));
    }, 180000);
    child.once('error', (e) => { clearTimeout(timer); fail(e); });
    child.stdin.write(`${JSON.stringify({ id, cmd: c, args })}\n`);
  });
}

try {
  const flags = parseFlags(rest);
  if (cmd === 'run') {
    const file = flags.file || flags._;
    if (!file || file === true) throw new Error('用法：run --file <ops.json>');
    const ops = JSON.parse(await readFile(resolve(file), 'utf8'));
    if (!Array.isArray(ops)) throw new Error('ops.json 必须是 [{cmd,args}, ...] 数组');
    const results = [];
    for (const op of ops) {
      const name = CMD_MAP[op.cmd];
      if (!name) throw new Error(`未知子命令：${op.cmd}`);
      const result = await call(name, op.args || {});
      results.push({ cmd: op.cmd, ok: result.ok, summary: result.summary ?? null });
      process.stdout.write(`${JSON.stringify({ cmd: op.cmd, result }, null, 2)}\n`);
      if (result.ok === false && !op.continueOnError) {
        process.exitCode = 1;
        break;
      }
    }
    process.exitCode = process.exitCode ?? (results.every((r) => r.ok !== false) ? 0 : 1);
  } else {
    const result = await call(cmd, toArgs(cmd, flags));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok === false ? 1 : 0;
  }
} catch (err) {
  console.error(`[cli] ${err.message}`);
  process.exitCode = 1;
} finally {
  try { child.stdin.end(); } catch {}
  try { child.kill('SIGTERM'); } catch {}
  await new Promise((r) => setTimeout(r, 80)); // 让 stdout 刷完再退
  process.exit(process.exitCode ?? 0);
}
