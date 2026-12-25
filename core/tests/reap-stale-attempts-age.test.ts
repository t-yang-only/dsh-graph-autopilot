/**
 * [v0.45] 陈旧 attempt 自愈的**最小年龄保护**回归测试。
 *
 * 真 bug 背景（2026-10-05 实测）：子代理启动后要过一段时间才注册进 live registry，
 * 这期间 `isLive(childId)` 返回 false。`reapStaleAttempts` 原本**没有任何年龄判据**，
 * 于是刚派发的 attempt 被立刻判死（result=cancelled）、目标退回 planning 再派发 ——
 * 无限空转：g-002 派发 1 分钟后即被 reap，g-003 累积 18 个 attempt 全部 cancelled。
 * `autopilotStart` 早有「5 分钟 + attempt 已非 pending」双重保护，但定时器里的这个调用漏了，
 * 同一 bug 从另一入口复发。
 *
 * 本测试锚定：年轻 attempt 必须保留（kept），超过最小年龄才 reap；
 * dryRun 不受年龄限制（诊断用）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { init, createGoal, findGoalFile, loadGoal, saveGoal, transition, setCriteria } from "../ops.ts";
import { reapStaleAttempts } from "../autopilot.ts";
import {appendEvent} from '../events.ts';

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-reapage-"));
  init(dir);
  return dir;
}

for (const reason of ['blocked-child','review-rework']) {
  test(`已结束的${reason}需要新attempt，不能把旧结果反复送回评审`,()=>{
    const root=tmpRoot();const seeded=seedPendingAttempt(root,new Date(Date.now()-600_000).toISOString(),'child');
    const attempt=loadGoal(seeded.file);attempt.meta.result='completed';attempt.meta.status_state=reason==='blocked-child'?'blocked':'done';saveGoal(seeded.file,attempt);
    appendEvent(root,{actor:'test',event:'attempt.started',goal:seeded.goal,details:{attempt:'att-001'}});
    if(reason==='review-rework')appendEvent(root,{actor:'test',event:'autopilot.rework_requested',goal:seeded.goal,details:{unmet:['missing evidence']}});
    reapStaleAttempts(root,{isLive:()=>false,actor:'test',minAgeMs:0});
    assert.equal(loadGoal(findGoalFile(root,seeded.goal)).meta.status,'planning');
    reapStaleAttempts(root,{isLive:()=>false,actor:'test',minAgeMs:0});
    assert.equal(loadGoal(findGoalFile(root,seeded.goal)).meta.status,'planning');
  });
}

/** 造一个 in_progress 目标 + 一个 pending attempt（可指定 started_at 与 child_id）。 */
function seedPendingAttempt(root: string, startedAt: string, childId: string | null): { goal: string; attempt: string; file: string } {
  // createGoal 返回 id 字符串；setCriteria 会落盘判据并记录 criteria.confirmed（in_progress 的前置条件）
  const id = createGoal(root, { title: "reap 年龄保护夹具", version: "standalone", actor: "test" });
  setCriteria(root, id, ["夹具判据一条"], "test");
  transition(root, id, "in_progress", { force: true, actor: "test" });
  const goalFile = findGoalFile(root, id);
  const attDir = join(dirname(goalFile), "attempts", "att-001");
  mkdirSync(attDir, { recursive: true });
  const attFile = join(attDir, "attempt.md");
  const meta = {
    id: "att-001",
    goal: id,
    executor: "agent:executor",
    sandbox: "directory",
    started_at: startedAt,
    result: "pending",
    child_id: childId,
  };
  writeFileSync(attFile, `---\n${JSON.stringify(meta, null, 2)}\n---\n\n# 夹具 attempt\n`, "utf8");
  return { goal: id, attempt: "att-001", file: attFile };
}

test("已完成的当前执行记录进入评审，不被孤儿恢复反复退回规划", () => {
  const root = tmpRoot();
  const { goal, file } = seedPendingAttempt(root, new Date(Date.now() - 600_000).toISOString(), "child-completed");
  const attempt = loadGoal(file);
  attempt.meta.result = "completed";
  saveGoal(file, attempt);
  const result = reapStaleAttempts(root, { isLive: () => false, actor: "test" });
  assert.equal(result.reaped.length, 0);
  assert.equal(loadGoal(findGoalFile(root, goal)).meta.status, "review");
  assert.notEqual(loadGoal(findGoalFile(root, goal)).meta.status, "delivered");
});

test("v0.45：刚派发（1 分钟）的 pending attempt 不被 reap —— 子代理可能还在注册", () => {
  const root = tmpRoot();
  const { file } = seedPendingAttempt(root, new Date(Date.now() - 60_000).toISOString(), "child-young");
  // isLive 恒 false 模拟「注册还没完成」的窗口
  const res = reapStaleAttempts(root, { isLive: () => false, actor: "test" });
  assert.equal(res.reaped.length, 0, `年轻 attempt 不应被 reap，实际 reap 了 ${res.reaped.length} 个`);
  assert.equal(res.kept.length, 1, "年轻 attempt 应进入 kept");
  assert.equal(String(loadGoal(file).meta.result ?? ""), "pending", "attempt.md 必须仍是 pending");
});

test("v0.45：超过最小年龄（6 分钟）且子代理已消失 → 正常 reap 并复位目标", () => {
  const root = tmpRoot();
  const { file, goal } = seedPendingAttempt(root, new Date(Date.now() - 6 * 60_000).toISOString(), "child-old");
  const res = reapStaleAttempts(root, { isLive: () => false, actor: "test" });
  assert.equal(res.reaped.length, 1, "超龄且子代理已消失应被 reap");
  assert.equal(String(loadGoal(file).meta.result ?? ""), "cancelled");
  assert.equal(String(loadGoal(findGoalFile(root, goal)).meta.status ?? ""), "planning", "无 pending 后目标应退回 planning");
});

test("v0.45：minAgeMs 可显式覆盖（0 = 关闭年龄保护，回到旧行为，供诊断/测试）", () => {
  const root = tmpRoot();
  const { file } = seedPendingAttempt(root, new Date(Date.now() - 30_000).toISOString(), "child-x");
  const res = reapStaleAttempts(root, { isLive: () => false, actor: "test", minAgeMs: 0 });
  assert.equal(res.reaped.length, 1, "minAgeMs=0 时年轻 attempt 也应被 reap");
  assert.equal(String(loadGoal(file).meta.result ?? ""), "cancelled");
});

test("v0.45：dryRun 不受年龄限制（诊断要看到真实待收尾清单）", () => {
  const root = tmpRoot();
  seedPendingAttempt(root, new Date(Date.now() - 10_000).toISOString(), "child-y");
  const res = reapStaleAttempts(root, { isLive: () => false, actor: "test", dryRun: true });
  assert.equal(res.reaped.length, 1, "dryRun 应如实报告（不写盘但列入 reaped）");
  assert.equal(res.reaped[0].child_id, "child-y");
});

test("v0.45：子代理仍在 live registry → 永不 reap（无论年龄）", () => {
  const root = tmpRoot();
  const { file } = seedPendingAttempt(root, new Date(Date.now() - 60 * 60_000).toISOString(), "child-live");
  const res = reapStaleAttempts(root, { isLive: (cid) => cid === "child-live", actor: "test" });
  assert.equal(res.reaped.length, 0, "live 子代理的 attempt 绝不能被 reap");
  assert.equal(String(loadGoal(file).meta.result ?? ""), "pending");
});

test("v0.65.23：恢复连续失败三次后阻塞目标，停止原样重派", () => {
  const root = tmpRoot();
  const seeded = seedPendingAttempt(root, new Date(Date.now() - 10 * 60_000).toISOString(), "child-1");
  const goalFile = findGoalFile(root, seeded.goal);
  const attemptsDir = dirname(seeded.file);
  for (let i = 2; i <= 3; i++) {
    const file = join(dirname(attemptsDir), `att-${String(i).padStart(3, "0")}`, "attempt.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `---\n${JSON.stringify({ id: `att-${i}`, goal: seeded.goal, result: "cancelled", reap_reason: "stale-attempt-reaped（重启后子代理已消失）" })}\n---\n`, "utf8");
  }
  const res = reapStaleAttempts(root, { isLive: () => false, actor: "test", minAgeMs: 0 });
  assert.equal(res.reaped.length, 1);
  const goal = loadGoal(goalFile).meta;
  assert.equal(String(goal.status), "blocked");
  assert.match(String(goal.blocked_reason), /连续 3 次/);
});

test("v0.65.48：机械阻塞必须同时记录 blocked_from，否则状态机永远无法解除", () => {
  const root = tmpRoot();
  const seeded = seedPendingAttempt(root, new Date(Date.now() - 10 * 60_000).toISOString(), "child-1");
  const goalFile = findGoalFile(root, seeded.goal);
  const attemptsDir = dirname(seeded.file);
  for (let i = 2; i <= 3; i++) {
    const file = join(dirname(attemptsDir), `att-${String(i).padStart(3, "0")}`, "attempt.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `---\n${JSON.stringify({ id: `att-${i}`, goal: seeded.goal, result: "cancelled", reap_reason: "stale-attempt-reaped（重启后子代理已消失）" })}\n---\n`, "utf8");
  }
  reapStaleAttempts(root, { isLive: () => false, actor: "test", minAgeMs: 0 });
  const goal = loadGoal(goalFile).meta;
  assert.equal(String(goal.status), "blocked");
  // 没有 blocked_from 时 machine.assertTransition 会抛
  // 「blocked 状态缺少 blocked_from，无法解除」⇒ 这类阻塞永远救不回来（实测 blockerGuard 57 次零恢复）。
  assert.equal(String(goal.blocked_from ?? ""), "in_progress", "机械阻塞必须记录原状态，解除阻塞才有合法目标");
  // 反向对照：解除阻塞必须真的成功，且回到 in_progress。
  transition(root, seeded.goal, "in_progress", { actor: "test", force: true, reason: "自愈解除" });
  assert.equal(String(loadGoal(goalFile).meta.status ?? ""), "in_progress");
});

test("v0.65.50：无新 attempt 消失时不得再判 blocked（否则自愈与 reap 每分钟互搏）", () => {
  const root = tmpRoot();
  const seeded = seedPendingAttempt(root, new Date(Date.now() - 10 * 60_000).toISOString(), "child-1");
  const goalFile = findGoalFile(root, seeded.goal);
  const attemptsDir = dirname(seeded.file);
  for (let i = 2; i <= 3; i++) {
    const file = join(dirname(attemptsDir), `att-${String(i).padStart(3, "0")}`, "attempt.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `---\n${JSON.stringify({ id: `att-${i}`, goal: seeded.goal, result: "cancelled", reap_reason: "stale-attempt-reaped（重启后子代理已消失）" })}\n---\n`, "utf8");
  }
  // 第一轮：真的收尾了 attempt ⇒ 按预算判 blocked（既有行为）
  reapStaleAttempts(root, { isLive: () => false, actor: "test", minAgeMs: 0 });
  assert.equal(String(loadGoal(goalFile).meta.status), "blocked");
  // 自愈放回 in_progress
  transition(root, seeded.goal, "in_progress", { actor: "test", force: true, reason: "自愈解除" });
  // 第二轮：没有 pending attempt 可收尾 ⇒ 不得仅凭历史计数再次判 blocked
  const second = reapStaleAttempts(root, { isLive: () => false, actor: "test", minAgeMs: 0 });
  assert.equal(second.reaped.length, 0, "没有可收尾的 pending attempt");
  assert.equal(
    String(loadGoal(goalFile).meta.status),
    "planning",
    "无新 attempt 消失时不得再阻塞；且既然没有在跑的 attempt，就应该复位 planning 重新可派发",
  );
});

test("v0.65.52：in_progress 但已无任何 pending attempt 时必须复位 planning（否则泳道永久卡死）", () => {
  const root = tmpRoot();
  const seeded = seedPendingAttempt(root, new Date(Date.now() - 10 * 60_000).toISOString(), "");
  const goalFile = findGoalFile(root, seeded.goal);
  // 先变成「已收尾」状态：attempt 非 pending，且目标仍是 in_progress（没有绑定子代理）。
  const d = loadGoal(seeded.file);
  d.meta.result = "cancelled";
  d.meta.reap_reason = "stale-attempt-reaped（重启后子代理已消失）";
  saveGoal(seeded.file, d);
  assert.equal(String(loadGoal(goalFile).meta.status), "in_progress", "前置：目标仍在 in_progress");

  const res = reapStaleAttempts(root, { isLive: () => false, actor: "test", minAgeMs: 0 });
  assert.equal(res.reaped.length, 0, "没有 pending attempt 可收尾");
  assert.equal(
    String(loadGoal(goalFile).meta.status),
    "planning",
    "没有在跑的 attempt 就不能继续占着 in_progress——否则 readiness 永远判「已在执行中」",
  );
});

for (const status of ["blocked", "review", "planning"]) {
  test(`非执行阶段${status}：陈旧pending可收尾，但目标状态和阻塞原因不变`, () => {
    const root = tmpRoot(); const seeded = seedPendingAttempt(root, new Date(Date.now() - 10 * 60_000).toISOString(), "gone-child");
    const f = findGoalFile(root, seeded.goal); const d = loadGoal(f);
    d.meta.status = status; d.meta.blocked_from = "review"; d.meta.blocked_reason = "等待主管决定"; saveGoal(f, d);
    const r = reapStaleAttempts(root, { isLive: () => false, actor: "test" });
    assert.equal(r.reaped.length, 1); assert.equal(loadGoal(seeded.file).meta.result, "cancelled");
    assert.equal(loadGoal(f).meta.status, status); assert.equal(loadGoal(f).meta.blocked_reason, "等待主管决定");
  });
}

test("非执行阶段存活或状态未知的子代理不能被收尾", () => {
  for (const live of [true, null, undefined]) {
    const root = tmpRoot(); const seeded = seedPendingAttempt(root, new Date(Date.now() - 10 * 60_000).toISOString(), "uncertain-child");
    const f = findGoalFile(root, seeded.goal); const d = loadGoal(f); d.meta.status = "blocked"; saveGoal(f, d);
    const r = reapStaleAttempts(root, { isLive: () => live, actor: "test" });
    assert.equal(r.reaped.length, 0); assert.equal(r.kept.length, 1); assert.equal(loadGoal(seeded.file).meta.result, "pending");
  }
});
