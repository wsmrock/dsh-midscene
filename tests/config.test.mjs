import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configValue, patternList } from '../index.js';

test('configValue：volatile 引用取 .get()，普通值原样返回', () => {
  assert.equal(configValue({ get: () => 'from-ref' }), 'from-ref');
  assert.equal(configValue('plain'), 'plain');
  assert.equal(configValue(undefined), undefined);
});

test('patternList：空数组回退默认红线，字符串源码转 RegExp', () => {
  const list = patternList([]);
  assert.ok(list.length > 0);
  assert.ok(list.every((re) => re instanceof RegExp));

  const custom = patternList(['/refund']);
  assert.equal(custom.length, 1);
  assert.equal(custom[0].test('/refund/apply'), true);
  assert.equal(custom[0].test('/modelSquare'), false);
});

test('patternList：已编译的 RegExp 原样保留', () => {
  const re = /\/pay/;
  const list = patternList([re]);
  assert.equal(list[0], re);
});