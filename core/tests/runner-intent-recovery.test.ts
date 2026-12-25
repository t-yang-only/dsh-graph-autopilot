import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../../dist/index.js";
import { init, createGoal, findGoalFile, loadGoal, saveGoal, setCriteria } from "../ops.ts";
import { laneReadiness, readAutopilotState, writeAutopilotState } from "../autopilot.ts";
import { readEvents } from "../events.ts";

type FirstLane = "delivered" | "blocked" | "draft" | "missing" | "empty" | "planning" | "leased";

async function recoveryFixture(firstStatus: FirstLane, secondBlocked = false, paused = false) {
  const fixture = mkdtempSync(join(tmpdir(), "graph-runner-intent-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = join(fixture, "home");
  mkdirSync(process.env.DSH_HOME);
  const workspace = join(fixture, "workspace");
  mkdirSync(workspace);
  const root = join(workspace, ".dsh-graph");
  init(root);
  let firstGoal: string | null = null;
  if (firstStatus !== "missing" && firstStatus !== "empty") {
    firstGoal = createGoal(root, {
      title: "First fixture", description: "First independent fixture task.",
      version: "first", actor: "test",
    });
    setCriteria(root, firstGoal, ["fixture criterion"], "test");
    const file = findGoalFile(root, firstGoal);
    const goal = loadGoal(file);
    goal.meta.status = firstStatus === "leased" ? "planning" : firstStatus;
    if (firstStatus === "blocked") goal.meta.blocked_reason = "fixture needs input";
    saveGoal(file, goal);
  } else if (firstStatus === "empty") {
    mkdirSync(join(root, "versions", "first", "goals"), { recursive: true });
  }
  const secondGoal = createGoal(root, {
    title: "Second fixture", description: "Second independent fixture task.",
    version: "second", actor: "test",
  });
  setCriteria(root, secondGoal, ["fixture criterion"], "test");
  if (secondBlocked) {
    const file = findGoalFile(root, secondGoal);
    const goal = loadGoal(file);
    goal.meta.status = "blocked";
    goal.meta.blocked_reason = "fixture needs input";
    saveGoal(file, goal);
  }
  writeAutopilotState(root, {
    advanceMode: false, managerEnabled: false, schedulerPaused: paused,
    steward: { enabled: false }, concurrencyLimit: 6,
  }, { actor: "test" });
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-fixture\n");
  writeFileSync(join(root, "autopilot-runner.json"), JSON.stringify({
    lanes: [{ version: "first", reviewMode: "human" }, { version: "second", reviewMode: "human" }],
  }));
  if (firstStatus === "leased") {
    writeFileSync(join(root, "autopilot-leases.json"), JSON.stringify({
      leases: [{ goalId: firstGoal, state: "active", childId: "existing-live-child" }],
    }));
  }
  const secondReady = laneReadiness(root, "second", { isLive: () => false }).runnable.includes(secondGoal);
  const tools = new Map<string, any>();
  const effects: Array<() => unknown> = [];
  const starts: unknown[] = [];
  const webServer = { register: () => () => {} };
  const ctx: any = {
    get(name: string) {
      if (name === "webServer") return webServer;
      if (name === "sandboxPolicy") return { workspaceRoot: workspace };
      if (name === "agents") return { get: () => ({ id: "sess-fixture" }) };
      if (name === "subagents") return {
        list: () => ["spawn"],
        getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async (opts: unknown) => {
          starts.push(opts);
          return { childId: `child-fixture-${starts.length}`, parentSessionId: "sess-fixture" };
        },
      };
    },
    effect(fn: () => unknown) {
      const dispose = fn();
      if (typeof dispose === "function") effects.push(dispose as () => unknown);
      return dispose;
    },
    webServer,
    tools: { register(def: any) { tools.set(def.name, def); return () => {}; }, get: () => ({}) },
  };
  const originalSetInterval = globalThis.setInterval;
  const intervals: { fn: () => void; delay: number; handle: ReturnType<typeof setInterval> }[] = [];
  globalThis.setInterval = ((fn: () => void, delay: number, ...args: unknown[]) => {
    const handle = originalSetInterval(fn, delay, ...args);
    intervals.push({ fn, delay, handle });
    return handle;
  }) as typeof setInterval;
  try {
    apply(ctx, { root });
    const tick = intervals.find(entry => entry.delay === 60_000);
    assert.ok(tick, "the real host recovery timer must be registered");
    const ex = {
      agent: { id: "fixture", session: { id: "sess-fixture", header: { cwd: workspace } } },
      signal: new AbortController().signal,
    };
    tools.get("autopilot_status").run({}, ex);
    tick.fn();
    if (!paused && (secondReady || firstStatus === "planning")) {
      const expected = Number(secondReady) + Number(firstStatus === "planning");
      const deadline = Date.now() + 10_000;
      while (starts.length < expected && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    tick.fn();
    await new Promise(resolve => setTimeout(resolve, 50));
    const intentFile = join(root, "autopilot-runner.json");
    const saved = existsSync(intentFile) ? JSON.parse(readFileSync(intentFile, "utf8")) : null;
    const events = readEvents(root);
    const result = {
      firstGoal,
      secondReady,
      intents: (saved?.lanes ?? []).map((lane: any) => lane.version),
      started: events.filter(event => event.event === "autopilot.lane_started").map(event => event.details?.version),
      pending: events.filter(event => event.event === "autopilot.lane_resume_pending"),
      childCount: starts.length,
      state: readAutopilotState(root),
    };
    try { await tools.get("autopilot_stop_lane")?.run({ force: true }, ex); } catch { /* fixture cleanup */ }
    return result;
  } finally {
    globalThis.setInterval = originalSetInterval;
    for (const entry of intervals) clearInterval(entry.handle);
    for (const dispose of effects) { try { await dispose(); } catch { /* fixture cleanup */ } }
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  }
}

for (const firstStatus of ["delivered", "empty", "blocked", "draft", "missing", "leased"] as const) {
  test(`restart recovery preserves other lanes when the first is ${firstStatus}`, async () => {
    const result = await recoveryFixture(firstStatus);
    assert.equal(result.secondReady, true);
    assert.equal(result.started.filter(version => version === "second").length, 1);
    assert.equal(result.childCount, 1, "the ready lane must dispatch only one child across two ticks");
    assert.ok(result.intents.includes("second"));
    assert.equal(result.intents.includes("first"), !["delivered", "empty"].includes(firstStatus));
    assert.equal(result.state.advanceMode, false);
    assert.equal(result.state.managerEnabled, false);
    assert.equal(result.state.steward.enabled, false);
  });
}

test("restart recovery admits both ready lanes without duplicating either", async () => {
  const result = await recoveryFixture("planning");
  assert.deepEqual([...result.started].sort(), ["first", "second"]);
  assert.equal(result.childCount, 2);
  assert.deepEqual([...result.intents].sort(), ["first", "second"]);
});

test("unchanged blocked recovery reports once and retains both intents", async () => {
  const result = await recoveryFixture("blocked", true);
  assert.equal(result.childCount, 0);
  assert.deepEqual([...result.intents].sort(), ["first", "second"]);
  assert.equal(result.pending.filter(event => event.details?.version === "first").length, 1);
});

test("an explicitly paused workspace retains both intents without starting work", async () => {
  const result = await recoveryFixture("planning", false, true);
  assert.equal(result.childCount, 0);
  assert.deepEqual([...result.intents].sort(), ["first", "second"]);
  assert.deepEqual(result.started, []);
  assert.equal(result.state.schedulerPaused, true);
});
