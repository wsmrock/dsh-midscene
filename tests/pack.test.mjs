import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REQUIRED_ENTRIES,
  FORBIDDEN_PREFIXES,
  missingEntries,
  forbiddenEntries,
  packPaths,
} from '../lib/packcheck.mjs';

test('missingEntries 能抓出 0.6.5 那次漏掉 fixtures 的问题', () => {
  const files = REQUIRED_ENTRIES.map((p) => `package/${p}`).filter((p) => !p.includes('fixtures/'));
  const missing = missingEntries(files);
  assert.equal(missing.length, 4);
  assert.deepEqual(
    missing.sort(),
    ['fixtures/form.html', 'fixtures/states.html', 'fixtures/table.html', 'fixtures/tabs.html'],
  );
});

test('missingEntries 对完整清单返回空', () => {
  assert.deepEqual(missingEntries(REQUIRED_ENTRIES.map((p) => `package/${p}`)), []);
});

test('forbiddenEntries 抓 node_modules / _tmp / .git', () => {
  const files = ['package/index.js', 'package/node_modules/x/index.js', 'package/_tmp/a.log', 'package/.git/config'];
  assert.equal(forbiddenEntries(files).length, 3);
  assert.equal(forbiddenEntries(['package/index.js']).length, 0);
  assert.deepEqual(FORBIDDEN_PREFIXES, ['node_modules/', 'runner/node_modules/', '_tmp/', '.git/']);
});

test('packPaths 过滤目录并把 package/ 前缀去掉', () => {
  const files = [
    { path: 'package/fixtures/', isDirectory: true },
    { path: 'package/fixtures/form.html', isDirectory: false },
    { path: 'package\\index.js', isDirectory: false },
  ];
  assert.deepEqual(packPaths(files), ['fixtures/form.html', 'index.js']);
});