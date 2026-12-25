import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractManagerPayload, isPromptReceiptAccepted, successfulManagerToolApply } from "../autopilot.ts";
import { createHash } from "node:crypto";

function invalidEvents(turn: number, seq: number) {
  return [
    { type: "assistant/message", seq, data: { turn, message: { content: [{ type: "text", text: "请负责人选一个方案" }] } } },
    { type: "turn/end", seq: seq + 1, data: { turn, reason: { kind: "completed" } } },
  ];
}

test("跨主管实例的无效结果纠正预算不能重置导致循环", async () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("    const managerTurnApplied = new Map();");
  const end = source.indexOf("    const autopilotActor", start);
  assert.ok(start >= 0 && end > start);
  const corrections: any[] = [];
  const logs: any[] = [];
  const state: any = { managerResultRecovery: null };
  const children = new Map<string, string>([["root", "child-1"]]);
  const registry = new Map<string, any>([
    ["child-1", { root: "root", parentSessionId: "parent", resultRetryCount: 0 }],
    ["child-2", { root: "root", parentSessionId: "parent", resultRetryCount: 0 }],
  ]);
  const eventsByChild = new Map<string, any[]>([["child-1", invalidEvents(1, 1)], ["child-2", invalidEvents(1, 1)]]);
  const ctx = { get: (name: string) => name === "subagents"
    ? { prompt: async (request: any) => { corrections.push(request); return { messageId: "receipt" }; } }
    : ({ get: (id: string) => ({ session: { snapshotEvents: () => eventsByChild.get(id) ?? [] } }) }) };
  const build = new Function(
    "managerChildren", "ctx", "extractManagerPayload", "applyManagerResult", "applyManagerBlockedActions", "appendEvent", "managerChildIndex", "createHash", "isPromptReceiptAccepted", "successfulManagerToolApply", "readAutopilotState", "writeAutopilotState",
    source.slice(start, end) + "return flushManagerTurns;",
  );
  const flush = build(children, ctx, extractManagerPayload, () => ({}), () => [], (_root: string, event: any) => logs.push(event), registry, createHash, isPromptReceiptAccepted, successfulManagerToolApply, () => state, (_root: string, patch: any) => Object.assign(state, patch));

  // First manager instance consumes one correction budget.
  flush("root");
  await Promise.resolve();
  assert.equal(corrections.length, 1);
  assert.equal(registry.get("child-1").resultRetryCount, 1);

  // Host rebuilds the manager with a new child id; the old implementation resets the budget.
  children.set("root", "child-2");
  flush("root");
  await Promise.resolve();
  assert.equal(corrections.length, 2);

  // Same invalid response twice more should exhaust the workspace-level budget.
  const next = eventsByChild.get("child-2")!;
  next.push(...invalidEvents(2, 3));
  flush("root");
  await Promise.resolve();
  next.push(...invalidEvents(3, 5));
  flush("root");
  await Promise.resolve();

  assert.ok(corrections.length <= 3, `correction loop detected: ${corrections.length} retries`);
  assert.ok(logs.filter(e => e.event === "autopilot.manager_result_missing").length >= 3);
});
