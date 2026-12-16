import { readFileSync, existsSync, chmodSync } from "node:fs";

/**
 * 解析 `.env` 风格文件（KEY=VALUE，# 注释，允许空行与可选引号）。
 * 空值不返回，避免"看起来配了其实没填"。
 */
export function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  const raw = readFileSync(path, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const i = s.indexOf("=");
    if (i <= 0) continue;
    const key = s.slice(0, i).trim();
    let val = s.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!key || val === "") continue;
    out[key] = val;
  }
  return out;
}

/** 把模型配置注入当前进程；返回注入的 key 名（不返回值）。 */
export function loadModelEnv(envPath) {
  const vars = parseEnvFile(envPath);
  const keys = Object.keys(vars);
  for (const k of keys) {
    if (!process.env[k]) process.env[k] = vars[k];
  }
  // 尽力收紧凭据文件权限（POSIX 600）；Windows 的 ACL 请用 npm run secure:env。
  if (process.platform !== 'win32') {
    try {
      chmodSync(envPath, 0o600);
    } catch {
      // 只读挂载或非属主时忽略，由 secure:env 人工兜底
    }
  }
  return keys;
}

export const REQUIRED_MODEL_VARS = [
  "MIDSCENE_MODEL_BASE_URL",
  "MIDSCENE_MODEL_API_KEY",
  "MIDSCENE_MODEL_NAME",
  "MIDSCENE_MODEL_FAMILY",
];

/** 校验必备变量，返回缺失列表（只返回变量名，不返回任何值）。 */
export function missingModelVars(envVars) {
  return REQUIRED_MODEL_VARS.filter((k) => !envVars[k]);
}
