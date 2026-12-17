// runner 入口路径解析 / 校验 / stderr 摘要的纯逻辑测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  checkRunnerFile,
  extensionProblem,
  firstErrorLine,
  resolveRunnerPath,
} from '../lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);

test('resolveRunnerPath：绝对保留、相对按工作区、空值回落默认', () => {
  assert.equal(resolveRunnerPath('D:\\a\\b.mjs', 'D:\\ws'), resolve('D:\\a\\b.mjs'));
  assert.equal(resolveRunnerPath('runner/bridge.mjs', 'D:\\ws'), resolve('D:\\ws', 'runner/bridge.mjs'));
  assert.equal(resolveRunnerPath('   ', 'D:\\ws', 'runner/bridge.mjs'), resolve('D:\\ws', 'runner/bridge.mjs'));
  assert.equal(resolveRunnerPath('', 'D:\\ws', ''), '');
});

test('extensionProblem：只收 .mjs/.js', () => {
  assert.equal(extensionProblem('x/bridge.mjs'), null);
  assert.equal(extensionProblem('x/bridge.JS'), null);
  assert.match(extensionProblem('x/bridge.txt'), /需为 \.mjs\/\.js/);
});

test('checkRunnerFile：存在且是文件才通过', () => {
  assert.equal(checkRunnerFile(SELF).ok, true);
  const missing = checkRunnerFile(join(HERE, 'no-such-runner.mjs'));
  assert.equal(missing.ok, false);
  assert.match(missing.message, /不存在/);
  const dir = checkRunnerFile(HERE);
  assert.equal(dir.ok, false);
  assert.match(dir.message, /不是文件/);

  const dir2 = mkdtempSync(join(tmpdir(), 'runner-path-'));
  const txt = join(dir2, 'bridge.txt');
  writeFileSync(txt, 'x');
  assert.match(checkRunnerFile(txt).message, /需为 \.mjs\/\.js/);
  const sub = join(dir2, 'sub');
  mkdirSync(sub);
  assert.match(checkRunnerFile(sub).message, /不是文件/);
});

test('firstErrorLine：优先 Error 行、退回 Node 退出码、空输入兜底', () => {
  const stack = [
    'node:internal/modules/cjs/loader:1503',
    '  throw err;',
    "Error: Cannot find module 'D:\\不存在\\bridge.mjs'",
    'Require stack:',
    '  code: \'MODULE_NOT_FOUND\'',
  ].join('\n');
  assert.equal(firstErrorLine(stack), "Error: Cannot find module 'D:\\不存在\\bridge.mjs'");
  assert.equal(firstErrorLine("code: 'MODULE_NOT_FOUND'\n}"), 'Node 退出码 MODULE_NOT_FOUND');
  assert.equal(firstErrorLine(''), '(无 stderr 输出)');
  assert.equal(firstErrorLine('plain text only').length > 0, true);
});