import assert from 'node:assert/strict';
import test from 'node:test';
import { actNeedsReplan, actedSomething, buildContextHint } from '../runner/lib/act-heal.mjs';

test('直接抛错 → 需要重试', () => {
  assert.equal(actNeedsReplan(new Error('boom'), null), true);
});

test('结果声明了零动作 → 需要重试', () => {
  assert.equal(actNeedsReplan(null, { actions: [] }), true);
  assert.equal(actNeedsReplan(null, { tasks: [] }), true);
});

test('有动作或形状未知 → 不重试（避免把悬停/滚动误判为失败）', () => {
  assert.equal(actNeedsReplan(null, { actions: [{}] }), false);
  assert.equal(actNeedsReplan(null, { subType: 'tap' }), false);
  assert.equal(actNeedsReplan(null, null), false);
});

test('actedSomething 保守判断', () => {
  assert.equal(actedSomething({ actions: [1] }), true);
  assert.equal(actedSomething({ actions: [] }), false);
  assert.equal(actedSomething({}), false);
  assert.equal(actedSomething(null), false);
});

test('页面提示裁剪到 800 字并保留原始目标', () => {
  const hint = buildContextHint({ url: 'https://x/', text: 'a'.repeat(3000) }, '点击登录');
  assert.match(hint, /点击登录/);
  assert.match(hint, /https:\/\/x\//);
  assert.ok(hint.length <= 4000);
  assert.ok(hint.split('a').length - 1 <= 800);
});

test('无页面状态时原样返回 prompt', () => {
  assert.equal(buildContextHint({}, '点击登录'), '点击登录');
});
