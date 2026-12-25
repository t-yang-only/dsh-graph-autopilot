import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, mkdirSync, unlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {init} from "../ops.ts";
import {readEvents} from "../events.ts";
import {registerManagedWorkspace} from "../workspace-registry.ts";
import {readAutopilotState, writeAutopilotState, recordManagerWakeupFailure,
  managerWakeupSnapshot} from "../autopilot.ts";
import {apply} from "../../dist/index.js";

test("真实 Host 计时器：换主管后可扫描，环境退避与抑制事件准确", async () => {
  assert.ok(process.env.DSH_HOME, "host tests require an isolated DSH_HOME");
  const ws = mkdtempSync(join(tmpdir(), "graph-wakeup-host-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = join(ws, "isolated-home");
  const root = join(ws, ".dsh-graph"); init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: owner-A\n");
  writeAutopilotState(root, { steward: {enabled:true}, managerEnabled: true, managerIntervalMin: 1 });
  recordManagerWakeupFailure(root, "recommendation-scan", "owner-A", "session old not found", Date.now(), "owner");
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: owner-B\n");
  registerManagedWorkspace(root);

  const oldSet = globalThis.setInterval, oldClear = globalThis.clearInterval;
  const intervals: Array<{fn: Function, ms: number}> = [];
  const cleanups: Function[] = [];
  (globalThis as any).setInterval = (fn: Function, ms: number) => { intervals.push({fn,ms}); return {unref(){}}; };
  (globalThis as any).clearInterval = () => {};
  try {
    const ctx: any = {
      get(name: string) { if (name === "sandboxPolicy") return {workspaceRoot: ws}; return undefined; },
      effect(fn: Function) {const cleanup = fn(); if (typeof cleanup === "function") cleanups.push(cleanup); return cleanup;},
      tools: {register() {return () => {};}, get() {return undefined;}},
      on() {return () => {}}
    };
    apply(ctx, {root});
    const timer = intervals.find(row => row.ms === 60_000);
    assert.ok(timer, "actual host management timer is installed");
    timer.fn();
    const wait = async (pred: () => boolean) => {
      for (let i = 0; i < 100; i++) { if (pred()) return; await new Promise(resolve => setTimeout(resolve, 30)); }
      throw new Error("timed out waiting for real host event");
    };
    await wait(() => readEvents(root).some(e => e.event === "autopilot.manager_wakeup_backoff" && e.details?.source === "recommendation-scan" && e.details?.scope === "environment"));
    let state = readAutopilotState(root);
    assert.equal(managerWakeupSnapshot(state,"recommendation-scan","owner-A") &&
      Object.values(managerWakeupSnapshot(state,"recommendation-scan","owner-A")).length, 2);
    assert.ok(Object.values(managerWakeupSnapshot(state,"recommendation-scan","owner-B")).some(x => x.error.includes("subagents")));
    await wait(() => readEvents(root).some(e => e.event === "autopilot.manager_wakeup_backoff" && e.details?.source === "manager-timer"));
    writeAutopilotState(root, { managerLastRun: null });
    timer.fn();
    await wait(() => readEvents(root).some(e => e.event === "autopilot.manager_wakeup_suppressed" && e.details?.source === "manager-timer"));
    const ev = readEvents(root).findLast(e => e.event === "autopilot.manager_wakeup_suppressed" && e.details?.source === "manager-timer");
    state = readAutopilotState(root);
    assert.equal(ev?.details?.retry_at, state.managerWakeupBackoff?.["manager-timer"]?.retryAt);
    assert.equal(ev?.details?.attempts, state.managerWakeupBackoff?.["manager-timer"]?.attempts);
  } finally {
    for (const dispose of cleanups.reverse()) dispose();
    globalThis.setInterval = oldSet; globalThis.clearInterval = oldClear;
    process.env.DSH_HOME = previousHome;
  }
});

test("真实 Host 回退写失败时留下失败诊断而不宣称退避成功", async () => {
  const ws = mkdtempSync(join(tmpdir(), "graph-wakeup-host-failure-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = join(ws, "isolated-home");
  const root = join(ws, ".dsh-graph"); init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: owner-A\n");
  writeAutopilotState(root, { steward: {enabled:true} });
  registerManagedWorkspace(root);
  const oldSet = globalThis.setInterval, oldClear = globalThis.clearInterval;
  const intervals: Array<{fn: Function, ms: number}> = [];
  const cleanups: Function[] = [];
  (globalThis as any).setInterval = (fn: Function, ms: number) => {intervals.push({fn,ms}); return {unref(){}};};
  (globalThis as any).clearInterval = () => {};
  try {
    const ctx: any = {
      get(name: string) { if (name === "sandboxPolicy") return {workspaceRoot: ws}; return undefined; },
      effect(fn: Function) {const cleanup = fn(); if (typeof cleanup === "function") cleanups.push(cleanup); return cleanup;},
      tools: {register() {return () => {};}, get() {return undefined;}},
      on() {return () => {}}
    };
    apply(ctx, {root});
    const timer = intervals.find(row => row.ms === 60_000);
    assert.ok(timer);
    timer.fn();
    mkdirSync(join(root, `autopilot.json.last-good.tmp.${process.pid}`));
    for (let i=0; i<100 && !readEvents(root).some(e => e.event === "autopilot.manager_wakeup_backoff_write_failed"); i++)
      await new Promise(resolve => setTimeout(resolve, 30));
    const events = readEvents(root);
    assert.ok(events.some(e => e.event === "autopilot.manager_wakeup_backoff_write_failed" && e.details?.source === "recommendation-scan"));
    assert.ok(events.some(e => e.event === "autopilot.manager_wakeup_backoff_intent" && e.details?.source === "recommendation-scan"));
    assert.ok(!events.some(e => e.event === "autopilot.manager_wakeup_backoff" && e.details?.source === "recommendation-scan"));
    assert.ok(!events.some(e => e.event === "autopilot.manager_wakeup_suppressed" && e.details?.source === "recommendation-scan"));
    assert.equal(readAutopilotState(root).managerWakeupBackoff?.["recommendation-scan"], undefined);
  } finally {
    for (const dispose of cleanups.reverse()) dispose();
    globalThis.setInterval = oldSet; globalThis.clearInterval = oldClear;
    process.env.DSH_HOME = previousHome;
  }
});
