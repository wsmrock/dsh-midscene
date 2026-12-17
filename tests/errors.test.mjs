import assert from "node:assert/strict";
import test from "node:test";

import { errorClassOf, isBrowserClosed } from "../runner/lib/errors.mjs";

test("浏览器被关闭类错误归到 E_BROWSER_CLOSED", () => {
  for (const message of [
    "page.goto: Target page, context or browser has been closed",
    "browser has been closed",
    "Target closed",
  ]) {
    assert.equal(errorClassOf(message, "Error"), "E_BROWSER_CLOSED");
    assert.equal(isBrowserClosed(message), true);
  }
});

test("规划循环上限归到 E_ACT_STUCK，其余保留传入 class", () => {
  assert.equal(errorClassOf("planning cycle limit reached", "Error"), "E_ACT_STUCK");
  assert.equal(errorClassOf("Timeout 30000ms exceeded", "E_TIMEOUT"), "E_TIMEOUT");
  assert.equal(isBrowserClosed("Timeout"), false);
});