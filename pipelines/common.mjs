// 公共工具：与 runner 桥进程通信（stdin/stdout JSON Lines），供 pipelines 复用。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_DIR = resolve(HERE, '..');
export const WORKSPACE = resolve(PLUGIN_DIR, '..', '..');
export const RUNNER = join(PLUGIN_DIR, 'runner', 'bridge.mjs');
export const requireFromRunner = createRequire(pathToFileURL(join(PLUGIN_DIR, 'runner', 'package.json')));

/** argv → { key: value }，支持 --k=v 与 --k v 两种写法；布尔 flag 取值 "true"。 */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) { out[token.slice(2, eq)] = token.slice(eq + 1); continue; }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i += 1; } else out[key] = 'true';
  }
  return out;
}

export function readJson(path) { return JSON.parse(readFileSync(path, 'utf8')); }

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2), 'utf8');
  return path;
}

/** 起一个 bridge 子进程；返回 call/close。 */
export function spawnBridge(options = {}) {
  const child = spawn(process.execPath, [RUNNER], {
    cwd: options.cwd || WORKSPACE,
    env: { ...process.env, ...(options.env || {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let nextId = 0;
  let stderr = '';
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    msg.ok ? entry.resolve(msg.result) : entry.reject(Object.assign(new Error(msg.error?.message || 'bridge error'), { class: msg.error?.class, data: msg.error?.data }));
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.on('exit', () => {
    for (const [, entry] of pending) entry.reject(new Error('bridge 进程已退出' + (stderr ? `: ${stderr.slice(-500)}` : '')));
    pending.clear();
  });
  function call(cmd, args = {}, timeoutMs = 120000) {
    nextId += 1;
    const id = nextId;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`bridge 调用超时: ${cmd}`)); }, timeoutMs);
      pending.set(id, { resolve: (v) => { clearTimeout(timer); resolvePromise(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      child.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
    });
  }
  function close() {
    child.stdin.end();
    try { child.kill(); } catch {}
  }
  return { call, close, get stderr() { return stderr; } };
}

/** 若给了 env 文件，读成 KEY=VALUE 映射（兼容 export 前缀与引号）。 */
export function loadEnvFile(path) {
  if (!path || !existsSync(path)) return {};
  const env = {};
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.startsWith('export ') ? line.slice(7) : line;
    const eq = body.indexOf('=');
    if (eq < 0) continue;
    const key = body.slice(0, eq).trim();
    let value = body.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[key] = value;
  }
  return env;
}

export function defaultEnvFile() {
  return join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'secrets', 'midscene-model.env');
}

export function fail(message, code = 1) {
  console.error(`[pipeline] ${message}`);
  process.exit(code);
}