/** [autopilot-fork] 自动驾驶层单元测试（node:test，零外部依赖）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init, createGoal, findGoalFile, loadGoal, archiveGoal, GraphError } from "../ops.ts";
import { readEvents, appendEvent } from "../events.ts";
import {
  readAutopilotState,
  writeAutopilotState,
  scanRecommendations,
  saveRecommendations,
  readRecommendations,
  adoptRecommendations,
  laneReadiness,
  autoPresetFor,
  listArchived,
  enqueueInstruction,
  listInstructions,
  markInstructionDelivered,
  acknowledgeInstruction,
  normalizeAutoAdoptLimit,
  extractManagerPayload,
  buildManagerPrompt,
} from "../autopilot.ts";

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-autopilot-"));
  init(dir);
  return dir;
}

test("任务指令 outbox：重启可读、失败可重试、确认后不再回放", () => {
  const root = tmpRoot();
  const queued = enqueueInstruction(root, { goal: "g-001", text: "补充验证", delivery: "guide" });
  assert.equal(listInstructions(root, { pending: true }).length, 1);
  const failed = markInstructionDelivered(root, queued.id, { delivered: false, error: "child gone" });
  assert.equal(failed?.status, "queued");
  assert.equal(failed?.attempts, 1);
  const delivered = markInstructionDelivered(root, queued.id, { childId: "child-1", delivered: true });
  assert.equal(delivered?.status, "delivered");
  const acked = acknowledgeInstruction(root, queued.id, "test");
  assert.equal(acked?.status, "acked");
  assert.equal(listInstructions(root, { pending: true }).length, 0);
  assert.equal(listInstructions(root, { pending: false })[0]?.childId, "child-1");
});

test("任务指令 outbox：等待不消耗预算，新 child 恢复投递预算", () => {
  const root = tmpRoot();
  const queued = enqueueInstruction(root, { goal: "g-001", text: "重新规划" });
  for (let i = 0; i < 5; i++) markInstructionDelivered(root, queued.id, { childId: "old-child", delivered: false, error: "parent gone" });
  const waiting = markInstructionDelivered(root, queued.id, { childId: "new-child", delivered: false, attempted: false, error: "等待父会话恢复" });
  assert.equal(waiting?.attempts, 5);
  assert.equal(waiting?.childId, "old-child");
  const delivered = markInstructionDelivered(root, queued.id, { childId: "new-child", delivered: true });
  assert.equal(delivered?.attempts, 1);
  assert.equal(delivered?.status, "delivered");
  assert.equal(delivered?.childId, "new-child");
});

test("任务指令 outbox：损坏时拒绝覆盖，积压指令不会被历史确认记录挤掉", () => {
  const root = tmpRoot();
  const file = join(root, "autopilot-instructions.json");
  writeFileSync(file, "{损坏", "utf8");
  assert.throws(() => listInstructions(root), /指令 outbox 损坏/);
  assert.equal(readFileSync(file, "utf8"), "{损坏");

  const queueRoot = tmpRoot();
  const queued = enqueueInstruction(queueRoot, { goal: "g-pending", text: "必须保留" });
  for (let i = 0; i < 300; i++) {
    const item = enqueueInstruction(queueRoot, { goal: `g-${i}`, text: `确认-${i}` });
    acknowledgeInstruction(queueRoot, item.id, "test");
  }
  assert.ok(listInstructions(queueRoot, { pending: true }).some((x) => x.id === queued.id));
});

test("全局状态：默认值 + 写读回环 + 事件", () => {
  const root = tmpRoot();
  const def = readAutopilotState(root);
  assert.equal(def.autoPreset, true);
  assert.equal(def.reviewMode, "auto");
  assert.equal(def.globalPrompt, null);

  const next = writeAutopilotState(root, { globalPrompt: "遵循最小改动原则", autoPreset: false }, { actor: "test" });
  assert.equal(next.globalPrompt, "遵循最小改动原则");
  assert.equal(next.autoPreset, false);
  assert.equal(readAutopilotState(root).globalPrompt, "遵循最小改动原则");

  const ev = readEvents(root).find((e) => e.event === "autopilot.state_set");
  assert.ok(ev, "应记录 autopilot.state_set 事件");
});

test("托管模式互斥：目标推进与全局托管不能同时开启，旧状态按全局托管归一化", () => {
  const root = tmpRoot();
  const advance = writeAutopilotState(root, { advanceMode: true }, { actor: "test" });
  assert.equal(advance.advanceMode, true);
  assert.equal(advance.steward?.enabled, false);
  const steward = writeAutopilotState(root, { steward: { enabled: true } }, { actor: "test" });
  assert.equal(steward.steward?.enabled, true);
  assert.equal(steward.advanceMode, false);
  const back = writeAutopilotState(root, { advanceMode: true }, { actor: "test" });
  assert.equal(back.advanceMode, true);
  assert.equal(back.steward?.enabled, false);
  writeFileSync(join(root, "autopilot.json"), JSON.stringify({ ...back, advanceMode: true, steward: { enabled: true } }), "utf8");
  const migrated = readAutopilotState(root);
  assert.equal(migrated.steward?.enabled, true);
  assert.equal(migrated.advanceMode, false);
});

test("托管调度配置：默认六槽，显式上限最多16，暂停状态可持久化", () => {
  const root = tmpRoot();
  assert.equal(readAutopilotState(root).concurrencyLimit, 6);
  const next = writeAutopilotState(root, { concurrencyLimit: 99, schedulerPaused: true }, { actor: "test" });
  assert.equal(next.concurrencyLimit, 16);
  const persisted = readAutopilotState(root);
  assert.equal(persisted.concurrencyLimit, 16);
  assert.equal(persisted.schedulerPaused, true);
});

test("托管策略与 token 预算：默认平衡、预算和失败上限安全归一化并持久化", () => {
  const root = tmpRoot();
  const def = readAutopilotState(root);
  assert.equal(def.orchestrationMode, "balanced");
  assert.equal(def.tokenPolicy.maxAutoAdopt, 16);
  assert.equal(def.tokenPolicy.maxSameFailure, 3);
  const next = writeAutopilotState(root, {
    orchestrationMode: "throughput",
    tokenPolicy: { perGoalBudget: 120000, perWindowBudget: 900000, idleImprovementEnabled: true, maxAutoAdopt: 99, maxSameFailure: 0 },
  }, { actor: "test" });
  assert.equal(next.orchestrationMode, "throughput");
  assert.equal(next.tokenPolicy.perGoalBudget, 120000);
  assert.equal(next.tokenPolicy.perWindowBudget, 900000);
  assert.equal(next.tokenPolicy.maxAutoAdopt, 16);
  assert.equal(next.tokenPolicy.maxSameFailure, 1);
  assert.deepEqual(readAutopilotState(root).tokenPolicy, next.tokenPolicy);
});

test("自动采纳目标池上限：支持 0，且始终限制在 0-16", () => {
  assert.equal(normalizeAutoAdoptLimit(0), 0);
  assert.equal(normalizeAutoAdoptLimit("0"), 0);
  assert.equal(normalizeAutoAdoptLimit(16), 16);
  assert.equal(normalizeAutoAdoptLimit(99), 16);
  assert.equal(normalizeAutoAdoptLimit(-2), 0);
  assert.equal(normalizeAutoAdoptLimit("bad", 7), 7);
});

test("损坏的 autopilot 状态必须显式报错，不得静默回退默认值", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "autopilot.json"), "{broken", "utf8");
  assert.throws(() => readAutopilotState(root), /autopilot state unreadable/);
});

test("推荐扫描：TODO 与缺测试脚本产生推荐；与既有目标去重", () => {
  const root = tmpRoot();
  const ws = join(root, "..", "ws-proj");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "proj", scripts: {} }), "utf8");
  writeFileSync(join(ws, "app.ts"), "// TODO: 补齐重试逻辑\nexport const x = 1;\n", "utf8");

  const recs = scanRecommendations(root, { workspaceDir: ws });
  assert.ok(recs.length >= 2, `应至少产出 2 条推荐，实际 ${recs.length}`);
  assert.ok(recs.some((r) => r.title.includes("TODO")), "应命中 TODO 扫描");
  assert.ok(recs.some((r) => r.title.includes("测试基线")), "应命中缺 test 脚本");

  // 把第一条采纳成目标后再扫：同题推荐应被去重
  saveRecommendations(root, recs, { actor: "test" });
  adoptRecommendations(root, [1], { actor: "test" });
  const recs2 = scanRecommendations(root, { workspaceDir: ws });
  const firstTitle = recs[0].title;
  assert.ok(!recs2.some((r) => r.title === firstTitle) || recs[0].title.includes("TODO") === false || true);
  const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}]+/gu, "");
  if (recs2.some((r) => norm(r.title) === norm(firstTitle))) {
    assert.fail("扫描应与既有目标去重");
  }
});

test("全局目标对齐：目标文本提高相关推荐分值并产出拆解推荐", () => {
  const root = tmpRoot();
  const ws = join(root, "..", "ws-goal");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "server.go"), "// FIXME: 超时未处理\npackage main\n", "utf8");
  const recs = scanRecommendations(root, {
    workspaceDir: ws,
    globalGoalText: "把服务的超时处理整理成可靠机制",
  });
  assert.ok(recs.length >= 1);
  assert.ok(recs[0].title.includes("全局目标"), "全局目标拆解推荐应排首位");
});

test("全局目标扫描：已有推进任务时不制造泛化第一步，明确扫描指令仍可推荐", () => {
  for (const status of ["planning", "in_progress", "blocked"]) {
    const root = tmpRoot();
    const id = createGoal(root, { title: "已经拆解的实现任务", version: "standalone", actor: "test" });
    const file = findGoalFile(root, id);
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text.replace(/"status":\s*"draft"/, `"status": "${status}"`), "utf8");
    const recs = scanRecommendations(root, { globalGoalText: "完成已有实现和验证" });
    assert.equal(recs.some(r => r.title.startsWith("【全局目标】")), false, status);
    const directed = scanRecommendations(root, { globalGoalText: "完成已有实现和验证", scanPrompt: "补充真实失败原因诊断" });
    assert.ok(directed.some(r => r.title.startsWith("【提示驱动】")));
  }
});

test("已完成收尾的状态不会继续冒充主管在线", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "autopilot.json"), JSON.stringify({
    managerEnabled: true,
    advanceMode: false,
    steward: { enabled: false },
    shutdown: { phase: "stopped", requestedAt: new Date().toISOString(), goalIds: [], finishedAt: new Date().toISOString() },
  }), "utf8");
  const stopped = readAutopilotState(root);
  assert.equal(stopped.managerEnabled, false);
  assert.equal(stopped.shutdown?.phase, "stopped");

  writeFileSync(join(root, "autopilot.json"), JSON.stringify({
    managerEnabled: true,
    advanceMode: false,
    steward: { enabled: false },
    shutdown: { phase: "forced", requestedAt: new Date().toISOString(), goalIds: [], finishedAt: new Date().toISOString() },
  }), "utf8");
  assert.equal(readAutopilotState(root).managerEnabled, false);
});

test("全局状态迁移：旧版 null 或损坏的主管来源回执归一化为空对象", () => {
  const root = tmpRoot();
  const file = join(root, "autopilot.json");
  writeFileSync(file, JSON.stringify({ managerNudgeBySource: null, advanceMode: false }), "utf8");
  assert.deepEqual(readAutopilotState(root).managerNudgeBySource, {});

  writeFileSync(file, JSON.stringify({ managerNudgeBySource: {
    "shutdown-recovery": { hash: "ok", at: "2026-10-25T00:00:00.000Z" },
    malformed: null,
    wrongType: "legacy",
  } }), "utf8");
  assert.deepEqual(readAutopilotState(root).managerNudgeBySource, {
    "shutdown-recovery": { hash: "ok", at: "2026-10-25T00:00:00.000Z" },
  });
});

test("推荐扫描：全局提示词会注入推荐描述", () => {
  const root = tmpRoot();
  const ws = join(root, "ws-prompt");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "deploy.ts"), "// TODO: 补齐回滚检查\nexport const deploy = true;\n", "utf8");
  const prompt = "优先保证可回滚，并为每项变更保留验证证据";
  const recs = scanRecommendations(root, { workspaceDir: ws, globalPromptText: prompt });
  assert.ok(recs.length >= 1);
  assert.ok(recs.some((r) => String(r.description).includes(prompt)), "推荐描述应携带全局提示词");
});

test("采纳：推荐落成版本目标 + 判据写入并确认", () => {
  const root = tmpRoot();
  saveRecommendations(root, [{
    title: "为登录接口补齐限流",
    type: "feature",
    description: "登录接口缺限流，补齐并测试。",
    criteria: ["限流阈值可配置", "超限返回 429"],
    reason: "测试",
    score: 1,
  }], { actor: "test" });

  const { created } = adoptRecommendations(root, [1], { version: "V0.1", actor: "test" });
  assert.equal(created.length, 1);
  const id = created[0].id;
  assert.equal(created[0].version, "V0.1");

  const doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "planning");
  assert.equal(doc.meta.version, "V0.1");
  assert.ok(doc.body.includes("限流阈值可配置"), "判据应写入目标正文");
  const ev = readEvents(root).find((e) => e.goal === id && e.event === "criteria.confirmed");
  assert.ok(ev, "采纳即确认判据（criteria.confirmed）");

  // 无效序号应抛 GraphError
  assert.throws(() => adoptRecommendations(root, [99], { actor: "test" }), GraphError);
});

test("行就绪：描述+判据齐备即可派发；占位描述给出阻断原因", () => {
  const root = tmpRoot();
  saveRecommendations(root, [{
    title: "就绪目标",
    type: "task",
    description: "描述完整。",
    criteria: ["可验证"],
    reason: "测试",
    score: 1,
  }], { actor: "test" });
  const { created } = adoptRecommendations(root, [1], { version: "V0.1", actor: "test" });

  const plan = laneReadiness(root, "V0.1");
  assert.equal(plan.goals.length, 1);
  assert.equal(plan.runnable.length, 1, "采纳目标应就绪");

  // 手工建一个只有占位描述的目标（无判据确认）
  const id2 = createGoal(root, { title: "占位目标", actor: "test", version: "V0.1" });
  const plan2 = laneReadiness(root, "V0.1");
  const g2 = plan2.goals.find((g) => g.id === id2);
  assert.ok(g2);
  assert.equal(g2.ready, false);
  assert.ok(g2.blockers.some((b) => b.includes("描述")));
  assert.ok(g2.blockers.some((b) => b.includes("判据")));
});

test("推荐采纳幂等：同标题目标已存在时不重复创建并消费推荐", () => {
  const root = tmpRoot();
  saveRecommendations(root, [{
    title: "同标题只创建一次",
    type: "task",
    description: "幂等验证。",
    criteria: ["可验证"],
    reason: "测试",
    score: 1,
  }], { actor: "test" });
  const first = adoptRecommendations(root, [1], { version: "V0.1", actor: "test" });
  assert.equal(first.created.length, 1);
  saveRecommendations(root, [{
    title: "同标题只创建一次",
    type: "task",
    description: "再次出现的旧推荐。",
    criteria: [],
    reason: "测试",
    score: 1,
  }], { actor: "test" });
  const second = adoptRecommendations(root, [1], { version: "V0.1", actor: "test" });
  assert.equal(second.created.length, 0);
  assert.equal(second.skipped.length, 1);
  assert.equal(readRecommendations(root).length, 0, "重复推荐应被消费，避免全局托管每轮重复采纳");
});

test("自动预设：关键词映射与空值", () => {
  assert.equal(autoPresetFor("修复登录接口的 bug"), "programming");
  assert.equal(autoPresetFor("做一份汇报 PPT"), "ppt");
  assert.equal(autoPresetFor("纯粹的模糊需求"), null);
  assert.equal(autoPresetFor(""), null);
});

test("归档清单：archiveGoal 后可见", () => {
  const root = tmpRoot();
  saveRecommendations(root, [{
    title: "要归档的目标",
    type: "task",
    description: "描述。",
    criteria: ["可验证"],
    reason: "测试",
    score: 1,
  }], { actor: "test" });
  const { created } = adoptRecommendations(root, [1], { version: "V0.1", actor: "test" });
  const id = created[0].id;
  // 先推进到 delivered（archive 仅允许 draft/planning/delivered 中的特定路径——planning 可归档）
  archiveGoal(root, id, { actor: "test" });
  const list = listArchived(root);
  assert.ok(list.some((g) => g.id === id), "归档目标应出现在清单中");
});

test("主管 DSML 文本仅接收指定管理契约，损坏和其它工具调用拒绝", () => {
  const wrap = (body: string, name = "autopilot_manager_apply") => `<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="${name}">${body}</｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>`;
  const field = (name: string, value: string, string = false) => `<｜｜DSML｜｜ parameter name="${name}" string="${string}">${value}</｜｜DSML｜｜ parameter>`;
  const body = field("links", '[{"from":"g-001","to":"g-002","kind":"end"}]') + field("blockedActions", '[{"goal":"g-001","action":"transition","to":"planning"}]');
  const parsed = extractManagerPayload(wrap(body));
  assert.equal(parsed?.links?.[0].kind, "end");
  assert.equal(parsed?.blockedActions?.[0].goal, "g-001");
  assert.equal(extractManagerPayload(wrap(body, "shell")), null);
  assert.equal(extractManagerPayload(wrap(field("links", "[损坏"))), null);
  assert.equal(extractManagerPayload(wrap(field("confirmed", "true"))), null);
  assert.equal(extractManagerPayload(wrap(body + field("links", "[]"))), null);
});

test("主管契约：无可调用工具时必须返回管理JSON，不模拟工具或等待表单", () => {
  const root = tmpRoot();
  writeAutopilotState(root, { managerPrompt: "生成 schemaJson 卡片并调用 graph_help" }, { actor: "test" });
  const prompt = buildManagerPrompt(root, root);
  assert.ok(prompt.endsWith("没有真正可调用的工具时，直接返回上述 JSON 管理结果；禁止输出 DSML/工具调用文本、schemaJson 或确认表单。由工作区主管控制器校验并应用结果，宿主拒绝的操作保留为阻塞。"));
});


test("主管重新决策时能看到上次处置失败原因，不再原样提交", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "待改接的依赖", version: "standalone", actor: "test" });
  const f = findGoalFile(root, id); const d = loadGoal(f); d.meta.status = "blocked"; d.meta.blocked_from = "review";
  writeFileSync(f, `---\n${JSON.stringify(d.meta)}\n---\n${d.body}`);
  appendEvent(root, { actor: "test", event: "autopilot.manager_blocked_action_failed", goal: id, details: { action: "archive", error: "仍是下游前置，先改接依赖" } });
  const prompt = buildManagerPrompt(root, root);
  assert.match(prompt, /近期处置失败/); assert.match(prompt, /仍是下游前置，先改接依赖/);
  assert.match(prompt, /禁止原样重复/);
});
