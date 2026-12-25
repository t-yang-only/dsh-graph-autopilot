import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  init, createGoal, setCriteria, findGoalFile, loadGoal, saveGoal,
  stripAttemptReportSkeleton, readGoalDirective, setGoalDirective,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { addLink, linkGateReport } from "../autopilot.ts";
import { apply } from "../../dist/index.js";

// g-374 F1：宿主侧零 token 截获（ctx.on("subagent/end")）的行为契约。
// 覆盖：正常文本 / 无 text 块 / stopReason 异常 / 字段整体缺失 / Map miss / 多 epoch last-wins /
// 截断 / child_error / 旧宿主无 ctx.on 静默降级 / 事件回调不依赖父轮次存活 / 零新增 LLM 会话。

const OVERWRITE_NOTE = "本文件由机器生成，下次写入整体覆盖";

function createHarness({ providers = ["spawn"], withOn = true, withSubagents = true }: {
  providers?: string[];
  withOn?: boolean;
  withSubagents?: boolean;
} = {}) {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g374-host-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const events: Record<string, Function[]> = {};
  const capturedRequests: any[] = [];
  const registeredTools: any[] = [];

  const ctx: any = {
    get: (name: string) => {
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents" && withSubagents) {
        return {
          list: () => providers,
          getProvider: (n: string) => (providers.includes(n) ? { prepareContinuable: () => {} } : {}),
          startContinuable: async (opts: any) => {
            capturedRequests.push(opts);
            return { childId: "child-fixed-1", parentSessionId: "sess-super" };
          },
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    tools: { register: (def: any) => { registeredTools.push(def); return () => {}; }, get: () => ({}) },
  };
  if (withOn) {
    ctx.on = (name: string, fn: Function) => {
      (events[name] = events[name] ?? []).push(fn);
      return () => {};
    };
  }

  apply(ctx, { root });
  const toolsByName = new Map(registeredTools.map((t: any) => [t.name, t]));
  const execContext = {
    agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-exec" } },
    signal: new AbortController().signal,
  };
  const emit = (name: string, info: any) => {
    for (const fn of events[name] ?? []) fn(info);
    return (events[name] ?? []).length;
  };
  return { ws, root, toolsByName, execContext, capturedRequests, emit, events };
}

function prepare(h: ReturnType<typeof createHarness>) {
  writeFileSync(join(h.root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
  const goal = createGoal(h.root, { title: "F1 截获", version: "v1.0", actor: "human:gui" });
  setCriteria(h.root, goal, ["判据 1"], "human:gui");
  return { goal, dir: dirname(findGoalFile(h.root, goal)) };
}

function dispatch(h: ReturnType<typeof createHarness>, goal: string) {
  return h.toolsByName.get("graph_start_attempt")!.execute(
    { goal, attempt_brief: "F1 派发 action" },
    h.execContext,
  );
}

function resultsEvents(root: string, name: string) {
  return readEvents(root).filter((e) => e.event === name);
}

// ============================================================================
// 判据 1（零 token）+ 判据 2（事件回调侧落盘）
// ============================================================================

test("g-374 F1+F6：零 token——派发链路无新增 LLM 调用/会话，除报文骨架尾注外注入文本不含任何摘要指令", async () => {
  const h = createHarness();
  const { goal } = prepare(h);
  const res = await dispatch(h, goal);

  assert.ok(res.child_id, "派发成功并绑定 child");
  assert.equal(h.capturedRequests.length, 1, "一次派发只产生一次子代理会话（无额外 LLM 调用）");
  const prompt = h.capturedRequests[0].request.prompt[0].text;
  // F6：注入文本尾部新增「交回报文骨架」尾注块（单一真源 core/ops.ts），该块**允许**提到 results.md；
  // 其余部分仍是「严禁把写总结塞进子代理 prompt」的零 token 语义 ⇒ 剥离尾注块后判定。
  const stripped = stripAttemptReportSkeleton(prompt);
  assert.equal(stripped.stripped, true, "注入文本必须含报文骨架尾注块（F6）");
  assert.doesNotMatch(stripped.text, /完成摘要|results-att|lastAssistantMessage|results\.md/,
    "剥离骨架尾注后，prompt 仍不得含任何「写总结」指令（零 token 硬判据）");

  // 事件到达不产生任何新的子代理会话
  h.emit("subagent/end", { id: "child-fixed-1", local: true, stopReason: "completed", lastAssistantMessage: [{ type: "text", text: "x" }] });
  assert.equal(h.capturedRequests.length, 1, "截获路径零新增 LLM 调用");
});

test("g-374 F1：截获与写入在事件回调侧完成——不依赖父轮次存活", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  const file = join(dir, `results-${res.attempt}.md`);

  // 父轮次（派发调用）已经**完全返回**，此时尚无结果文件
  assert.equal(existsSync(file), false, "派发期不得写结果文件（写入必须挂事件回调）");

  h.emit("subagent/end", {
    id: "child-fixed-1", local: true, stopReason: "completed",
    lastAssistantMessage: [{ type: "text", text: "子代理交付正文\n第二段" }],
  });

  assert.ok(existsSync(file), "父轮次已结束，事件到达仍必须落盘");
  const raw = readFileSync(file, "utf8");
  assert.ok(raw.includes("子代理交付正文\n第二段"), "内容 = 最后一条 assistant 文本块拼接");
  assert.ok(raw.includes("source: subagent/end"));
  assert.ok(raw.includes("child_id: child-fixed-1"), "info.id 为 durable childId = attempt.md 的 child_id");
  assert.ok(raw.includes(`attempt: ${res.attempt}`));
  assert.ok(raw.includes(OVERWRITE_NOTE));

  const evs = resultsEvents(h.root, "attempt.results_written");
  assert.equal(evs.length, 1);
  assert.equal(evs[0].details.child_id, "child-fixed-1");
  assert.equal(evs[0].details.source, "subagent/end");
  // attempt.md 的 child_id 与 info.id 逐字一致（归因 Map 的正确性前提）
  const attemptDoc = loadGoal(join(dir, "attempts", res.attempt, "attempt.md"));
  assert.equal(attemptDoc.meta.child_id, "child-fixed-1");
});

// ============================================================================
// 降级矩阵（card-fe88f5ef §5）
// ============================================================================

test("g-374 F1：事件到达但无 text 块 ⇒ 占位（no-output），不抛错", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  h.emit("subagent/end", { id: "child-fixed-1", local: true, stopReason: "completed", lastAssistantMessage: [] });
  const raw = readFileSync(join(dir, `results-${res.attempt}.md`), "utf8");
  assert.ok(raw.includes("placeholder: true"));
  assert.ok(raw.includes("reason: no-output"));
  assert.equal(resultsEvents(h.root, "attempt.results_written")[0].details.reason, "no-output");
});

test("g-374 F1：字段整体缺失 + stopReason=error（在线实测的「无输出」形状）⇒ 占位 stop-error", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  // 探针实测形状：stopReason=error 且 lastAssistantMessage **字段整体缺失**（非空数组）
  h.emit("subagent/end", { id: "child-fixed-1", local: true, stopReason: "error" });
  const raw = readFileSync(join(dir, `results-${res.attempt}.md`), "utf8");
  assert.ok(raw.includes("stop_reason: error"));
  assert.ok(raw.includes("placeholder: true"));
  assert.ok(raw.includes("reason: stop-error"));
});

test("g-374 F1：特性探测——payload 完全不含 g-374 载荷（无字段且无 stopReason）⇒ 静默跳过", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  const file = join(dir, `results-${res.attempt}.md`);
  // 不抛错
  assert.doesNotThrow(() => h.emit("subagent/end", { id: "child-fixed-1", local: true }));
  assert.equal(existsSync(file), false, "宿主流未提供该载荷 ⇒ 不写文件");
  assert.equal(resultsEvents(h.root, "attempt.results_written").length, 0);
  assert.equal(resultsEvents(h.root, "attempt.results_skipped").length, 0, "已登记 child 不做无意义留痕");
});

test("g-374 F1/F3：Map miss（宿主重启冷恢复）⇒ 不猜归属、不写文件、不抛错，仅 stderr 留痕（不污染看板事件流）", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  await dispatch(h, goal);
  const chunks: string[] = [];
  const orig = process.stderr.write;
  (process.stderr as any).write = (c: any) => { chunks.push(String(c)); return true; };
  try {
    assert.doesNotThrow(() => h.emit("subagent/end", {
      id: "child-unknown-cold-restore", local: true, stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: "不属于任何已知 attempt" }],
    }));
  } finally {
    (process.stderr as any).write = orig;
  }
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith("results-")), [], "Map miss 绝不写文件");
  assert.equal(resultsEvents(h.root, "attempt.results_written").length, 0);
  // g-374 F3（F1 复核注记③）：对所有非 attempt 子代理记 attempt.results_skipped ⇒ 事件流噪声无界增长
  // 且不可归因到目标。契约收敛为**纯 stderr**：诊断保留，看板事件流零写入。
  assert.equal(resultsEvents(h.root, "attempt.results_skipped").length, 0, "不得污染事件流（降级为纯 stderr）");
  assert.ok(chunks.join("").includes("child-unknown-cold-restore"), "必须留 stderr 诊断（可排查）");
  assert.ok(chunks.join("").includes("未登记"), "stderr 文案需指出归属未登记");
});

test("g-374 F1：非 continuable（local=false）事件跳过，不写文件", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  await dispatch(h, goal);
  h.emit("subagent/end", { id: "child-fixed-1", local: false, stopReason: "completed", lastAssistantMessage: [{ type: "text", text: "x" }] });
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith("results-")), []);
});

test("g-374：目标已交付后迟到的 subagent/end 不得回写 aborted 结果", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  const goalFile = findGoalFile(h.root, goal);
  const goalDoc = loadGoal(goalFile);
  goalDoc.meta.status = "delivered";
  saveGoal(goalFile, goalDoc);

  h.emit("subagent/end", {
    id: "child-fixed-1", local: true, stopReason: "aborted",
    lastAssistantMessage: [{ type: "text", text: "迟到的取消结果" }],
  });

  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith("results-")), [], "终态目标不得生成迟到结果占位");
  const attempt = loadGoal(join(dir, "attempts", res.attempt, "attempt.md"));
  assert.equal(attempt.meta.result, "pending", "迟到事件不得把 attempt 改成 failed");
  const skipped = resultsEvents(h.root, "attempt.results_skipped");
  assert.equal(skipped.at(-1)?.details?.reason, "goal_terminal_before_child_end");
});

test("g-374 F1：真实结果已落盘后，迟到的占位/异常回调不得覆盖证据", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  const file = join(dir, `results-${res.attempt}.md`);

  h.emit("subagent/end", {
    id: "child-fixed-1", local: true, stopReason: "completed",
    lastAssistantMessage: [{ type: "text", text: "真实交付证据" }],
  });
  const before = readFileSync(file, "utf8");
  assert.match(before, /placeholder: false/);

  // Simulate a late teardown callback from the same child.
  h.emit("subagent/end", {
    id: "child-fixed-1", local: true, stopReason: "aborted",
    lastAssistantMessage: [],
  });

  assert.equal(readFileSync(file, "utf8"), before, "异常占位不得覆盖真实结果");
  const skipped = resultsEvents(h.root, "attempt.results_skipped");
  assert.equal(skipped.at(-1)?.details?.reason, "existing-real-results-kept");
  const attempt = loadGoal(join(dir, "attempts", res.attempt, "attempt.md"));
  assert.equal(attempt.meta.result, "completed", "迟到回调不得把已完成 attempt 改成 failed");
});

// ============================================================================
// 多 epoch last-wins / 截断
// ============================================================================

test("g-374 F1：多 epoch（同 childId 再次 end）⇒ last-wins 覆盖同一文件，事件累加", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  const file = join(dir, `results-${res.attempt}.md`);
  h.emit("subagent/end", { id: "child-fixed-1", local: true, stopReason: "completed", lastAssistantMessage: [{ type: "text", text: "epoch-1" }] });
  h.emit("subagent/end", { id: "child-fixed-1", local: true, stopReason: "completed", lastAssistantMessage: [{ type: "text", text: "epoch-2" }] });
  const raw = readFileSync(file, "utf8");
  assert.ok(raw.includes("epoch-2") && !raw.includes("epoch-1"), "last-wins");
  assert.equal(resultsEvents(h.root, "attempt.results_written").length, 2, "每次写入都追加事件");
});

test("g-374 F1：超长输出 ⇒ 64 KiB 截断，文件头 + 事件双标注", async () => {
  const h = createHarness();
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  h.emit("subagent/end", {
    id: "child-fixed-1", local: true, stopReason: "completed",
    lastAssistantMessage: [{ type: "text", text: "字".repeat(40000) }], // 120000 字节 > 64 KiB
  });
  const raw = readFileSync(join(dir, `results-${res.attempt}.md`), "utf8");
  assert.ok(raw.includes("truncated: true"));
  assert.ok(raw.includes("已截断"));
  assert.ok(!raw.includes("\uFFFD"), "不得切坏多字节字符");
  assert.equal(resultsEvents(h.root, "attempt.results_written")[0].details.truncated, true);
});

// ============================================================================
// child_error 三类占位之一（无子代理 ⇒ 永远不会有 subagent/end）
// ============================================================================

test("g-374 F1：child_error——无可用 provider ⇒ 写 source=child_error 占位 + 事件", async () => {
  const h = createHarness({ providers: [] });
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  assert.equal(res.child_id, null);
  assert.ok(res.child_error, "返回 child_error 可操作提示");
  const file = join(dir, `results-${res.attempt}.md`);
  assert.ok(existsSync(file), "无子代理也必须写占位（禁静默跳过）");
  const raw = readFileSync(file, "utf8");
  assert.ok(raw.includes("source: child_error"));
  assert.ok(raw.includes("placeholder: true"));
  assert.equal(resultsEvents(h.root, "attempt.results_written")[0].details.source, "child_error");
});

test("g-374 F1：child_error——subagents 服务不可用（child_error 为 null 的易漏分支）同样写占位", async () => {
  const h = createHarness({ withSubagents: false });
  const { goal, dir } = prepare(h);
  const res = await dispatch(h, goal);
  assert.equal(res.child_id, null);
  // 该分支 child_error 恒为 null（历史易漏），只能靠 note 区分
  assert.equal(res.child_error, undefined, "此分支 child_error 为空（工具面省略 falsy）");
  assert.equal(res.note, "subagents 服务不可用或无调用 agent，attempt 仅本地创建");
  assert.ok(existsSync(join(dir, `results-${res.attempt}.md`)), "必须写占位");
  assert.equal(resultsEvents(h.root, "attempt.results_written")[0].details.source, "child_error");
});

// ============================================================================
// 判据 6：宿主兼容下界——旧宿主无 ctx.on ⇒ 静默降级（不写文件、不抛错、不影响既有功能）
// ============================================================================

test("g-374 F1：旧宿主无 ctx.on ⇒ 不注册、不写文件、不抛错、派发与既有功能不变", async () => {
  const h = createHarness({ withOn: false });
  const { goal, dir } = prepare(h);
  assert.equal(Object.keys(h.events).length, 0, "无 ctx.on ⇒ 不得注册任何监听");
  const res = await dispatch(h, goal);
  assert.ok(res.child_id, "派发路径不受影响");
  assert.equal(h.capturedRequests.length, 1);
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith("results-")), [], "旧宿主不写文件");
  assert.equal(resultsEvents(h.root, "attempt.results_written").length, 0);
  assert.equal(resultsEvents(h.root, "attempt.results_skipped").length, 0, "完全静默");
});

test("g-374 F1：事件回调对畸形 payload 健壮——绝不抛出（不得打断子代理结算）", async () => {
  const h = createHarness();
  const { goal } = prepare(h);
  await dispatch(h, goal);
  for (const bad of [undefined, null, {}, { id: 123 }, { id: "child-fixed-1" }, { id: "child-fixed-1", lastAssistantMessage: "not-array" }]) {
    assert.doesNotThrow(() => h.emit("subagent/end", bad), `畸形 payload 不得抛出：${JSON.stringify(bad)}`);
  }
});

for (const structured of [true, false]) {
  test(`主管结束回调：${structured ? "结构化动作恢复阻塞" : "无结构化回复保留阻塞"}，且不依赖回调外层作用域`, async () => {
    const h = createHarness();
    const { goal } = prepare(h);
    const file = findGoalFile(h.root, goal);
    const doc = loadGoal(file);
    doc.meta.status = "blocked";
    doc.meta.blocked_from = "planning";
    doc.meta.blocked_reason = "同一验收失败连续3次，交由主管重新规划";
    saveGoal(file, doc);
    const control = h.toolsByName.get("graph_ap_control")!;
    const result = await control.execute({ action: "manager_run", workspace: h.ws }, h.execContext);
    assert.equal(result.ok, true);
    h.emit("subagent/end", { id: result.child_id, local: true, lastAssistantMessage: [{ type: "text", text: structured
      ? JSON.stringify({ recommendations: [], links: [], blockedActions: [{ goal, action: "transition", to: "planning", reason: "改变方案后再验证" }] })
      : "未提供结构化回复" }] });
    assert.equal(readEvents(h.root).filter(e => e.event === "autopilot.manager_text_apply_failed").length, 0);
    assert.equal(loadGoal(file).meta.status, structured ? "planning" : "blocked", "没有主管的有效决定，失败任务不能凭无效回复自动放行");
    assert.ok(readEvents(h.root).some(e => e.event === (structured ? "autopilot.manager_blocked_actions_applied" : "autopilot.semantic_replan_requested")));
  });
}

test("主管阻塞归档决定可落实，且保留历史，不宣称交付", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "planning"; doc.meta.blocked_reason = "已确认不在当前项目范围"; saveGoal(file, doc);
  const result = await h.toolsByName.get("graph_ap_control")!.execute({ action: "manager_run", workspace: h.ws }, h.execContext);
  h.emit("subagent/end", { id: result.child_id, local: true, lastAssistantMessage: [{ type: "text", text: JSON.stringify({ blockedActions: [{ goal, action: "archive", reason: "取消无关范围" }] }) }] });
  const archived = loadGoal(findGoalFile(h.root, goal));
  assert.equal(archived.meta.archived, true);
  assert.notEqual(archived.meta.status, "delivered");
  assert.ok(readEvents(h.root).some(e => e.event === "autopilot.manager_blocked_actions_applied"));
});

test("主管不能通过归档放过未交付前置，拒绝原因必须可见", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const downstream = createGoal(h.root, { title: "依赖该成果", version: "v1.0", actor: "test" });
  addLink(h.root, { from: goal, to: downstream, kind: "end" }, "test");
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "planning"; doc.meta.blocked_reason = "缺输入"; saveGoal(file, doc);
  const result = await h.toolsByName.get("graph_ap_control")!.execute({ action: "manager_run", workspace: h.ws }, h.execContext);
  h.emit("subagent/end", { id: result.child_id, local: true, lastAssistantMessage: [{ type: "text", text: JSON.stringify({ blockedActions: [{ goal, action: "archive", reason: "忽略前置" }] }) }] });
  assert.equal(loadGoal(file).meta.status, "blocked"); assert.notEqual(loadGoal(file).meta.archived, true);
  assert.equal(linkGateReport(h.root, downstream).blocked, true);
  assert.ok(readEvents(h.root).some(e => e.event === "autopilot.manager_blocked_action_failed" && /下游前置/.test(String(e.details?.error))));
});


test("主管拆解阻塞：未明确恢复状态时保留阻塞和原目标交付门禁", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const next = createGoal(h.root, { title: "等待原目标验收", version: "v1.0", actor: "test" });
  addLink(h.root, { from: goal, to: next, kind: "end" }, "test");
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "范围太大，需要拆解"; saveGoal(file, doc);
  const result = await h.toolsByName.get("graph_ap_control")!.execute({ action: "manager_run", workspace: h.ws }, h.execContext);
  h.emit("subagent/end", { id: result.child_id, local: true, lastAssistantMessage: [{ type: "text", text: JSON.stringify({ blockedActions: [{ goal, action: "decompose", reason: "分阶段验证", instruction: "先补接口单测，再补端到端冒烟；每步附命令与输出，最后统一验收。" }] }) }] });
  assert.equal(loadGoal(file).meta.status, "blocked");
  assert.match(readGoalDirective(h.root, goal) ?? "", /先补接口单测/);
  assert.equal(linkGateReport(h.root, next).blocked, true);
  assert.ok(readEvents(h.root).some(e => e.event === "autopilot.manager_blocked_actions_applied"));
});

test("重复或更新主管拆解方案时保留用户指令，且不会无限追加", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const next = createGoal(h.root, { title: "等待原目标验收", version: "v1.0", actor: "test" });
  addLink(h.root, { from: goal, to: next, kind: "end" }, "test");
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  setGoalDirective(h.root, goal, "用户约束：保留现有配置。", "human:gui");
  const applyPlan = async (instruction: string) => h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", reason: "等待输入", instruction }],
  }, h.execContext);
  assert.equal((await applyPlan("先核验输入，再补测试。")).ok, true);
  const first = readGoalDirective(h.root, goal);
  const firstEventCount = resultsEvents(h.root, "goal.directive_set").length;
  assert.equal((await applyPlan("先核验输入，再补测试。")).ok, true);
  assert.equal(readGoalDirective(h.root, goal), first, "相同方案应幂等");
  assert.equal(resultsEvents(h.root, "goal.directive_set").length, firstEventCount, "相同方案不应重复写指令事件");
  assert.equal((await applyPlan("核验输入后执行新验证。")).ok, true);
  const current = readGoalDirective(h.root, goal) ?? "";
  assert.match(current, /用户约束：保留现有配置/);
  assert.match(current, /核验输入后执行新验证/);
  assert.doesNotMatch(current, /先核验输入，再补测试/);
  assert.equal(loadGoal(file).meta.status, "blocked");
  assert.equal(linkGateReport(h.root, next).blocked, true);
});

test("主管更新方案时保留用户在旧方案前后加入的文字", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  const applyPlan = (instruction: string) => h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction }],
  }, h.execContext);
  setGoalDirective(h.root, goal, "用户原始约束", "human:gui");
  await applyPlan("原主管方案");
  const current = readGoalDirective(h.root, goal) ?? "";
  setGoalDirective(h.root, goal, `${current}\n\n用户随后补充：保留备份。`, "human:gui");
  await applyPlan("新主管方案");
  const updated = readGoalDirective(h.root, goal) ?? "";
  assert.match(updated, /用户原始约束/);
  assert.match(updated, /用户随后补充：保留备份/);
  assert.match(updated, /新主管方案/);
  assert.doesNotMatch(updated, /原主管方案/);
});

test("可证明由主管连续追加的旧方案先备份再收敛，用户前缀和事件历史保留", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  setGoalDirective(h.root, goal, "用户原有指令：不能覆盖配置。", "human:gui");
  for (const text of ["旧方案甲", "旧方案乙", "旧方案丙"]) {
    const previous = readGoalDirective(h.root, goal) ?? "";
    setGoalDirective(h.root, goal, `${previous}\n\n【主管拆解方案】${text}`, "system:autopilot");
  }
  const oldDirective = readGoalDirective(h.root, goal) ?? "";
  const beforeEvents = resultsEvents(h.root, "goal.directive_set").length;
  const result = await h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction: "新方案：等待输入后验证。" }],
  }, h.execContext);
  assert.equal(result.ok, true);
  const updated = readGoalDirective(h.root, goal) ?? "";
  assert.match(updated, /用户原有指令：不能覆盖配置/);
  assert.match(updated, /新方案：等待输入后验证/);
  assert.doesNotMatch(updated, /旧方案甲|旧方案乙|旧方案丙/);
  const backup = readdirSync(dirname(file)).find(name => /^manager-directive-history-[a-f0-9]{64}\.txt$/.test(name));
  assert.ok(backup, "旧指令必须先保留独立备份");
  assert.equal(readFileSync(join(dirname(file), backup), "utf8"), oldDirective);
  const events = resultsEvents(h.root, "goal.directive_set");
  assert.equal(events.length, beforeEvents + 1);
  assert.ok(events.some(e => e.details.directive === oldDirective), "旧事件历史应完整保留");
  assert.equal(loadGoal(file).meta.status, "blocked");
});

test("不能证明来源的旧指令保持原样，主管方案只附加独立的新内容", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  const userText = "用户手写约束\n\n【主管拆解方案】这是用户自己保留的文字。";
  setGoalDirective(h.root, goal, userText, "human:gui");
  const result = await h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction: "新的主管建议。" }],
  }, h.execContext);
  assert.equal(result.ok, true);
  assert.ok((readGoalDirective(h.root, goal) ?? "").startsWith(userText));
  assert.equal(readdirSync(dirname(file)).filter(name => name.startsWith("manager-directive-history-")).length, 0);
});

test("用户复制了主管方案时，相同方案不得因多处匹配再次增长", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  const applyPlan = () => h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction: "不重复的方案" }],
  }, h.execContext);
  await applyPlan();
  const first = readGoalDirective(h.root, goal) ?? "";
  setGoalDirective(h.root, goal, `${first}\n\n用户复制保留：\n\n${first}`, "human:gui");
  const userText = readGoalDirective(h.root, goal);
  await applyPlan();
  await applyPlan();
  assert.equal(readGoalDirective(h.root, goal), userText, "同一方案存在多次时保持原文，不继续追加");
});

test("旧方案备份发生冲突时保留原指令并向主管返回错误", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  setGoalDirective(h.root, goal, "用户指令", "human:gui");
  for (const text of ["旧一", "旧二"]) {
    setGoalDirective(h.root, goal, `${readGoalDirective(h.root, goal)}\n\n【主管拆解方案】${text}`, "system:autopilot");
  }
  const old = readGoalDirective(h.root, goal) ?? "";
  const hash = createHash("sha256").update(old, "utf8").digest("hex");
  const backup = join(dirname(file), `manager-directive-history-${hash}.txt`);
  writeFileSync(backup, "已存在的不同内容", "utf8");
  const result = await h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction: "新建议" }],
  }, h.execContext);
  assert.equal(result.ok, false);
  assert.equal(readGoalDirective(h.root, goal), old);
  assert.equal(readFileSync(backup, "utf8"), "已存在的不同内容");
  assert.ok(readEvents(h.root).some(e => e.event === "autopilot.manager_blocked_action_failed"));
});

test("目标文件被人工直接修改后，旧事件链不能覆盖该修改", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  setGoalDirective(h.root, goal, "用户指令", "human:gui");
  for (const text of ["旧一", "旧二"]) {
    setGoalDirective(h.root, goal, `${readGoalDirective(h.root, goal)}\n\n【主管拆解方案】${text}`, "system:autopilot");
  }
  const modified = loadGoal(file);
  modified.body = modified.body.replace("【主管拆解方案】旧二", "【主管拆解方案】旧二（用户直接补充）");
  saveGoal(file, modified);
  const userText = readGoalDirective(h.root, goal) ?? "";
  const result = await h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction: "新建议" }],
  }, h.execContext);
  assert.equal(result.ok, true);
  assert.ok((readGoalDirective(h.root, goal) ?? "").startsWith(userText));
  assert.match(readGoalDirective(h.root, goal) ?? "", /用户直接补充/);
  assert.equal(readdirSync(dirname(file)).filter(name => name.startsWith("manager-directive-history-")).length, 0);
});

test("主管更新时保留用户指令中的 HTML 注释", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "等待输入"; saveGoal(file, doc);
  setGoalDirective(h.root, goal, "用户指令\n\n<!-- 用户保留的隐藏备注 -->", "human:gui");
  const applyPlan = (instruction: string) => h.toolsByName.get("autopilot_manager_apply")!.execute({
    workspace: h.ws, blockedActions: [{ goal, action: "decompose", instruction }],
  }, h.execContext);
  await applyPlan("方案一");
  await applyPlan("方案二");
  assert.match(loadGoal(file).body, /<!-- 用户保留的隐藏备注 -->/);
  assert.match(readGoalDirective(h.root, goal) ?? "", /方案二/);
  assert.doesNotMatch(readGoalDirective(h.root, goal) ?? "", /方案一/);
});

test("主管拆解未给出执行方案：明确报错并保持阻塞", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const doc = loadGoal(file); doc.meta.status = "blocked"; doc.meta.blocked_from = "review"; doc.meta.blocked_reason = "缺方案"; saveGoal(file, doc);
  const result = await h.toolsByName.get("graph_ap_control")!.execute({ action: "manager_run", workspace: h.ws }, h.execContext);
  h.emit("subagent/end", { id: result.child_id, local: true, lastAssistantMessage: [{ type: "text", text: JSON.stringify({ blockedActions: [{ goal, action: "decompose", reason: "需要拆解" }] }) }] });
  assert.equal(loadGoal(file).meta.status, "blocked");
  assert.ok(readEvents(h.root).some(e => e.event === "autopilot.manager_blocked_action_failed" && /拆解/.test(String(e.details?.error))));
});


test("主管明确保持blocked时不得默认放行，指令和原因应持久化", async () => {
  const h = createHarness(); const { goal } = prepare(h); const file = findGoalFile(h.root, goal);
  const d = loadGoal(file); d.meta.status = "blocked"; d.meta.blocked_from = "review"; d.meta.blocked_reason = "等待外发授权"; saveGoal(file, d);
  const r = await h.toolsByName.get("graph_ap_control")!.execute({action:"manager_run",workspace:h.ws},h.execContext);
  h.emit("subagent/end", {id:r.child_id,local:true,lastAssistantMessage:[{type:"text",text:JSON.stringify({blockedActions:[{goal,action:"transition",to:"blocked",reason:"缺真实外发授权，继续阻塞",instruction:"仅整理授权后的验证步骤，未获授权禁止外发。"}]})}]});
  const meta=loadGoal(file).meta; assert.equal(meta.status,"blocked"); assert.equal(meta.blocked_from,"review"); assert.match(meta.blocked_reason,/缺真实外发授权/);
  assert.match(readGoalDirective(h.root,goal)??"",/未获授权禁止外发/);
  assert.ok(!readEvents(h.root).some(e=>e.event==="goal.transition"&&e.details?.from==="blocked"&&e.details?.to==="review"));
});

test("主管提供非法状态时明确拒绝，不默认解除阻塞", async () => {
  const h=createHarness(); const {goal}=prepare(h);const file=findGoalFile(h.root,goal);const d=loadGoal(file);d.meta.status="blocked";d.meta.blocked_from="review";d.meta.blocked_reason="等待方案";saveGoal(file,d);
  const r=await h.toolsByName.get("graph_ap_control")!.execute({action:"manager_run",workspace:h.ws},h.execContext);
  h.emit("subagent/end",{id:r.child_id,local:true,lastAssistantMessage:[{type:"text",text:JSON.stringify({blockedActions:[{goal,action:"transition",to:"unknown-status",reason:"错误输入"}]})}]});
  assert.equal(loadGoal(file).meta.status,"blocked");assert.ok(readEvents(h.root).some(e=>e.event==="autopilot.manager_blocked_action_failed"));
});
