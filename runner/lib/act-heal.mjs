// act 自愈的纯函数部分：便于单测，不依赖 Playwright/Midscene 运行时。

/** 结果里是否带有实际动作记录（Midscene 的 act 结果形状未承诺稳定，保守判断）。 */
export function actedSomething(result) {
  if (!result || typeof result !== 'object') return false;
  if (Array.isArray(result.actions)) return result.actions.length > 0;
  if (Array.isArray(result.tasks)) return result.tasks.length > 0;
  return false;
}

/**
 * 是否需要「带页面上下文重试一次」。
 * 只在两种信号下重试，避免把「悬停/滚动」这类不改文本的动作误判成失败：
 * 1) 第一次直接抛错（最可靠）；
 * 2) 结果明确声明了零动作（actions/tasks 为空数组）。
 */
export function actNeedsReplan(firstError, result) {
  if (firstError) return true;
  if (result && typeof result === 'object') {
    if (Array.isArray(result.actions) && result.actions.length === 0) return true;
    if (Array.isArray(result.tasks) && result.tasks.length === 0) return true;
  }
  return false;
}

/** 把当前页面状态压成给模型的提示，避免把整页 DOM 塞进 prompt。 */
export function buildContextHint(state, prompt) {
  const url = String(state?.url ?? '').slice(0, 300);
  const text = String(state?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 800);
  if (!url && !text) return prompt;
  const hint = `\n\n[上一次操作可能没生效，请重新观察页面后完成同一目标]\n[当前 URL] ${url || '(未知)'}\n[当前可见文本摘要] ${text || '(空)'}`;
  const combined = `${prompt}${hint}`;
  return combined.length > 4000 ? combined.slice(0, 4000) : combined;
}

/** 把 act/assert 的异常归一成插件错误类：规划死循环 / 超时 / 一般失败（R13，三处实现合一）。 */
export function classifyActFailure(err) {
  const msg = String(err?.message ?? err ?? "");
  const name = String(err?.name ?? "");
  if (/planning[- ]?cycle|cycle[- ]?limit|planning\s+limit|planning cycle limit/i.test(msg)) return "E_ACT_STUCK";
  if (/timeout|timed out|abort/i.test(msg) || /abort/i.test(name)) return "E_ACT_TIMEOUT";
  return "E_ACT_FAILED";
}
