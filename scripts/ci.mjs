#!/usr/bin/env node
// 本地 CI 等价验证：与 .github/workflows/ci.yml 的 test 任务逐项对齐（syntax → unit → manifest → workflow 静态检查）。
// 用法：npm run ci
// 说明：GitHub Actions 本体只能在 GitHub 上执行；本脚本保证“同样的检查在本机全绿”，
// 另外在装了 actionlint 时顺带校验 workflow 语法（没有就跳过并提示）。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const SYNTAX_FILES = ['index.js', 'client.js', 'lib/policy.mjs', 'lib/paths.mjs', 'lib/ledger.mjs', 'lib/creds.mjs', 'runner/lib/env.mjs', 'runner/bridge.mjs'];
const results = [];

function run(name, command, args, options = {}) {
  const started = Date.now();
  const res = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });
  const ok = res.status === 0;
  results.push({ name, ok, ms: Date.now() - started, detail: ok ? '' : (res.stderr || res.stdout || '').toString().trim().split('\n').slice(0, 8).join('\n') });
  return ok;
}

// 1) 语法检查（与 CI 的 Syntax check 步骤一致）
for (const file of SYNTAX_FILES) {
  run(`syntax ${file}`, process.execPath, ['--check', file]);
}

// 2) 单测（与 CI 的 Unit tests 步骤一致；显式列出文件，跨平台都稳）
{
  const testDir = join(ROOT, 'tests');
  const files = existsSync(testDir)
    ? readdirSync(testDir)
        .filter((f) => f.endsWith('.test.mjs'))
        .sort()
        .map((f) => join('tests', f))
    : [];
  if (files.length === 0) {
    results.push({ name: 'unit tests', ok: false, ms: 0, detail: 'tests/ 下没有 *.test.mjs' });
  } else {
    run('unit tests', process.execPath, ['--test', ...files]);
  }
}

// 3) 包清单（与 CI 的 Package manifest check 步骤一致）
{
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const problems = [];
  if (!pkg.dsh?.bundle?.patch) problems.push('缺少 dsh.bundle.patch');
  if (!pkg.exports?.['./cordis.patch.yml']) problems.push('缺少 cordis.patch.yml 导出');
  const required = ['index.js', 'client.js', 'index.d.ts', 'cordis.patch.yml', 'runner/bridge.mjs', 'runner/model-verify.mjs', 'runner/package.json', 'pipelines', 'scripts', 'lib', 'docs', 'locale', 'assets', 'README.md', 'README.en.md', 'fixtures'];
  const missing = required.filter((entry) => !pkg.files?.includes(entry));
  if (missing.length > 0) problems.push(`files 白名单缺少 ${missing.join(',')}`);
  if ((pkg.files ?? []).some((entry) => String(entry).includes('node_modules'))) problems.push('files 不应包含 node_modules');
  results.push({ name: 'package manifest', ok: problems.length === 0, ms: 0, detail: problems.join('；') });
}

// 4) workflow 静态检查 + 可选 actionlint
{
  const wf = join(ROOT, '.github', 'workflows', 'ci.yml');
  const problems = [];
  if (!existsSync(wf)) problems.push('缺少 .github/workflows/ci.yml');
  else {
    const text = readFileSync(wf, 'utf8');
    for (const needle of ['on:', 'jobs:', 'actions/checkout@', 'actions/setup-node@', 'node scripts/ci.mjs']) {
      if (!text.includes(needle)) problems.push(`workflow 缺 "${needle}"`);
    }
  }
  const probe = spawnSync('actionlint', ['-version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (probe.status === 0) {
    const lint = spawnSync('actionlint', [wf], { encoding: 'utf8', cwd: ROOT, shell: process.platform === 'win32' });
    if (lint.status !== 0) problems.push(`actionlint: ${(lint.stdout || lint.stderr || '').trim()}`);
    results.push({ name: 'workflow (actionlint)', ok: problems.length === 0, ms: 0, detail: problems.join('；') });
  } else {
    results.push({ name: 'workflow (静态)', ok: problems.length === 0, ms: 0, detail: problems.length ? problems.join('；') : '未装 actionlint，仅做关键字检查' });
  }
}

// 5) 发布内容自检（npm pack --dry-run 清单）
{
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-pack.mjs')], { encoding: 'utf8', cwd: ROOT });
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  results.push({ name: 'pack content', ok: r.status === 0, ms: 0, detail: out });
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ms ? `  ${r.ms}ms` : ''}${r.detail && !r.ok ? `\n      ${r.detail.replace(/\n/g, '\n      ')}` : ''}`);
}
const passed = results.length - failed;
console.log(`\n合计 ${passed}/${results.length} 通过`);
if (failed === 0) console.log('提示：CI 等价检查全绿；GitHub 上的首次真跑仍需有远端仓库后触发。');
process.exit(failed === 0 ? 0 : 1);
