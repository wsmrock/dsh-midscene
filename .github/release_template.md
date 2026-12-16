# Release 说明模板

> 本文件是 `.github/release_template.md` 的「写作规范」。`release.yml` 不直接读它——它从 `CHANGELOG.md` 提取对应版本段落（`scripts/changelog-section.mjs`），所以**模板落实在 CHANGELOG 的写法上**。

## CHANGELOG 段落结构（每个版本一份）

```markdown
## [X.Y.Z] - YYYY-MM-DD

### 摘要

一句话说明这版对使用者意味着什么。

### Features

- **标题（动词开头）**：做了什么、为什么、影响面。
  - 细节 1（每项一个要点，面向使用者）。

### Fixes

- **标题**：现象 → 根因 → 修法（一句话）。

### Changes

- 行为/配置/默认值变化（不兼容的要标**破坏性**）。

### 工程

- CI/发布/文档/测试类改动（使用者可跳过，但保留可追溯）。
```

## 写作要求

1. **面向使用者**：写「他/她会感知到什么」，不写内部重构过程。
2. **每条可追溯**：标题里点出模块（如「设置页」「ui_act」），必要时在正文引用 issue/PR 号。
3. **破坏性变更**：单列 `### 破坏性` 段并在版本号上体现（major 或 `-rc`）。
4. **Commits / Contributors**：由 GitHub Release 页面自动提供（`--generate-notes` 不进我们的 workflow），我们不手写。
5. **空段落删除**：没有 Features 就不写标题，不留空段。

## 发布流程（与 CONTRIBUTING §3 一致）

```bash
node scripts/release.mjs --patch   # 生成 CHANGELOG 段落 → 升版本 → 提交 → tag → 推 main
```

tag 推送后 `release.yml`：语法检查 → 单测 → 兼容契约（`compat-check.mjs`）→ 打包 tgz → 建 Release（自动读 CHANGELOG 段落，`-rc` 标 pre-release）。