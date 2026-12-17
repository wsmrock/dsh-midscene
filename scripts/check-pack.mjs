/**
 * 发布内容自检：`npm pack --dry-run --json` 取真实打包清单，对照清单校验。
 *
 * 用法：node scripts/check-pack.mjs
 * 退出码：0 = 通过；1 = 缺文件/空文件/夹带禁止项/清单为空。
 *
 * 为什么用 dry-run：npm 计算打包清单与实际 tarball 完全同源（files 白名单、
 * .npmignore、默认忽略规则都生效），且不需要临时目录与解包，CI 上更快更稳。
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REQUIRED_ENTRIES, forbiddenEntries, missingEntries, packPaths } from '../lib/packcheck.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

function packDryRun() {
  // Windows 的 .cmd 不能直接 spawn（EINVAL）；参数里没有空格/引号，直接交给 cmd.exe 拼接。
  const argv =
    process.platform === 'win32'
      ? [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm pack --dry-run --json']]
      : ['npm', ['pack', '--dry-run', '--json']];
  const r = spawnSync(argv[0], argv[1], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`npm pack --dry-run 失败：${r.stderr || r.stdout}`);
  const parsed = JSON.parse(r.stdout);
  const first = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
  return first;
}

function main() {
  const problems = [];
  const report = packDryRun();
  const files = report.files || [];
  const paths = packPaths(files);

  if (paths.length === 0) problems.push('打包清单为空（npm pack --dry-run 没返回文件）');
  if (report.version !== pkg.version) problems.push(`包版本 ${report.version} ≠ 仓库 ${pkg.version}`);

  for (const missing of missingEntries(paths)) problems.push(`缺少 ${missing}`);
  for (const extra of forbiddenEntries(paths)) problems.push(`夹带 ${extra}`);
  for (const f of files) {
    if (!f.isDirectory && f.size === 0) problems.push(`空文件 ${f.path}`);
  }

  if (problems.length === 0) {
    console.log(`pack check: OK（${paths.length} 个文件，版本 ${pkg.version}，清单条目 ${REQUIRED_ENTRIES.length}）`);
    return 0;
  }
  console.error('pack check FAILED:');
  for (const p of problems) console.error(` - ${p}`);
  return 1;
}

process.exitCode = main();