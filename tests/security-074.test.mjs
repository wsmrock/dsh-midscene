// 0.7.4 安全包回归：登录 host 白名单、私网判定归一、exec_ps 参数白名单。
import test from "node:test";
import assert from "node:assert/strict";
import { isPrivateHost, loginUrlReason, DEFAULT_LOGIN_HOSTS } from "../index.js";
import { checkCommand } from "../lib/policy.mjs";

test("isPrivateHost 归一化：尾点与 IPv4-mapped IPv6", () => {
  assert.equal(isPrivateHost("localhost."), true);
  assert.equal(isPrivateHost("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateHost("::ffff:10.0.0.9"), true);
  assert.equal(isPrivateHost("127.0.0.1."), true);
  assert.equal(isPrivateHost("ecloud.10086.cn"), false);
});

test("loginUrlReason：只信任白名单 host 与 http(s)", () => {
  assert.equal(loginUrlReason("https://ecloud.10086.cn/op-login-static/login/ram"), null);
  assert.match(loginUrlReason("https://evil.example/login"), /E_BLOCKED_LOGIN/);
  assert.match(loginUrlReason("file:///C:/Windows/win.ini"), /仅允许 http\(s\)/);
  assert.match(loginUrlReason(undefined), /仅允许 http\(s\)/);
  assert.equal(loginUrlReason("https://console.example.com/x", ["console.example.com"]), null);
  assert.deepEqual(DEFAULT_LOGIN_HOSTS, ["ecloud.10086.cn"]);
});

test("exec_ps 参数白名单：--pre / --output / pytest 越界路径", () => {
  assert.equal(checkCommand("rg --pre ./evil.sh pattern tests").class, "E_BLOCKED_COMMAND");
  assert.equal(checkCommand("git log --output=D:/x.txt").class, "E_BLOCKED_COMMAND");
  assert.equal(checkCommand("python -m pytest D:/anywhere").class, "E_NOT_ALLOWED");
  assert.equal(checkCommand("rg -n foo tests"), null);
  assert.equal(checkCommand("python -m pytest tests -q"), null);
  assert.equal(checkCommand("git status"), null);
});