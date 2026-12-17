import assert from "node:assert/strict";
import test from "node:test";

import { sites } from "../baseline/sites.mjs";

test("站点基线：3 个站点、URL 为 https、每个站点至少 2 条门禁检查", () => {
  assert.equal(sites.length, 3);
  for (const site of sites) {
    assert.match(site.url, /^https:\/\//, `${site.name} 必须是 https`);
    const gates = site.checks.filter((c) => !c.recordedOnly && c.type !== "query");
    assert.ok(gates.length >= 2, `${site.name} 门禁检查不足 2 条`);
    for (const check of site.checks) {
      assert.ok(["assert", "boolean", "query"].includes(check.type), `${site.name} 未知检查类型 ${check.type}`);
      assert.ok(typeof (check.prompt ?? check.demand) === "string" && (check.prompt ?? check.demand).length > 4, `${site.name} 检查缺少提示词`);
      if (check.type === "boolean") assert.equal(typeof check.expect, "boolean", `${site.name} boolean 检查必须声明 expect`);
    }
  }
});

test("站点基线：名称唯一", () => {
  const names = sites.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
});