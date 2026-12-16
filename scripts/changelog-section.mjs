#!/usr/bin/env node
// 从 CHANGELOG.md 抽取指定版本的段落，供 release.yml 生成 GitHub Release 说明。
// 用法：node scripts/changelog-section.mjs v0.3.2
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const tag = (process.argv[2] || '').trim();
if (!tag) {
  console.error('用法：node scripts/changelog-section.mjs <tag>');
  process.exit(1);
}
const version = tag.replace(/^v/, '');
const text = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const lines = text.split(/\r?\n/);
const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
if (start === -1) {
  // 手动打的 tag 可能没有 CHANGELOG 段落：给出可用的兜底说明，而不是让 Release 失败。
  console.error(`[warn] CHANGELOG.md 里没有 ${version} 的段落，使用兜底说明`);
  const prev = (() => {
    try {
      const list = execSync('git tag --list --sort=-v:refname', { encoding: 'utf8' }).trim().split('\n');
      return list.find((item) => item !== tag) ?? '';
    } catch {
      return '';
    }
  })();
  process.stdout.write([
    '## 说明',
    '',
    `本版本（\`${tag}\`）不是由 \`scripts/release.mjs\` 生成的，CHANGELOG.md 中没有对应段落。`,
    '',
    prev ? `变更范围：https://github.com/wsmrock/dsh-midscene/compare/${prev}...${tag}` : '',
    '',
  ].join('\n'));
  process.exit(0);
}
const body = [];
for (let i = start + 1; i < lines.length; i += 1) {
  if (lines[i].startsWith('## [')) break;
  body.push(lines[i]);
}
process.stdout.write(`${body.join('\n').trim()}\n`);
