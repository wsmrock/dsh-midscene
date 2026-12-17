// blockedUrlReason：http(s) 放行、红线命中拒绝、非法 scheme 拒绝（只读红线工具守卫层）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedUrlReason } from '../index.js';

const patterns = [/\/order\b/, /\/pay\b/];

test('http(s) 普通地址放行', () => {
  assert.equal(blockedUrlReason('https://ecloud.10086.cn/portal', patterns), null);
  // 2026-12-17 起默认拒绝本机/私网（SSRF 面），显式 allowPrivateHosts 才放行
  assert.match(blockedUrlReason('http://127.0.0.1:13465', patterns), /私网地址/);
  assert.equal(blockedUrlReason('http://127.0.0.1:13465', patterns, { allowPrivate: true }), null);
});

test('空地址不拦截（由工具自身处理）', () => {
  assert.equal(blockedUrlReason(null, patterns), null);
  assert.equal(blockedUrlReason('', patterns), null);
});

test('非 http(s) scheme 拒绝', () => {
  assert.match(blockedUrlReason('file:///C:/secret.txt', patterns), /^E_BLOCKED_URL/);
  assert.match(blockedUrlReason('javascript:alert(1)', patterns), /^E_BLOCKED_URL/);
});

test('命中只读红线拒绝并回报模式', () => {
  const reason = blockedUrlReason('https://ecloud.10086.cn/order/confirm', patterns);
  assert.match(reason, /^E_BLOCKED_URL/);
  assert.match(reason, /\\\/order/);
  assert.match(blockedUrlReason('https://ecloud.10086.cn/pay', patterns), /^E_BLOCKED_URL/);
  assert.equal(blockedUrlReason('https://ecloud.10086.cn/portal/orderList', patterns), null);
});
