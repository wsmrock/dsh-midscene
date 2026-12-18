// 0.7.6：网络脱敏、act 错误分类、坏正则兜底、参数 schema 透传（评审 R17/R13/P1-11/H11）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileParameters, patternList } from '../index.js';
import { redactUrl } from '../lib/actions.mjs';
import { classifyActFailure } from '../runner/lib/act-heal.mjs';

test('redactUrl 脱敏敏感 query 参数、保留其他参数', () => {
  const masked = redactUrl('https://a.example/api?token=abc123&page=2&sig=deadbeef');
  assert.ok(!masked.includes('abc123'), masked);
  assert.ok(!masked.includes('deadbeef'), masked);
  assert.ok(masked.includes('page=2'), masked);
  assert.equal(redactUrl('https://a.example/plain?x=1'), 'https://a.example/plain?x=1');
});

test('classifyActFailure 三分支', () => {
  assert.equal(classifyActFailure(new Error('planning cycle limit exceeded')), 'E_ACT_STUCK');
  assert.equal(classifyActFailure(new Error('Planning failed: cycle limit')), 'E_ACT_STUCK');
  assert.equal(classifyActFailure(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })), 'E_ACT_TIMEOUT');
  assert.equal(classifyActFailure(new Error('timed out after 60000ms')), 'E_ACT_TIMEOUT');
  assert.equal(classifyActFailure(new Error('element not found')), 'E_ACT_FAILED');
});

test('patternList 跳过坏正则、保留好正则', () => {
  const list = patternList(['/order\\b', '([bad', '/pay']);
  assert.ok(list.some((re) => re.test('https://x/order/1')), list.map((re) => re.source).join('|'));
  assert.ok(list.some((re) => re.test('https://x/pay')), list.map((re) => re.source).join('|'));
  assert.ok(!list.some((re) => re.source.includes('[bad')), list.map((re) => re.source).join('|'));
});

test('patternList 全是坏正则时回退默认红线', () => {
  const list = patternList(['([bad', '*nope']);
  assert.equal(list.length, 4);
});

test('compileParameters 保留 items/enum/default/minimum', () => {
  const schema = compileParameters({
    tags: { type: 'array', description: '标签', items: { type: 'string', enum: ['a', 'b'] } },
    count: { type: 'number', description: '数量', default: 3, minimum: 1 },
  });
  assert.deepEqual(schema.properties.tags.items, { type: 'string', enum: ['a', 'b'] });
  assert.equal(schema.properties.count.default, 3);
  assert.equal(schema.properties.count.minimum, 1);
  assert.equal(schema.properties.tags.description, '标签');
});