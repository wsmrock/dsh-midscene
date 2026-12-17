
## §53 0.6.11（2026-12-17 18:23）：失败去重与 act 硬超时（已发布）

- **失败重复记账**：全量 143 run/487 行统计发现 assert 37 次 11 失败、act 30 次 1 失败、record 13 次 4 失败，其中失败行会被 handler 与分发层各记一次（`logAction(ok:false)` 后 throw，`handleLine` catch 再记）→ 失败率虚高一倍。修复：handler 抛错前打 `__logged`，分发层只记未标记的。
- **act 尾延迟**：p50 9.2s、p95 24.5s、max 47.5s（tap/input p50 6s）。`ActOptions` 支持 `abortSignal` → 预算 `timeoutMs`−10s（默认 60s）中止；`E_ACT_TIMEOUT` + 人类可读提示，abort 类错误不重试。
- 验证：`timeoutMs: 20000` 实测 10.06s 中止、`retried:false`、`actions.jsonl` 1 条失败行；单测 100/100、CI 9/9。
- 发布：PR #13 → `c2c5a7d`；annotated tag `v0.6.11`（对象 `11f9e56`）；Release 资产 `dsh-midscene-0.6.11.tgz` 129269B。

## §55 0.6.12 / 0.6.13（2026-12-17 18:36）：可靠性专项复核（已发布）

- 基线：500 行动作 62 失败，60 条在 10:03 之前（route 缺陷期与我自造的错误路径），之后仅 2 条（0.4%）。
- 资源卫生与崩溃恢复实测通过：禁用插件 chrome 归零、runner 回收；kill runner 后下一次 `ui_status` 自动重建。
- 0.6.12：`E_BROWSER_CLOSED` 分类（`runner/lib/errors.mjs` + 单测）+ `retention` 不计入 stats。
- 0.6.13：`metrics` 行同步过滤 retention；并补 0.6.13 的版本号（合并时漏 bump）。
- 发布：PR #14/`5d3da21`（0.6.12）、PR #15/`af4fa45` + PR #16（0.6.13）；Release `dsh-midscene-0.6.12.tgz` 130771B、`dsh-midscene-0.6.13.tgz` 130844B。

## §56 0.7.0（2026-12-17 19:51）：站点级回归基线（已发布）

- 三站点门禁：example.com（2 条语言无关断言）、iana.org/help/example-domains、playwright.dev；每站 1 条 query 只记录不判定。
- 执行器 `baseline/run.mjs`（起 runner→开页→截图→断言→close），产物 `_analysis/midscene/baseline/<ts>/{baseline.json,<site>.png}`；实测 3/3、约 17s。
- 发布门禁：`release.mjs` 默认跑基线，失败即中止发布。
- 覆盖：`tests/baseline.test.mjs`（站点数、https、门禁条数、expect 类型、名称唯一）。
