# 贡献指南

欢迎提交 issue 与 pull request。这个项目是 DeepSeek Harness 的本地插件，改动会直接作用于本机浏览器与文件，所以有些约定比其他项目更严格。

## 开发环境

- Node.js：`^22.19.0 || >=24.0.0`。
- 不需要安装依赖即可跑单测与语法检查（`node:test` 内置）。
- 只有跑 golden 流水线才需要 `@midscene/web` 与 Playwright：在 `plugins/dsh-midscene` 下执行 `npm install`。

## 本地检查

提交前必须全绿：

```bash
node --check index.js
node --check lib/policy.mjs
node --check runner/lib/env.mjs
node --check runner/bridge.mjs
node --test "tests/*.test.mjs"
```

`npm test` 等价于最后一条。CI 在 Ubuntu/Windows × Node 22.19/24 的矩阵上跑同样的检查。

## 改动的边界

- **安全闸优先**：新增 `exec_ps` 白名单条目、放宽 URL 主机、修改 `blockedUrlPatterns`，都要在 PR 描述里说明为什么安全。
- **不引入静默降级**：模型失败、浏览器不可达都返回 `ok:false` 的结构化错误，不吞异常。
- **密钥只从 `~/.dsh/secrets/midscene-model.env` 读**，禁止写进仓库、测试样例、日志与 README。
- **工具参数与返回值**是 DSH 侧的公开契约，改名或改字段视为破坏性变更，需要 CHANGELOG 记录。

## 提交信息

用中文或英文均可，前缀建议：

- `feat:` 新工具/新能力
- `fix:` 缺陷修复
- `test:` 测试
- `docs:` 文档
- `chore:` 构建/杂项

## 安全

发现安全问题时不要开公开 issue，按 [SECURITY.md](SECURITY.md) 私下报告。