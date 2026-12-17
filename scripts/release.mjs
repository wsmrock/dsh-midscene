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
const skipBaseline = args.includes('--skip-baseline') || dryRun;

const run = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const pkgPath = new URL('../package.json', import.meta.url);
const changelogPath = new URL('../CHANGELOG.md', import.meta.url);

if (run('git status --porcelain')) {
  console.error('工作区不干净，先提交或 stash。');
  process.exit(1);
}
const branch = run('git rev-parse --abbrev-ref HEAD');
if (branch !== 'main') console.warn(`提示：当前分支是 ${branch}，通常应从 main 发布。`);

// 站点级回归基线：门禁失败直接中止发布（--skip-baseline 仅供离线调试）
if (!skipBaseline) {
  console.log('跑站点级回归基线（3 个参照站点，约 30s）…');
  try {
    console.log(run('node baseline/run.mjs'));
  } catch (err) {
    console.error('基线门禁失败，发布中止。修复后用 --skip-baseline 仅供离线调试。');
    console.error(String(err.stdout || err.message).slice(-2000));
    process.exit(1);
  }
}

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
// 手工维护的 Unreleased 优先：有内容就直接搬进新版本段，避免和自动生成的行重复。
const unreleased = changelog.match(/## \[Unreleased\]\n\n([\s\S]*?)(?=\n## \[)/);
const manual = unreleased ? unreleased[1].trim() : '';
const body = manual || sections;
const entry = `## [${version}] - ${date}\n\n${body}\n\n`;
const updated = manual
  ? changelog.replace(/## \[Unreleased\]\n\n[\s\S]*?(?=\n## \[)/, `## [Unreleased]\n\n## [${version}] - ${date}\n\n${body}\n`)
  : changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n${entry}`);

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
console.log(`已提交：${tagName}`);
if (noPush) {
  run(`git tag ${tagName}`);
  console.log(`已打本地 tag；确认后执行：git push origin main && git push origin ${tagName}`);
  process.exit(0);
}
// main 受分支保护时不能直推：走 release/* 分支 + PR + squash 合并，再把 tag 打在合并提交上。
let protectedMain = false;
try {
  run('gh api repos/{owner}/{repo}/branches/main/protection');
  protectedMain = true;
} catch {
  protectedMain = false;
}
if (protectedMain) {
  const branchName = `release/${tagName}`;
  console.log('main 受保护：创建 release 分支并开 PR…');
  run(`git switch -c ${branchName}`);
  run(`git push -u origin ${branchName}`);
  run(`gh pr create --title "chore(release): ${tagName}" --body "自动发布 ${tagName}（版本号与 CHANGELOG 由 scripts/release.mjs 生成）"`);
  // 刚建的 PR 可能还没挂上检查：先等状态出现，再等全部通过。
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const readChecks = () => {
    try { return JSON.parse(run(`gh pr view ${branchName} --json statusCheckRollup`)).statusCheckRollup ?? []; }
    catch { return []; }
  };
  let checks = [];
  for (let attempt = 0; attempt < 120 && checks.length === 0; attempt += 1) { sleep(3000); checks = readChecks(); }
  if (checks.length === 0) throw new Error('PR 检查在 6 分钟内没有出现，请手动检查 Actions。');
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const pending = checks.filter((c) => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(String(c.conclusion)));
    if (pending.length === 0) break;
    const failed = pending.filter((c) => ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(String(c.conclusion)));
    if (failed.length > 0) throw new Error(`PR 检查失败：${failed.map((c) => c.name).join(', ')}`);
    sleep(5000);
    checks = readChecks();
  }
  run('gh pr merge --squash --delete-branch');
  run('git switch main');
  // squash 合并后本地 main 与 origin/main 分叉（本地还留着 chore(release) 提交），
  // --ff-only 会失败；把本地 main 对齐到远端即可（版本提交已在 PR 里合并）。
  run('git fetch origin main');
  run('git checkout -B main origin/main');
  run(`git tag ${tagName}`);
  run(`git push origin ${tagName}`);
  console.log(`已合并并推送 tag；Release workflow 会自动创建 Release。`);
} else {
  run(`git tag ${tagName}`);
  run('git push origin main --tags');
  console.log('已推送；Release workflow 会自动创建 Release。');
}
