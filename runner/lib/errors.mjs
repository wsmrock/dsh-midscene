// 错误分类：把散落在 bridge 里的正则集中到一处（可单测）。
// 返回 { class, message } 的 class 部分；message 保持调用方拼装。

const BROWSER_CLOSED = /Target page, context or browser has been closed|browser has been closed|Target closed|Session closed/i;
const ACT_STUCK = /Planning cycle count|planning cycle limit|max planning cycles|planning cycle limit reached|Replanning cycle limit/i;

export function errorClassOf(message, fallback) {
  const text = String(message || "");
  if (BROWSER_CLOSED.test(text)) return "E_BROWSER_CLOSED";
  if (ACT_STUCK.test(text)) return "E_ACT_STUCK";
  return fallback;
}

export function isBrowserClosed(message) {
  return BROWSER_CLOSED.test(String(message || ""));
}

export const CLOSED_HINT = "浏览器已关闭或被回收，请 ui_open 重新打开";