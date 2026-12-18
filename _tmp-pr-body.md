## 安全
- **P1-1**：`ui_login` 登录页 host 白名单（默认 `ecloud.10086.cn`；设置页「登录 host」或 `DSH_MIDSCENE_LOGIN_HOSTS` 扩展），越界 `E_BLOCKED_LOGIN`，不再把账号密码填进任意站点。
- **P1-3/4/5**：`exec_ps` 拒 `rg --pre/--pre-glob`、`git --output=`；`python -m pytest` 只允许工作区 `tests/` 路径。
- **P1-12**：`isPrivateHost` 补 `localhost.` 尾点与 `::ffff:` IPv4-mapped 地址。

## 修复
- **P1-2**：`ui_act back=true` 改走 `page.goBack()`（Agent 无 `back()`），无历史返回 `E_ACT_STUCK`。
- **H10**：`toErrorPayload` 兜底 `err.__class`，修复 `E_ACT_STUCK` 在 Host 侧被吞成 `Error`。

## 验证
- `node --check` x3；`node --test tests/*.test.mjs` 118/118（新增 tests/security-074.test.mjs）；`npm run ci` 12/12。
- CHANGELOG 与 README（配置表 `loginHosts` 行）已更新。
