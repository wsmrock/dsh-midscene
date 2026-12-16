// patternList：配置里的字符串正则 → RegExp；空数组回落默认红线。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { patternList } from '../index.js';

test('空配置回落默认红线（至少拦住下单/支付）', () => {
  const rules = patternList([]);
  assert.ok(rules.length >= 4);
  assert.ok(rules.some((rule) => rule.test('https://ecloud.10086.cn/order/confirm')));
  assert.ok(rules.some((rule) => rule.test('https://ecloud.10086.cn/pay')));
});

test('非数组配置同样回落默认', () => {
  const rules = patternList(undefined);
  assert.ok(rules.some((rule) => rule.test('https://ecloud.10086.cn/refund')));
});

test('字符串配置转成 RegExp，RegExp 原样透传', () => {
  const compiled = patternList(['/danger', /\/pay2/]);
  assert.equal(compiled.length, 2);
  assert.ok(compiled[0] instanceof RegExp);
  assert.ok(compiled[0].test('https://x/danger'));
  assert.ok(compiled[1].test('https://x/pay2'));
});

test('自定义规则覆盖默认（不再拦 /order）', () => {
  const compiled = patternList(['/pause']);
  assert.equal(compiled.some((rule) => rule.test('https://x/order')), false);
  assert.ok(compiled[0].test('https://x/pause'));
});