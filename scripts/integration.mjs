#!/usr/bin/env node
// 集成测试：真实模型驱动的端到端链路（open → ask → act → assert → screenshot → close）。
// 场景一：本地静态页（node:http 起服务，不依赖外网）；场景二：https://example.com。
// 用法：
//   node scripts/integration.mjs                # 两个场景都跑
//   node scripts/integration.mjs --only local    # 只跑本地页（CI 默认）
//   node scripts/integration.mjs --headed        # 有头浏览器，便于人工看
// 结果落 _analysis/midscene/itest-<时间戳>.json；全部通过退出码 0。
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, '..');
const WORKSPACE = resolve(PLUGIN, '..', '..');
const RUNNER = join(PLUGIN, 'runner', 'bridge.mjs');
const DEFAULT_ENV_FILE = join(homedir(), '.dsh', 'secrets', 'midscene-model.env');
const OUT_DIR = join(WORKSPACE, '_analysis', 'midscene', 'itest');

const CLI = parseArgs(process.argv.slice(2));
const ENV_FILE = CLI.envFile || process.env.DSH_MIDSCENE_MODEL_ENV || DEFAULT_ENV_FILE;

const LOCAL_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>插件集成测试页</title></head>
<body>
  <h1>插件集成测试页</h1>
  <p id="hint">点击按钮后会出现结果</p>
  <button id="go">点我</button>
  <p id="result" hidden>已点击</p>
  <script>
    document.getElementById('go').addEventListener('click', () => {
      document.getElementById('result').hidden = false;
      document.getElementById('hint').textContent = '按钮已点击';
    });
  </script>
</body></html>`;

function parseArgs(argv) {
  const out = { only: 'all', headed: false, envFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--headed') out.headed = true;
    else if (a === '--only') out.only = argv[++i] || 'all';
    else if (a === '--env-file') out.envFile = argv[++i] || null;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/integration.mjs [--only local|remote|all] [--headed] [--env-file <path>]');
      process.exit(0);
    }
  }
  return out;
}

function loadModelEnv() {
  const fromFile = {};
  if (existsSync(ENV_FILE)) {
    for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m) fromFile[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const required = ['MIDSCENE_MODEL_BASE_URL', 'MIDSCENE_MODEL_API_KEY', 'MIDSCENE_MODEL_NAME', 'MIDSCENE_MODEL_FAMILY'];
  const merged = {};
  for (const key of required) {
    const v = process.env[key] || fromFile[key];
    if (!v) {
      throw new Error(`缺少 ${key}：请在 ${ENV_FILE} 配置 MIDSCENE_MODEL_* 四项（参考 README「配置模型」）`);
    }
    merged[key] = v;
  }
  if (fromFile.MIDSCENE_MODEL_TIMEOUT_MS) merged.MIDSCENE_MODEL_TIMEOUT_MS = fromFile.MIDSCENE_MODEL_TIMEOUT_MS;
  return merged;
}

class RunnerClient {
  constructor(env) {
    this.seq = 0;
    this.pending = new Map();
    this.child = spawn(process.execPath, [RUNNER], {
      cwd: WORKSPACE,
      env: { ...process.env, ...env, DSH_MIDSCENE_WORKSPACE: WORKSPACE },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const rl = createInterface({ input: this.child.stdout });
    rl.on('line', (line) => {
      const s = line.trim();
      if (!s) return;
      let res;
      try {
        res = JSON.parse(s);
      } catch {
        return;
      }
      const slot = this.pending.get(res.id);
      if (!slot) return;
      this.pending.delete(res.id);
      clearTimeout(slot.timer);
      if (res.ok) slot.resolve(res.result);
      else slot.reject(Object.assign(new Error(res.error?.message || 'runner error'), { dshClass: res.error?.class }));
    });
    this.child.on('exit', (code) => {
      for (const [id, slot] of this.pending) {
        this.pending.delete(id);
        clearTimeout(slot.timer);
        slot.reject(new Error(`runner 退出（code=${code}）`));
      }
    });
  }

  call(cmd, args = {}, timeoutMs = 180_000) {
    const id = ++this.seq;
    return new Promise((resolve2, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${cmd} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve2, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
    });
  }

  stop() {
    try {
      this.child.stdin.end();
    } catch {}
    setTimeout(() => {
      try {
        this.child.kill();
      } catch {}
    }, 1500).unref();
  }
}

async function startLocalServer() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(LOCAL_HTML);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/` };
}

function record(result, name, ok, ms, steps) {
  result.scenarios.push({ name, ok, ms, steps });
}

async function runLocal(client, result) {
  const { server, url } = await startLocalServer();
  const steps = [];
  const t0 = Date.now();
  try {
    const opened = await client.call('open', { url, headless: !CLI.headed });
    steps.push({ step: 'open', ok: true, title: opened.title });
    if (!/集成测试/.test(opened.title || '')) throw new Error(`open 标题不符：${opened.title}`);

    const asked = await client.call('ask', { prompt: '页面标题是什么？只回答标题文字' });
    steps.push({ step: 'ask', ok: true, answer: asked.answer });
    if (!/集成测试/.test(String(asked.answer || ''))) throw new Error(`ask 未拿到标题：${asked.answer}`);

    const acted = await client.call('act', { prompt: '点击「点我」按钮' });
    steps.push({ step: 'act', ok: true, summary: String(acted.summary || '').slice(0, 120) });

    // act 的“成功”来自模型自述，弱模型可能只描述不点击；本用例用 tap 做确定性点击再断言。
    const tapped = await client.call('tap', { prompt: '点我按钮' });
    steps.push({ step: 'tap', ok: true, summary: String(tapped.summary || '').slice(0, 120) });

    const asserted = await client.call('assert', {
      assertion: '页面中可见文字「已点击」',
      errorMsg: '点击后应出现「已点击」',
      retries: 1,
      intervalMs: 1500,
    });
    steps.push({ step: 'assert', ok: true, message: asserted.message });

    const shot = await client.call('screenshot', { outPath: '_analysis/midscene/itest/local-page.png' });
    steps.push({ step: 'screenshot', ok: true, file: shot.file });

    await client.call('close');
    record(result, 'local-static-page', true, Date.now() - t0, steps);
  } catch (err) {
    steps.push({ step: 'error', ok: false, error: String(err.message || err) });
    record(result, 'local-static-page', false, Date.now() - t0, steps);
    try {
      await client.call('close', {}, 15_000);
    } catch {}
  } finally {
    server.close();
  }
}

async function runRemote(client, result) {
  const steps = [];
  const t0 = Date.now();
  try {
    const opened = await client.call('open', { url: 'https://example.com', headless: !CLI.headed });
    steps.push({ step: 'open', ok: true, title: opened.title });
    if (!/Example Domain/i.test(opened.title || '')) throw new Error(`open 标题不符：${opened.title}`);

    // example.com 是极简纯文本页，模型 ask 可能返回空答案：ask 只记录，不作为失败判据
    const asked = await client.call('ask', { prompt: '这个页面是做什么用的？一句话回答' });
    steps.push({ step: 'ask', ok: true, answer: String(asked.answer || '').slice(0, 200) });

    await client.call('assert', {
      assertion: '页面是 example.com 的说明示例页面：含“Example Domain”或“示例域名/illustrative examples”等说明文字',
      errorMsg: '页面内容不像 example.com 的示例说明页',
    });
    steps.push({ step: 'assert', ok: true });

    await client.call('close');
    record(result, 'example-com', true, Date.now() - t0, steps);
  } catch (err) {
    steps.push({ step: 'error', ok: false, error: String(err.message || err) });
    record(result, 'example-com', false, Date.now() - t0, steps);
    try {
      await client.call('close', {}, 15_000);
    } catch {}
  }
}

async function main() {
  const env = loadModelEnv();
  mkdirSync(OUT_DIR, { recursive: true });
  const client = new RunnerClient(env);
  const result = { startedAt: new Date().toISOString(), envFile: ENV_FILE, scenarios: [] };

  try {
    if (CLI.only !== 'remote') await runLocal(client, result);
    if (CLI.only !== 'local') await runRemote(client, result);
  } finally {
    client.stop();
  }

  const file = join(OUT_DIR, `itest-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2));

  let failed = 0;
  for (const s of result.scenarios) {
    if (!s.ok) failed += 1;
    console.log(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}  ${(s.ms / 1000).toFixed(1)}s`);
    for (const step of s.steps) {
      const label = step.error ? `${step.step}: ${step.error}` : `${step.step}: ok`;
      console.log(`    - ${label}`);
    }
  }
  console.log(`结果：${file}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`集成测试失败：${err.message}`);
  process.exit(1);
});
