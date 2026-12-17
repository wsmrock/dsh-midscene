import { test } from 'node:test';
import assert from 'node:assert/strict';

import { blockedUrlReason, childEnvFor, isPrivateHost, toStringList } from '../index.js';
import { checkCommand } from '../lib/policy.mjs';

test('isPrivateHost 识别本机与私网段', () => {
  for (const h of ['localhost', 'app.localhost', '127.0.0.1', '10.1.2.3', '192.168.31.7', '172.16.0.1', '172.31.255.255', '169.254.1.1', '::1', '[::1]', '0.0.0.0']) {
    assert.equal(isPrivateHost(h), true, h);
  }
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', 'moma.cmecloud.cn']) {
    assert.equal(isPrivateHost(h), false, h);
  }
});

test('blockedUrlReason 默认拒绝私网，allowPrivate 才放行', () => {
  assert.match(blockedUrlReason('http://127.0.0.1:8080/x', []), /私网地址/);
  assert.equal(blockedUrlReason('http://127.0.0.1:8080/x', [], { allowPrivate: true }), null);
  // 红线规则不受 allowPrivate 影响
  assert.match(blockedUrlReason('https://ecloud.10086.cn/order/x', [/\/order/], { allowPrivate: true }), /只读红线/);
  assert.equal(blockedUrlReason('file:///C:/x', []), 'E_BLOCKED_URL: 仅允许 http(s) 地址（file:///C:/x）');
  assert.equal(blockedUrlReason('', []), null);
});

test('toStringList 兼容数组与逗号分隔字符串', () => {
  assert.deepEqual(toStringList([' a.com ', ''], ), ['a.com']);
  assert.deepEqual(toStringList('a.com, b.com'), ['a.com', 'b.com']);
  assert.deepEqual(toStringList(null), []);
});

test('exec_ps 的 rg 只能搜工作区相对路径', () => {
  assert.equal(checkCommand('rg TODO src/'), null);
  assert.equal(checkCommand('rg TODO .'), null);
  assert.match(checkCommand('rg TODO C:\\Users\\x').message, /工作区内的相对路径/);
  assert.match(checkCommand('rg TODO /etc/passwd').message, /工作区内的相对路径/);
});

test('childEnvFor 只透传白名单，不泄露宿主凭据', () => {
  process.env.DSH_TEST_SECRET_TOKEN = 'top-secret';
  process.env.MIDSCENE_MODEL_NAME = 'demo-model';
  try {
    const env = childEnvFor('D:\\ws', ['ecloud.10086.cn']);
    assert.equal(env.DSH_TEST_SECRET_TOKEN, undefined);
    assert.equal(env.MIDSCENE_MODEL_NAME, 'demo-model');
    assert.equal(env.DSH_MIDSCENE_WORKSPACE, 'D:\\ws');
    assert.equal(env.MIDSCENE_UPLOAD_HOSTS, 'ecloud.10086.cn');
    assert.ok(typeof env.PATH === 'string' && env.PATH.length > 0);
    assert.equal(childEnvFor('D:\\ws').MIDSCENE_UPLOAD_HOSTS, undefined);
  } finally {
    delete process.env.DSH_TEST_SECRET_TOKEN;
    delete process.env.MIDSCENE_MODEL_NAME;
  }
});