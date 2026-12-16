/**
 * 凭据文件解析（纯函数，便于单测）。
 *
 * 文件格式沿用项目既有约定（scripts/ec_session.py::creds）：
 *   主账号名称：demo-main
 *   用户登录名称：demo-ram
 *   登录密码：******
 *
 * @module dsh-midscene/lib/creds
 */

const PATTERNS = {
  main: /主账号名称[:：]\s*(\S+)/,
  ramUser: /用户登录名称[:：]\s*(\S+)/,
  password: /登录密码[:：]\s*(\S+)/,
};

/**
 * @param {string} text 凭据文件全文
 * @returns {{ main: string|null, ramUser: string|null, password: string|null }}
 */
export function parseCredentials(text) {
  const source = typeof text === 'string' ? text : '';
  const grab = (re) => {
    const m = source.match(re);
    return m ? m[1].trim() : null;
  };
  return {
    main: grab(PATTERNS.main),
    ramUser: grab(PATTERNS.ramUser),
    password: grab(PATTERNS.password),
  };
}

/** 返回缺失的字段名列表（空数组表示齐全）。 */
export function missingCreds(creds) {
  if (!creds || typeof creds !== 'object') return ['main', 'ramUser', 'password'];
  return ['main', 'ramUser', 'password'].filter((k) => !creds[k]);
}