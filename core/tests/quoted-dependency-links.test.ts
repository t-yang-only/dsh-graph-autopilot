import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init, createGoal, setCriteria } from "../ops.ts";
import { ensureDerivedLinks, listLinks, linkGateReport, laneReadiness, addLink } from "../autopilot.ts";

test("派发前按明确引用的唯一标题建立结束到开始连线", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-quoted-dependency-")); init(root);
  const a = createGoal(root, { title: "实现加法模块", version: "acceptance", actor: "test" });
  const b = createGoal(root, { title: "建立自动测试", description: "依赖“实现加法模块”交付后开始，运行node --test。", version: "acceptance", actor: "test" });
  const sync = ensureDerivedLinks(root);
  assert.equal(sync.added, 1);
  assert.ok(listLinks(root).some(x => x.from === a && x.to === b && x.kind === "end"));
  assert.equal(linkGateReport(root, b).blocked, true);
  assert.equal(ensureDerivedLinks(root).added, 0);
});

test("明确标题关系区分开始到开始与实时协作", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-quoted-dependency-")); init(root);
  const a = createGoal(root, { title: "基础任务", version: "acceptance", actor: "test" });
  const b = createGoal(root, { title: "同步启动任务", description: "等待“基础任务”开始后启动。", version: "acceptance", actor: "test" });
  const c = createGoal(root, { title: "协作任务", description: "与“基础任务”实时协作，共同确认接口。", version: "acceptance", actor: "test" });
  const sync = ensureDerivedLinks(root);
  assert.equal(sync.added, 2);
  assert.ok(listLinks(root).some(x => x.from === a && x.to === b && x.kind === "start_to_start"));
  assert.ok(listLinks(root).some(x => x.from === c && x.to === a && x.kind === "mid"));
});

test("重复标题不能猜选前置任务，必须给主管明确诊断", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-quoted-dependency-")); init(root);
  for (let i = 0; i < 2; i++) createGoal(root, { title: "发布模块", version: "acceptance", actor: "test" });
  const b = createGoal(root, { title: "验收模块", description: "等待“发布模块”完成后验收。", version: "acceptance", actor: "test" });
  setCriteria(root, b, ["完成验证"], "test");
  const sync = ensureDerivedLinks(root);
  assert.equal(sync.added, 0);
  assert.ok(sync.errors.some(x => x.goal === b && /标题.*不唯一/.test(x.error)));
  const row = laneReadiness(root, "acceptance").goals.find(x => x.id === b)!;
  assert.equal(row.ready, false);
  assert.ok(row.blockers.some(x => /标题.*不唯一/.test(x)));
  const candidates = laneReadiness(root, "acceptance").goals.filter(x => x.title === "发布模块");
  addLink(root, { from: candidates[0].id, to: b, kind: "end" }, "test:manager");
  const resolved = laneReadiness(root, "acceptance").goals.find(x => x.id === b)!;
  assert.ok(!resolved.blockers.some(x => /标题.*不唯一/.test(x)), "主管明确指定真实前置后不能永久卡在标题歧义");
  assert.equal(linkGateReport(root, b).blocked, true, "解除歧义仍须等待真实前置交付");
});
