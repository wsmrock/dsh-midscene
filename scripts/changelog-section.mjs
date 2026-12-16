#!/usr/bin/env node
// 从 CHANGELOG.md 抽取指定版本的段落，供 release.yml 生成 GitHub Release 说明。
// 用法：node scripts/changelog-section.mjs v0.3.2
import { readFileSync } from 'node:fs';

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
  console.error(`CHANGELOG.md 里没有 ${version} 的段落`);
  process.exit(1);
}
const body = [];
for (let i = start + 1; i < lines.length; i += 1) {
  if (lines[i].startsWith('## [')) break;
  body.push(lines[i]);
}
process.stdout.write(`${body.join('\n').trim()}\n`);
