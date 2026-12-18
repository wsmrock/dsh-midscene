# 贡献与发布指南

本文档定义 dsh-midscene 的开发流程、版本语义与发布节奏。目标是：**main 始终可发布，发布只发生在"人确认过"的时刻**。

## 1. 分支模型

- `main` 受保护：禁止直推，必须走 PR 且 CI 全绿。
- 工作分支短命，从 `main` 开出、合入后删除：
  - `feat/<主题>`：新能力（对应 minor）
  - `fix/<主题>`：缺陷修复（对应 patch）
  - `docs/<主题>`、`chore/<主题>`、`refactor/<主题>`：不改变用户可见行为，**不发版**
- 合并方式统一 **squash merge**，提交信息用 Conventional Commits（`feat:` / `fix:` / `docs:` / `chore:` …），CHANGELOG 由它生成。
- 紧急线上修复：从 `main` 开 `fix/hotfix-<主题>`，走 PR 加急合并，随后立即发 patch 版。

### 发布前必跑

```bash
node scripts/ci.mjs        # 语法 + 单测 + 包清单 + workflow + 发布内容自检
node scripts/check-pack.mjs # 单独跑发布内容自检
node scripts/bench.mjs --rounds 3  # 性能冒烟：open/act/assert 的 p50/p95，异常变慢就别发
```

## 2. 版本语义（2026-12-16 起，替代旧规则）

- 按 [语义化版本](https://semver.org/lang/zh-CN/) 的**意图**升位：
  - 不兼容变更 → major（0.x 阶段可用 minor 承载结构级变更）
  - 新增能力 → minor
  - 缺陷修复 → patch
- **废除**「只递增 patch、patch 满 10 才升 minor」的固定节奏：版本号表达变更性质，不表达提交数量。
- **发布节奏（2026-12-16 起，对齐生态）**：同一主题/同一天的改动合并成一版再发；一条修复即可发 patch，不设「≥3 条」门槛；`docs`/`chore` 不单独发版；夹在发布里的破坏性改动 → `-rc.N` 预发布。
- **不发布 npm**：本项目只维护 GitHub 仓库与 Release 附件（`dsh-midscene-<版本>.tgz`）；插件由使用者用 `plugin_manager install_bundle <本目录>` 或下载 tgz 安装。将来若要上 npm，再补 Trusted Publishing，不改变本流程。
- 只有「用户可见、已复验」的变更才值得发版；纯文档、重构、CI 调整不发版。
- 未经过用户复验的修复，用 pre-release（`vX.Y.Z-rc.N`，GitHub 标 pre-release）先发，确认后再发正式版。

## 3. 发布流程（方案 A：手动触发）

前提：`main` 干净、CI 绿、变更已在本地实测/被用户复验。

```bash
git switch main && git pull
node scripts/release.mjs --patch      # 或 --minor / --major / --version 0.4.0
```

脚本会：校验工作区干净 → 汇总上次 tag 以来的提交 → 生成 CHANGELOG 段落 → 升 `package.json` 版本 → 提交 `chore(release): vX.Y.Z` → 打 tag → 推送 `main` 与 tag。

推送 tag 后，`.github/workflows/release.yml` 自动：跑语法检查与单测 → `npm pack` → 用 CHANGELOG 对应段落作为 Release 说明 → 创建 GitHub Release 并挂上 tgz 包。**本地不再手动建 Release**。

预发布：`node scripts/release.mjs --patch --prerelease`（生成 `vX.Y.Z-rc.1`，Release 自动标 pre-release）。

## 4. PR 自检清单

- [ ] 只做一件事，标题符合 Conventional Commits
- [ ] `node --check` 与 `npm test` 本地通过
- [ ] 改了工具行为/配置项/文档时同步更新 README / USAGE / CHANGELOG（Unreleased）
- [ ] 不提交 `node_modules/`、`_tmp/`、密钥与本地绝对路径
- [ ] 涉及 GUI 的改动附截图或说明未复核原因

## 5. Release 说明模板

```
## 摘要
一句话说明本次版本解决什么。

## 变更
### 新增 / 修复 / 变更
- …

## 验证
- CI：… / 真实调用：…

## 安装
npm i <tgz> 或 plugins/dsh-midscene 目录 link 安装
```
