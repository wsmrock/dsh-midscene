// triage：把问题描述 + 页面事实交模型，输出分类诊断与下一步探查计划。
// 用法：
//   node plugins/dsh-midscene/pipelines/triage.mjs \
//     --url "https://ecloud.10086.cn/api/page/op-dashboard-static/#/portal" \
//     --problem "控制台首页卡片数据空白" \
//     --out _analysis/midscene/triage-控制台首页空白.json
import { parseArgs, spawnBridge, loadEnvFile, defaultEnvFile, writeJson, fail } from './common.mjs';

const args = parseArgs();
const url = args.url;
const problem = args.problem;
if (!url || !problem) fail('必须提供 --url 与 --problem');

const envFile = args.envFile || defaultEnvFile();
const env = loadEnvFile(envFile);
const out = args.out || `_analysis/midscene/triage-${Date.now()}.json`;
const prompt = [
  '你是移动云探索测试的 triage 助手。当前页面截图与 DOM 已在你的上下文中。',
  `测试者记录的问题：${problem}`,
  '请基于画面事实判断这是哪一类问题，并给出下一步探查计划。只输出 JSON，不要 markdown。',
  'JSON 字段：',
  '- category: 取值之一 network / permission / empty-state / render / copy / interaction / unknown',
  '- confidence: 0-1 数字',
  '- observation: 你在画面上实际看到的事实（不要臆断）',
  '- evidenceSteps: 数组，建议执行的验证步骤（自然语言，可操作）',
  '- expected: 若要提报缺陷，可判定的预期结果',
  '- severityHint: blocker / major / minor / suggestion / unknown',
].join('\n');

function normalize(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      return {
        category: parsed.category || 'unknown',
        confidence: Number.isFinite(Number(parsed.confidence)) ? Number(parsed.confidence) : 0,
        observation: parsed.observation || parsed.reason || parsed.summary || '',
        evidenceSteps: Array.isArray(parsed.evidenceSteps) ? parsed.evidenceSteps : [],
        expected: parsed.expected || '',
        severityHint: parsed.severityHint || 'unknown',
      };
    } catch {
      /* 落到原文分析 */
    }
  }
  return { category: 'unknown', confidence: 0, observation: text, evidenceSteps: [], expected: '', severityHint: 'unknown' };
}

let bridge;
try {
  bridge = spawnBridge({ env });
  const run = await bridge.call('open', { url, storageStatePath: args.storageState || undefined });
  const answer = await bridge.call('ask', { prompt, timeoutMs: Number(args.timeoutMs || 90000) }, 110000);
  const rawAnswer = answer.answer;
  const text = typeof rawAnswer === 'string' ? rawAnswer : JSON.stringify(rawAnswer ?? '');
  const diagnosis = normalize(text);
  const result = {
    ok: true,
    url,
    problem,
    title: run.title,
    pageScreenshot: run.screenshot,
    runId: run.runId,
    diagnosis,
    raw: text.slice(0, 2000),
    reportPath: answer.reportPath,
  };
  writeJson(out, result);
  console.log(JSON.stringify({ ok: true, out, category: diagnosis.category, confidence: diagnosis.confidence, pageScreenshot: run.screenshot }, null, 2));
} catch (error) {
  const result = { ok: false, url, problem, error: { class: error.class || 'ERROR', message: String(error.message || error) } };
  writeJson(out, result);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = 1;
} finally {
  if (bridge) bridge.close();
}