// RunnerBridge.useWorkspace：会话工作区只允许在 runner 未启动时切换，防止证据写错目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { RunnerBridge, sessionWorkspace } from '../index.js';

function make() {
  return new RunnerBridge({ runnerPath: 'runner/bridge.mjs', workspace: 'D:/ws-a', envFile: 'env' });
}

test('同值重设是 no-op', () => {
  const b = make();
  b.useWorkspace('D:/ws-a');
  assert.equal(b.workspace, resolve('D:/ws-a'));
});

test('未启动 runner 时可切换工作区', () => {
  const b = make();
  b.useWorkspace('D:/ws-b');
  assert.equal(b.workspace, resolve('D:/ws-b'));
});

test('空值忽略', () => {
  const b = make();
  b.useWorkspace('');
  b.useWorkspace(null);
  assert.equal(b.workspace, resolve('D:/ws-a'));
});

test('runner 已启动后换工作区报 E_WORKSPACE_MISMATCH', () => {
  const b = make();
  b.child = { fake: true };
  assert.throws(() => b.useWorkspace('D:/ws-b'), (err) => err.dshClass === 'E_WORKSPACE_MISMATCH');
  assert.equal(b.workspace, resolve('D:/ws-a'));
});

test('sessionWorkspace 取 header.cwd；缺省返回 null', () => {
  const abs = process.platform === 'win32' ? 'D:/proj' : '/proj';
  assert.equal(sessionWorkspace({ header: { cwd: abs } }), abs);
  assert.equal(sessionWorkspace({ header: { cwd: 'relative/path' } }), null);
  assert.equal(sessionWorkspace({ header: {} }), null);
  assert.equal(sessionWorkspace(undefined), null);
});
