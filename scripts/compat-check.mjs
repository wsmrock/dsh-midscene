#!/usr/bin/env node
/**
 * 插件侧静态兼容检查（无 DSH 依赖，CI 可跑）。
 * 校验：导出契约、工具面、配置键、locale/icon、engines、文档存在。
 * 真实 DSH 集成面需按 docs/compatibility.md §4 在会话里冒烟。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const pass = (name, ok, detail = '') => {
  if (ok) console.log(`PASS  ${name}`);
  else { console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); failures.push(name); }
};

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const index = readFileSync(join(ROOT, 'index.js'), 'utf8');
const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8');

// 1) 工具面：20 个 UI + 2 个执行
const UI_TOOLS = [
  'ui_open', 'ui_act', 'ui_assert', 'ui_query', 'ui_screenshot', 'ui_tabs', 'ui_close',
  'ui_record', 'ui_login', 'ui_login_code', 'ui_login_state', 'ui_status', 'ui_report', 'ui_pipeline',
  'ui_tap', 'ui_input', 'ui_upload', 'ui_boolean', 'ui_switch_tab', 'ui_probe', 'ui_network', 'ui_stats', 'ui_failures',
];
const EXEC_TOOLS = ['exec_ps', 'exec_http'];
const registered = new Set([...index.matchAll(/name:\s*'(ui_[a-z_]+|exec_[a-z_]+)'/g)].map((m) => m[1]));
for (const tool of [...UI_TOOLS, ...EXEC_TOOLS]) {
  pass(`tool registered: ${tool}`, registered.has(tool));
}
pass('tool surface = 25', registered.size === 25, `actual ${registered.size}`);

// 2) 导出契约
const exportsMap = pkg.exports ?? {};
for (const key of ['.', './client', './cordis.patch.yml', './icon']) {
  pass(`export: ${key}`, key in exportsMap);
}
pass('locale exports', Object.keys(exportsMap).some((k) => k === './locale/*.json' || k === './locale/zh.json'));

// 3) Config 字段（以 index.js 的 schema 为准）
const EXPECTED_KEYS = [
  'workspace', 'runnerPath', 'envFile', 'modelMode', 'dshProvider', 'dshModel',
  'customBaseUrl', 'customModel', 'customApiKey', 'customFamily', 'blockedUrlPatterns',
];
for (const key of EXPECTED_KEYS) {
  pass(`config field: ${key}`, new RegExp(`^\\s*${key}:`, 'm').test(index));
}

// 4) 元数据与文件
pass('engines.dsh', typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0);
pass('dsh.bundle.patch', pkg.dsh?.bundle?.patch === './cordis.patch.yml');
pass('icon', typeof pkg.icon === 'string' || (typeof pkg.icon?.path === 'string' && pkg.icon.path.length > 0));
for (const file of ['README.md', 'README.en.md', 'LICENSE', 'NOTICE', 'CHANGELOG.md', 'docs/compatibility.md', 'client.js', 'index.d.ts']) {
  pass(`file: ${file}`, existsSync(join(ROOT, file)));
}
for (const dir of ['locale', 'assets', 'lib', 'runner', 'pipelines', 'scripts', 'docs']) {
  pass(`dir: ${dir}`, existsSync(join(ROOT, dir)));
}
pass('locale zh/en', existsSync(join(ROOT, 'locale', 'zh.json')) && existsSync(join(ROOT, 'locale', 'en.json')));
const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
pass('version in CHANGELOG', changelog.includes(`## [${pkg.version}]`) || changelog.includes(`## ${pkg.version}`));

// 5) 汇总
if (failures.length > 0) {
  console.error(`\ncompat: ${failures.length} failure(s)`);
  process.exitCode = 1;
} else {
  console.log('\ncompat: OK（真实 DSH 集成面请按 docs/compatibility.md §4 冒烟）');
}
