import "./helpers/isolated-dsh-home.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../../dist/index.js";
import { createGoal, findGoalFile, init, loadGoal, saveGoal, setCriteria } from "../ops.ts";
import { enqueueInstruction, listInstructions, readAutopilotState, writeAutopilotState } from "../autopilot.ts";
import { readEvents } from "../events.ts";

// Exercise the real host timer and tool registration in a throwaway workspace.
// Run against a freshly built dist in an isolated copy; the host imports dist.
async function exercise(mode: "advance" | "steward", blocked: boolean) {
  const base = mkdtempSync(join(tmpdir(), "graph-stopped-reenable-"));
  const workspace = join(base, "workspace");
  mkdirSync(workspace);
  const root = join(workspace, ".dsh-graph");
  init(root);
  const goalId = createGoal(root, {
    title: blocked ? "Investigate the blocker" : "Resume an interrupted goal",
    description: "Use isolated test data to verify recovery.",
    version: "recovery",
    actor: "test",
  });
  setCriteria(root, goalId, ["Isolated recovery is verified"], "test");
  if (blocked) {
    const file = findGoalFile(root, goalId);
    const goal = loadGoal(file);
    goal.meta.status = "blocked";
    goal.meta.blocked_reason = "An explicit recovery decision is required";
    saveGoal(file, goal);
  }
  writeAutopilotState(root, {
    managerEnabled: false,
    advanceMode: false,
    schedulerPaused: false,
    steward: { enabled: false },
    shutdown: { phase: "stopped", requestedAt: new Date().toISOString(), goalIds: [] },
  }, { actor: "test" });
  writeFileSync(join(root, "autopilot-runner.json"), JSON.stringify({
    lanes: [{ version: "recovery", reviewMode: "human" }],
  }));
  const instruction = enqueueInstruction(root, { goal: goalId, text: "Retained guidance", delivery: "guide" });

  const tools = new Map<string, any>();
  const disposers: Array<() => unknown> = [];
  const starts: any[] = [];
  const resumed: string[] = [];
  const agents = new Map<string, any>();
  const parent = { id: "supervisor", session: { id: "supervisor", header: { cwd: workspace } } };
  const ctx: any = {
    get(name: string) {
      if (name === "webServer") return { register: () => () => {} };
      if (name === "sandboxPolicy") return { workspaceRoot: workspace };
      if (name === "agents") return {
        get: (id: string) => agents.get(id),
        list: () => [...agents.values()],
        roots: () => [...agents.values()].filter(agent => !agent.session?.header?.parentSession),
        resume: async ({ resumeSessionId }: any) => {
          resumed.push(resumeSessionId);
          assert.equal(resumeSessionId, "supervisor");
          agents.set("supervisor", parent);
          return { agent: parent, dispose: async () => {} };
        },
      };
      if (name === "subagents") return {
        list: () => ["spawn"],
        getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async (request: any) => {
          starts.push(request);
          const childId = `child-${starts.length}`;
          agents.set(childId, { id: childId, session: { id: childId, header: { cwd: workspace, parentSession: "supervisor" } } });
          return { childId, parentSessionId: "supervisor" };
        },
      };
    },
    effect(fn: () => unknown) {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose as () => unknown);
      return dispose;
    },
    tools: { register(def: any) { tools.set(def.name, def); return () => {}; }, get: () => ({}) },
  };

  const nativeSetInterval = globalThis.setInterval;
  const intervals: Array<{ fn: () => void; delay: number; handle: ReturnType<typeof setInterval> }> = [];
  globalThis.setInterval = ((fn: () => void, delay: number, ...args: unknown[]) => {
    const handle = nativeSetInterval(fn, delay, ...args);
    intervals.push({ fn, delay, handle });
    return handle;
  }) as typeof setInterval;
  const ex = { agent: parent, signal: new AbortController().signal };
  try {
    apply(ctx, { root });
    const tick = intervals.find(entry => entry.delay === 60_000);
    assert.ok(tick, "the actual host recovery timer must be registered");
    // A status read enrolls the workspace as a UI request would. The terminal
    // stop remains authoritative even if a persisted runner intent exists.
    tools.get("autopilot_status").run({}, ex);
    tick.fn();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(readAutopilotState(root).shutdown?.phase, "stopped");
    assert.equal(starts.length, 0);
    assert.equal(resumed.length, 0);
    assert.equal(listInstructions(root)[0].status, "queued");

    const enabled = tools.get("graph_taskboard").execute({ mode }, ex);
    assert.equal(enabled.mode, mode);
    const state = readAutopilotState(root);
    assert.equal(state.shutdown, null);
    assert.equal(state.managerEnabled, true);
    assert.equal(state.advanceMode, mode === "advance");
    assert.equal(state.steward.enabled, mode === "steward");

    tick.fn();
    const goalStarts = () => starts.filter(start => String(start.label ?? "").startsWith(`graph:${goalId}/`));
    const managerStarts = () => starts.filter(start => String(start.label ?? "").startsWith("graph:rec-manager"));
    const deadline = Date.now() + 10_000;
    while ((blocked ? managerStarts().length === 0 : goalStarts().length === 0) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(resumed.length, 1, "the offline supervisor must be cold-resumed once");
    assert.equal(blocked ? managerStarts().length : goalStarts().length, 1,
      `the expected recovery child must start: ${JSON.stringify(readEvents(root).slice(-10))}`);

    // Distinct tasks such as a manager and an executor may start asynchronously.
    // Check each role and the actual goal attempt instead of the total children.
    tick.fn();
    tick.fn();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(starts.every(start => start.request?.parent?.id === "supervisor"), "all children must use the recovered workspace supervisor");
    assert.equal(resumed.length, 1, "concurrent recovery must reuse the resumed supervisor");
    const retained = listInstructions(root).filter(item => item.id === instruction.id);
    assert.equal(retained.length, 1, "recovery must preserve the original instruction without duplicating it");
    assert.equal(retained[0].status, "queued", "a missing host prompt receipt cannot be treated as delivery");
    const events = readEvents(root);
    if (blocked) {
      assert.ok(events.some(event => event.event === "autopilot.blocker_auto_manager"), "blocked work must reach the manager recovery path");
      assert.equal(managerStarts().length, 1, "the same live manager must be reused across recovery ticks");
      assert.equal(goalStarts().length, 0, "blocked work must not be dispatched before a recovery decision");
    } else {
      assert.equal(goalStarts().length, 1, "the same goal must not be dispatched twice");
      assert.equal(events.filter(event => event.event === "attempt.started" && event.goal === goalId).length, 1);
      assert.equal(events.filter(event => event.event === "autopilot.lane_started" && event.details?.version === "recovery").length, 1);
    }
    assert.equal(JSON.parse(readFileSync(join(root, "autopilot-runner.json"), "utf8")).lanes.length, 1);
  } finally {
    try { await tools.get("autopilot_stop_lane")?.run({ force: true }, ex); } catch { /* isolated fixture cleanup */ }
    globalThis.setInterval = nativeSetInterval;
    for (const entry of intervals) clearInterval(entry.handle);
    for (const dispose of disposers) { try { await dispose(); } catch { /* isolated fixture cleanup */ } }
  }
}

for (const mode of ["advance", "steward"] as const) {
  test(`${mode}: explicitly re-enable a stopped workspace and recover its runner once`, async () => {
    await exercise(mode, false);
  });
  test(`${mode}: explicitly re-enable a stopped workspace and wake its blocker manager once`, async () => {
    await exercise(mode, true);
  });
}
