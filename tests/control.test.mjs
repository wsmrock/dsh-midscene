import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { isControlTool, withinRoot } from '../index.js';

test('ui_close / ui_status 属于控制类工具，跨工作区不应被门禁拦住', () => {
  assert.equal(isControlTool('ui_close'), true);
  assert.equal(isControlTool('ui_status'), true);
  assert.equal(isControlTool('ui_act'), false);
  assert.equal(isControlTool('exec_ps'), false);
});

test('withinRoot 只接受工作区内路径', () => {
  const root = resolve('C:/ws');
  assert.equal(withinRoot(root, resolve('C:/ws/_tmp/a.png')), true);
  assert.equal(withinRoot(root, resolve('C:/ws')), true);
  assert.equal(withinRoot(root, resolve('C:/other/b.png')), false);
  assert.equal(withinRoot(root, resolve('C:/ws/../escape.png')), false);
  assert.equal(withinRoot(root, ''), false);
  assert.equal(withinRoot('', resolve('C:/ws/a')), false);
});
