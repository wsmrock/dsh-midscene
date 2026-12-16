import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCredentials, missingCreds } from '../lib/creds.mjs';

const SAMPLE = [
  '移动云 RAM 测试账号',
  '主账号名称：demo-main',
  '用户登录名称：demo-ram',
  '登录密码：P@ssw0rd-123',
].join('\n');

test('parseCredentials 解析三段凭据（兼容全角冒号）', () => {
  const c = parseCredentials(SAMPLE);
  assert.equal(c.main, 'demo-main');
  assert.equal(c.ramUser, 'demo-ram');
  assert.equal(c.password, 'P@ssw0rd-123');
  assert.deepEqual(missingCreds(c), []);
});

test('parseCredentials 对缺失/空文本返回 null 而不是抛错', () => {
  const c = parseCredentials('主账号名称:csb_only');
  assert.equal(c.main, 'csb_only');
  assert.equal(c.ramUser, null);
  assert.equal(c.password, null);
  assert.deepEqual(missingCreds(c), ['ramUser', 'password']);
  assert.deepEqual(missingCreds(parseCredentials('')), ['main', 'ramUser', 'password']);
});