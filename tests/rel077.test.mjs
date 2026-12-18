import test from 'node:test';
import assert from 'node:assert/strict';

import { postBlockedReason } from '../lib/policy.mjs';
import { inputSummary } from '../lib/actions.mjs';

const RULES = ['/order', '/pay', '/refund'];

test('R10：大小写与百分号编码归一后仍能命中红线', () => {
  assert.match(postBlockedReason('https://ecloud.10086.cn/ORDER/confirm', RULES), /阻断/);
  assert.match(postBlockedReason('https://ecloud.10086.cn/%70ay/checkout', RULES), /阻断/);
  assert.match(postBlockedReason('https://ecloud.10086.cn/P%41Y/x', RULES), /阻断/);
  assert.equal(postBlockedReason('https://ecloud.10086.cn/product?q=order', RULES), null);
  assert.equal(postBlockedReason('https://ecloud.10086.cn/reorder', RULES), null);
});

test('R10：无法解析的地址不崩，按原文匹配', () => {
  assert.match(postBlockedReason('about:blank#/pay', RULES), /阻断/);
  assert.equal(postBlockedReason('about:blank', RULES), null);
});

test('R16：输入摘要只报长度，永不回显值', () => {
  const secret = 'S3cr3t-P@ssw0rd-20261218';
  const plain = inputSummary({ prompt: '在搜索框输入关键词', value: '云主机 ECS' });
  assert.equal(plain, '已输入 7 个字符（值不回显）');
  assert.ok(!plain.includes('云主机'));
  const masked = inputSummary({ prompt: '输入登录密码', value: secret });
  assert.ok(!masked.includes(secret.slice(0, 4)));
  assert.match(masked, /不回显/);
});