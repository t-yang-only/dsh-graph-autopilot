import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolveManagerPromptForDispatch } from "../manager-prompt-worker.ts";
import { managerWakeupSnapshot, managerWakeupDeadline } from "../autopilot.ts";

const source = readFileSync(
  process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url),
  "utf8",
);

function managerHarness() {
  const start = source.indexOf("  const spawnManagedManager = async ");
  const end = source.indexOf("  // A completed attempt with unchecked criteria", start);
  assert.ok(start >= 0 && end > start);

  const state: any = { managerNudgeBySource: {} };
  const events: any[] = [];
  const managerChildren = new Map<string, string>([["root", "child"]]);
  const managerChildIndex = new Map<string, any>();
  const managerNudgeStarts = new Map<string, Promise<boolean>>();
  let promptCalls = 0;
  let spawnCalls = 0;
  const ctx = {
    get(name: string) {
      if (name !== "subagents") return undefined;
      return {
        prompt: async () => {
          promptCalls++;
          return { messageId: `receipt-${promptCalls}` };
        },
      };
    },
  };
  const run = new Function(
    "resolveManagerPromptForDispatch", "managerPromptBuilder", "reserveManagerRecovery",
    "collectManagerTaskReplies", "spawnChild", "indexManagerChild", "managerChildIndex",
    "managerChildren", "observedManagerResults", "appendEvent", "captureAttemptResults",
    "subagentSpawnErrorText", "ctx", "managerNudgeStarts", "readAutopilotState",
    "writeAutopilotState", "createHash", "randomUUID", "isPromptReceiptAccepted",
    "readSupervisorSession", "managerWakeupSnapshot", "managerWakeupDeadline", "recordManagerWakeupFailure", "clearManagerWakeupSnapshot",
    source.slice(start, end) + "; return spawnManagedManager;",
  )(
    resolveManagerPromptForDispatch,
    { disposed: false },
    () => ({ allowed: true }),
    () => [],
    async () => {
      spawnCalls++;
      return { childId: "child", parentSessionId: "parent", deduped: true };
    },
    (id: string, entry: any) => managerChildIndex.set(id, entry),
    managerChildIndex,
    managerChildren,
    new WeakSet(),
    (_root: string, event: any) => events.push(event),
    () => {},
    (error: any) => String(error?.message ?? error),
    ctx,
    managerNudgeStarts,
    () => state,
    (_root: string, patch: any) => Object.assign(state, patch),
    createHash,
    () => "request-id",
    (receipt: any) => typeof receipt?.messageId === "string" && receipt.messageId.length > 0,
    () => null, managerWakeupSnapshot, managerWakeupDeadline, () => {}, () => {},
  );

  return { state, events, run, get promptCalls() { return promptCalls; }, get spawnCalls() { return spawnCalls; } };
}

test("持久化主管唤醒回执在重启后重放仍保持幂等，指纹变化才重新唤醒", async () => {
  const h = managerHarness();
  await h.run("graph:rec-manager(restart-recovery)", "同一恢复提示", {}, "root", "restart-recovery");
  assert.equal(h.promptCalls, 1);
  assert.equal(h.spawnCalls, 1);
  assert.equal(h.events.filter(e => e.event === "autopilot.manager_nudge_delivered").length, 1);
  assert.equal(h.events.filter(e => e.event === "autopilot.manager_wakeup_started").length, 1);

  // New host generation: the in-memory single-flight map is empty, but the
  // durable per-source receipt must prevent replaying the same prompt.
  await h.run("graph:rec-manager(restart-recovery)", "同一恢复提示", {}, "root", "restart-recovery");
  assert.equal(h.promptCalls, 1);
  assert.equal(h.spawnCalls, 2, "观察到存活主管可以去重，但不能重新投递相同提示");
  assert.equal(h.events.filter(e => e.event === "autopilot.manager_nudge_delivered").length, 1);
  assert.equal(h.events.filter(e => e.event === "autopilot.manager_wakeup_started").length, 1);

  await h.run("graph:rec-manager(restart-recovery)", "新的恢复证据", {}, "root", "restart-recovery");
  assert.equal(h.promptCalls, 2, "阻塞指纹变化后允许一次新的唤醒");
  assert.equal(h.events.filter(e => e.event === "autopilot.manager_wakeup_started").length, 2);
});

test("停止或强停后的迟到主管请求被抑制，不重新创建子代理", async () => {
  const h = managerHarness();
  h.state.shutdown = { phase: "stopped" };
  const stopped = await h.run("graph:rec-manager", "迟到请求", {}, "root", "tool:manager.run");
  assert.equal(stopped.suppressed, true);
  assert.equal(stopped.reason, "shutdown_terminal");
  assert.equal(h.spawnCalls, 0);
  assert.equal(h.promptCalls, 0);
  assert.ok(h.events.some(e => e.event === "autopilot.manager_wakeup_suppressed" && e.details?.phase === "stopped"));

  h.state.shutdown = { phase: "forced" };
  const forced = await h.run("graph:rec-manager", "迟到请求", {}, "root", "http:manager.run");
  assert.equal(forced.suppressed, true);
  assert.equal(forced.reason, "shutdown_terminal");
  assert.equal(h.spawnCalls, 0);
});

test("自动唤醒退避不阻止用户主动重试主管", async () => {
  const h = managerHarness();
  const entry = { attempts: 1, retryAt: new Date(Date.now() + 300_000).toISOString(), error: "unavailable" };
  h.state.managerWakeupBackoff = {
    "recommendation-scan": entry,
    "tool:manager.run": entry,
    "http:manager.run": entry,
  };
  const automatic = await h.run("graph:rec-manager(review)", "扫描", {}, "root", "recommendation-scan");
  assert.equal(automatic.reason, "manager_wakeup_backoff");
  assert.equal(h.spawnCalls, 0);

  await h.run("graph:rec-manager", "手动重试", {}, "root", "tool:manager.run");
  await h.run("graph:rec-manager", "页面手动重试", {}, "root", "http:manager.run");
  assert.equal(h.spawnCalls, 2, "explicit retries should reach the manager during automatic backoff");
});

test("源代码保留终止态守卫，避免绕过定时器入口重新打开主管", () => {
  const start = source.indexOf("  const spawnManagedManager = async ");
  const end = source.indexOf("      if ([\"blocked\", \"gatekeeper\", \"advance-stalled\", \"restart-recovery\"]", start);
  assert.ok(start >= 0 && end > start);
  const guard = source.slice(start, end);
  assert.match(guard, /terminalPhase/);
  assert.match(guard, /shutdown_terminal/);
  assert.match(guard, /phase: terminalPhase/);
  assert.match(guard, /return \{ childId: null, parentSessionId: null, suppressed: true/);
});
