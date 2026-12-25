import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");

test("shutdown recovery has a bounded same-blocker guard", () => {
  assert.match(source, /const priorRecovery = state\.shutdownRecovery \?\? state\.shutdown\.recovery \?\? \{\}/);
  assert.match(source, /const recoveryCooldownElapsed = !Number\.isFinite\(lastRecoveryAt\) \|\| Date\.now\(\) - lastRecoveryAt >= 10 \* 60_000/);
  assert.match(source, /Number\(priorRecovery\.attempts \?\? 0\) >= 3 && recoveryCooldownElapsed/);
  assert.match(source, /sameBlocker && attempts >= 3/);
  assert.match(source, /autopilot\.shutdown_recovery_suppressed/);
  assert.match(source, /const suppressionReason = sameBlocker && attempts >= 3 \? "same_blocker_budget" : "manager_still_live"/);
  const start = source.indexOf("let blockerFingerprint = blocked;");
  const end = source.indexOf("// Keep the recovery budget outside", start);
  assert.ok(start >= 0 && end > start);
  const fingerprint = source.slice(start, end);
  assert.match(fingerprint, /goal: blocked/);
  assert.match(fingerprint, /status: String\(meta\.status\)/);
  assert.match(fingerprint, /reason: meta\.blocked_reason/);
  assert.doesNotMatch(fingerprint, /updatedAt|updated_at/);
});

test("shutdown manager nudges do not repeat an unchanged recovery prompt", () => {
  assert.match(source, /const repeatAllowed = source !== "shutdown-recovery"/);
  assert.match(source, /changed \|\| \(repeatAllowed && cooldownElapsed\)/);
  assert.match(source, /managerNudgeBySource/);
  assert.match(source, /source !== "shutdown-recovery"/);
  assert.match(source, /ordinary manager tick overwrite the shutdown-recovery receipt/);
  assert.match(source, /const legacyFallback = \{ hash: state\.managerNudgeHash, at: state\.managerNudgeAt \}/);
  assert.match(source, /Older state files.*managerNudgeBySource/s);
});

test("semantic blocked recovery restarts its request budget after cooldown", () => {
  assert.match(source, /const cooldownElapsed = !Number\.isFinite\(last\) \|\| now - last >= 10 \* 60_000/);
  assert.match(source, /const nextCount = count >= 3 \? 1 : count \+ 1/);
  assert.match(source, /reset_after_cooldown: count >= 3/);
});

test("runner finalization is idempotent", () => {
  const start = source.indexOf("    function appendLaneFinishedOnce(root, r, reason, schedulerChild = false) {");
  const end = source.indexOf("\n    async function autopilotAdvance", start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  assert.match(body, /if \(r\.finished\) return;/);
  assert.match(body, /r\.finished = true;/);
  assert.match(body, /function appendLaneFinishedOnce\(root, r, reason, schedulerChild = false\)/);
  assert.match(body, /laneFinishReceipts/);
  assert.match(body, /now - prior\.at < 30_000/);
  assert.equal((body.match(/appendLaneFinishedOnce\(root, r, reason/g) ?? []).length, 3);
  assert.equal((body.match(/event: "autopilot\.lane_finished"/g) ?? []).length, 1);
  const scheduler = body.slice(body.indexOf("if (r.schedulerChild)"));
  assert.match(scheduler, /if \(r\.peers\?\.size\) return;\s*r\.finished = true;/);
});

test("advance skips already admitted lanes and rate-limits duplicate admission diagnostics", () => {
  assert.match(source, /runnersForRoot\(r\)\.some\(\(live\) => live\.version === tryLane\)/);
  assert.match(source, /dispatchDedupeNotices/);
  assert.match(source, /Date\.now\(\) - lastNotice >= 2 \* 60_000/);
});

test("shutdown suppression diagnostics are rate-limited per unchanged blocker", () => {
  assert.match(source, /const shutdownRecoveryNotices = new Map\(\)/);
  assert.match(source, /const suppressionReason = sameBlocker && attempts >= 3 \? "same_blocker_budget" : "manager_still_live"/);
  assert.match(source, /const noticeKey = `\$\{root\}\\u0000\$\{blockerFingerprint\}\\u0000\$\{suppressionReason\}\\u0000\$\{attempts\}`/);
  assert.match(source, /Date\.now\(\) - lastNotice >= 10 \* 60_000/);
  assert.match(source, /shutdownRecoveryNotices\.set\(noticeKey, Date\.now\(\)\)/);
});

test("re-enabling Graph preserves an explicitly configured workspace capacity", () => {
  const enable = source.slice(source.indexOf("const enableGraphSupervisor"), source.indexOf("const tools = ["));
  assert.doesNotMatch(enable, /concurrencyLimit:\s*6/);
  const taskboard = source.slice(source.indexOf('name: "graph_taskboard"'), source.indexOf('name: "graph_create_goal"'));
  assert.doesNotMatch(taskboard, /concurrencyLimit:\s*6/);
  const httpEnable = source.slice(source.indexOf('if (body.enable === true || body.takeover === true)'), source.indexOf('if (!Object.keys(patch).length)', source.indexOf('if (body.enable === true || body.takeover === true)')));
  assert.doesNotMatch(httpEnable, /patch\.concurrencyLimit\s*=\s*6/);
});

test("损坏的 autopilot 状态按工作区冷却诊断，不在定时器中无限刷屏", () => {
  assert.match(source, /const stateReadFailures = new Map\(\)/);
  assert.match(source, /const reportStateReadFailure = \(workspaceRoot, error\)/);
  assert.match(source, /now - prior\.at < 10 \* 60_000/);
  assert.match(source, /event: "autopilot\.state_read_failed"/);
  assert.match(source, /action: "repair_or_restore_snapshot"/);
  assert.match(source, /stateReadFailures\.set\(workspaceRoot/);
  assert.match(source, /if \(\/\^autopilot state unreadable \\\(\/\.test\(message\)\)/);
});

test("shutdown 完成会关闭 managerEnabled，避免停止状态伪装在线", () => {
  assert.match(source, /managerEnabled: false, shutdown: \{ \.\.\.current\.shutdown, phase: "forced"/);
  assert.match(source, /managerEnabled: false, shutdown: \{ \.\.\.current\.shutdown, phase: "stopped"/);
});

test("终止收尾工作区不再进入 60 秒恢复循环", () => {
  assert.match(source, /const terminalManagedState = \(state\) => Boolean\(/);
  assert.match(source, /\["stopped", "forced"\]\.includes\(String\(state\.shutdown\?\.phase/);
  assert.match(source, /if \(terminalManagedState\(readAutopilotState\(root\)\)\) continue;/);
  assert.match(source, /if \(terminalManagedState\(st\)\) \{\s*apKnownRoots\.delete\(r\);\s*continue;/s);
});

test("旧持久化开关残留时停止态仍是终止态", () => {
  const start = source.indexOf("const terminalManagedState =");
  const end = source.indexOf("  try {", start);
  assert.ok(start >= 0 && end > start);
  const terminalManagedState = new Function(source.slice(start, end).replace("const terminalManagedState =", "return"))();
  assert.equal(terminalManagedState({
    managerEnabled: true,
    advanceMode: false,
    steward: { enabled: false },
    shutdown: { phase: "stopped" },
  }), true);
  assert.equal(terminalManagedState({
    managerEnabled: true,
    advanceMode: false,
    steward: { enabled: false },
    shutdown: { phase: "forced" },
  }), true);
  assert.equal(terminalManagedState({
    managerEnabled: false,
    advanceMode: true,
    steward: { enabled: false },
    shutdown: { phase: "stopped" },
  }), false);
});

test("重启恢复不会被旧 runner intent 绕过停止态", () => {
  assert.match(source, /const shutdownPhase = String\(st\.shutdown\?\.phase \?\? ""\);/);
  assert.match(source, /const recoveryBlockedByShutdown = \["draining", "forcing", "stopped", "forced"\]\.includes\(shutdownPhase\);/);
  assert.match(source, /const managed = !recoveryBlockedByShutdown && \(st\.managerEnabled === true \|\| st\.advanceMode === true \|\| st\.steward\?\.enabled === true\);/);
  const start = source.indexOf("const recoveryBlockedByShutdown");
  const end = source.indexOf("manager:restart-recovery", start);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /recoveryBlockedByShutdown/);
});
