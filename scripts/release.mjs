#!/usr/bin/env node
// 手动发布脚本（方案 A）：bump 版本 → 从 Conventional Commits 生成 CHANGELOG → 提交 tag 推送。
// 用法：node scripts/release.mjs [--patch|--minor|--major|--version X.Y.Z] [--prerelease] [--dry-run] [--no-push]
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const noPush = args.includes('--no-push');
const prerelease = args.includes('--prerelease');
const explicit = args.includes('--version') ? args[args.indexOf('--version') + 1] : null;
const bump = explicit ? 'explicit' : args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch';

const run = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const pkgPath = new URL('../package.json', import.meta.url);
const changelogPath = new URL('../CHANGELOG.md', import.meta.url);

if (run('git status --porcelain')) {
  console.error('工作区不干净，先提交或 stash。');
  process.exit(1);
}
const branch = run('git rev-parse --abbrev-ref HEAD');
if (branch !== 'main') console.warn(`提示：当前分支是 ${branch}，通常应从 main 发布。`);

let lastTag = '';
try {
  lastTag = run('git describe --tags --abbrev=0');
} catch {
  lastTag = '';
}
const range = lastTag ? `${lastTag}..HEAD` : 'HEAD';
const subjects = run(`git log --no-merges --format=%s ${range}`).split('\n').filter(Boolean);

const groups = { feat: [], fix: [], docs: [], perf: [], refactor: [], chore: [], other: [] };
for (const subject of subjects) {
  const match = subject.match(/^(\w+)(\([^)]*\))?!?:\s*(.+)$/);
  const type = match ? match[1] : 'other';
  const bucket = Object.hasOwn(groups, type) ? type : 'other';
  groups[bucket].push(`- ${subject}`);
}

const version = (() => {
  const [major, minor, patchVersion] = run('node -p "require(\'./package.json\').version"').split('.').map(Number);
  if (bump === 'explicit') return explicit.replace(/^v/, '');
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patchVersion + 1}`;
})();
const tagName = `v${version}${prerelease ? '-rc.1' : ''}`;

const label = { feat: '### 新增', fix: '### 修复', docs: '### 文档', perf: '### 性能', refactor: '### 重构', chore: '### 杂项', other: '### 其他' };
const sections = Object.entries(groups)
  .filter(([, items]) => items.length > 0)
  .map(([type, items]) => `${label[type]}\n\n${items.join('\n')}`)
  .join('\n\n');

const changelog = readFileSync(changelogPath, 'utf8');
const date = new Date().toISOString().slice(0, 10);
const entry = `## [${version}] - ${date}\n\n${sections}\n\n`;
const updated = changelog.includes('## [Unreleased]')
  ? changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n${entry}`)
  : changelog.replace(/(#[^\n]*\n\n[^\n]*\n\n)/, `$1${entry}`);

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.version = version;

console.log(`发布计划：${tagName}${prerelease ? '（pre-release）' : ''}`);
console.log(`变更条数：${subjects.length}（feat ${groups.feat.length} / fix ${groups.fix.length} / 其他 ${subjects.length - groups.feat.length - groups.fix.length}）`);
if (groups.feat.length === 0 && groups.fix.length === 0) {
  console.warn('警告：本次没有 feat/fix 提交。按 CONTRIBUTING.md，纯文档/杂项/重构不应发版，除非确有发布理由。');
}
if (dryRun) {
  console.log('--- CHANGELOG 新增段落 ---');
  console.log(entry);
  process.exit(0);
}
writeFileSync(changelogPath, updated);
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
run('git add CHANGELOG.md package.json');
run(`git commit -q -m "chore(release): ${tagName}"`);
run(`git tag ${tagName}`);
console.log(`已提交并打 tag：${tagName}`);
if (noPush) {
  console.log('已跳过推送；确认后执行：git push origin main --tags');
} else {
  run('git push origin main --tags');
  console.log('已推送；Release workflow 会自动创建 Release。');
}
