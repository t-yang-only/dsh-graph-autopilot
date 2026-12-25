import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { apply } from "../../dist/index.js";
import { claimSupervisor, claimSupervisorIfUnchanged, findGoalFile, init, loadGoal, readSupervisorSession, saveGoal } from "../ops.ts";
import { advanceRecoveryDecision, adoptRecommendations, laneReadiness, saveRecommendations, scanStuckLanes } from "../autopilot.ts";
import { readEvents } from "../events.ts";
import { resolveManagerPromptForDispatch } from "../manager-prompt-worker.ts";

function routeHarness(workspace: string, agents: any, onStart: (request: any) => any) {
  const root = join(workspace, ".dsh-graph");
  const routes = new Map<string, any>();
  const disposers: any[] = [];
  apply({
    get(name: string) {
      if (name === "agents") return agents;
      if (name === "webServer") return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === "subagents") return {
        list: () => ["spawn"],
        getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async ({ request }: any) => onStart(request),
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  const runManager = async () => {
    const listeners: Record<string, Function> = {};
    let status = 0, body: any;
    const req: any = {
      method: "POST",
      url: "?workspace=" + encodeURIComponent(workspace),
      on: (name: string, fn: Function) => { listeners[name] = fn; },
    };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get("/api/dsh-graph-autopilot/manager").handler(req, res);
    listeners.data(JSON.stringify({ action: "run" })); listeners.end();
    await done;
    return { status, body };
  };
  return { root, runManager, dispose: () => disposers.forEach(d => { if (typeof d === "function") d(); }) };
}

test("损坏的主管会话恢复失败后只接管同工作区主会话", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "graph-corrupt-supervisor-"));
  const root = join(workspace, ".dsh-graph");
  init(root); claimSupervisor(root, "corrupt", "test");
  const replacement = { id: "new-main", session: { id: "new-main", header: { cwd: workspace } } };
  const other = { id: "other-main", session: { id: "other-main", header: { cwd: join(workspace, "other") } } };
  const child = { id: "child", session: { id: "child", header: { cwd: workspace, parentSession: "new-main" } } };
  let resumeCalls = 0, selected: any;
  const h = routeHarness(workspace, {
    get: (id: string) => id === "corrupt" ? null : [replacement, other, child].find(a => a.id === id),
    roots: () => [replacement, other],
    list: () => [replacement, other, child],
    resume: async () => { resumeCalls++; throw new Error('stored session "corrupt" failed validation'); },
  }, request => { selected = request.parent; return { childId: "manager" }; });
  try {
    const result = await h.runManager();
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(resumeCalls, 1);
    assert.equal(selected.id, "new-main");
    assert.equal(readSupervisorSession(root), "new-main");
  } finally { h.dispose(); }
});

test("旧主管冷恢复期间用户换主管，迟到结果不能夺回绑定或派到旧会话", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "graph-supervisor-switch-race-"));
  const root = join(workspace, ".dsh-graph");
  init(root); claimSupervisor(root, "old-main", "test");
  const live = new Map<string, any>();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let selected: any;
  const h = routeHarness(workspace, {
    get: (id: string) => live.get(id),
    roots: () => [...live.values()],
    list: () => [...live.values()],
    resume: async ({ resumeSessionId }: any) => {
      assert.equal(resumeSessionId, "old-main");
      enter(); await gate;
      const old = { id: "old-main", session: { id: "old-main", header: { cwd: workspace } } };
      live.set("old-main", old);
      return { agent: old, dispose: async () => {} };
    },
  }, request => { selected = request.parent; return { childId: "manager" }; });
  try {
    const pending = h.runManager();
    await entered;
    live.set("new-main", { id: "new-main", session: { id: "new-main", header: { cwd: workspace } } });
    claimSupervisor(root, "new-main", "agent:user");
    release();
    const result = await pending;
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(readSupervisorSession(root), "new-main");
    assert.equal(selected.id, "new-main");
  } finally { release(); h.dispose(); }
});

test("阻塞原因发生变化时恢复指纹变化并立即重新决策", async () => {
  const api: any = await import("../autopilot.ts");
  assert.equal(typeof api.stuckLanesFingerprint, "function");
  const lane = (reason: string) => [{
    lane: "backend", stuck: true, open: 1, runnable: 0, in_progress: 0, error: null,
    blockers: [{ id: "g-001", title: "task", status: "blocked", reasons: [reason] }],
  }];
  const first = api.stuckLanesFingerprint(lane("缺少构建证据"));
  const changed = api.stuckLanesFingerprint(lane("构建已通过但缺少集成证据"));
  assert.notEqual(first, changed);
  assert.equal(api.stuckLanesFingerprint([]), null);
  const decision = advanceRecoveryDecision({
    fingerprint: changed, previousFingerprint: first, previousCount: 3,
    cooldownElapsed: false, suppressedFingerprint: first,
  });
  assert.equal(decision.shouldNudge, true);
  assert.equal(decision.count, 1);
});

test("第三次重新规划收到真实工作区上下文，不收到函数源码", async () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("                  const effectivePrompt = replan");
  const end = source.indexOf("                  if (replan) appendEvent", start);
  assert.ok(start >= 0 && end > start);
  const choose = new Function("replan", "prompt", source.slice(start, end) + "\nreturn effectivePrompt;");
  const effective = choose(true, async () => "真实工作区上下文和阻塞清单");
  const text = await resolveManagerPromptForDispatch(effective, () => ({}));
  assert.match(text, /真实工作区上下文和阻塞清单/);
  assert.match(text, /连续阻塞达到 3 次/);
  assert.doesNotMatch(text, /async\s*\(\)\s*=>/);
});

test("自动疏通和链路瓶颈提示都要求交付证据，不能以勾选代替验证", () => {
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("【本次特别任务：把卡住的泳道真正推向交付】");
  const end = source.indexOf("manager:gatekeeper", start);
  assert.ok(start >= 0 && end > start);
  const prompts = source.slice(start, end);
  assert.doesNotMatch(prompts, /判据全打勾即接受/);
  assert.equal((prompts.match(/仅有判据勾选不能证明交付/g) ?? []).length, 2);
});

test("同一时刻多个恢复入口只消耗一次主管恢复预算", async () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("  const spawnManagedManager = async ");
  const end = source.indexOf("  // A completed attempt with unchecked criteria", start);
  assert.ok(start >= 0 && end > start);
  let reservations = 0, starts = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entries = new Map<string, any>();
  const run = new Function(
    "resolveManagerPromptForDispatch", "managerPromptBuilder", "readAutopilotState",
    "reserveManagerRecovery", "collectManagerTaskReplies", "spawnChild", "indexManagerChild",
    "managerChildIndex", "managerChildren", "observedManagerResults", "appendEvent",
    "captureAttemptResults", "subagentSpawnErrorText", "ctx", "createHash",
    "readSupervisorSession", "managerWakeupSnapshot", "managerWakeupDeadline", "recordManagerWakeupFailure", "clearManagerWakeupSnapshot",
    source.slice(start, end) + "; return spawnManagedManager;",
  )(
    resolveManagerPromptForDispatch, { disposed: false }, () => ({}),
    () => { reservations++; return { allowed: true }; }, () => [],
    async () => { starts++; await gate; return { childId: "manager", parentSessionId: "main" }; },
    (id: string, entry: any) => entries.set(id, entry), entries, new Map(), new WeakSet(), () => {},
    () => {}, (error: any) => String(error), { get: () => undefined }, createHash, ()=>null,()=>({}),()=>undefined,()=>{},()=>{},
  );
  const pending = ["blocked", "gatekeeper", "advance-stalled", "restart-recovery"]
    .map(sourceName => run("graph:rec-manager", "same workspace snapshot", {}, "root", sourceName));
  await new Promise(resolve => setImmediate(resolve));
  release();
  await Promise.all(pending);
  assert.equal(starts, 1);
  assert.equal(reservations, 1);
});

test("自动恢复的比较写入不能覆盖已经变更的主管", () => {
  const root = join(mkdtempSync(join(tmpdir(), "graph-supervisor-cas-")), ".dsh-graph");
  init(root);
  claimSupervisor(root, "old", "test");
  claimSupervisor(root, "user-selected", "agent:user");
  const before = readEvents(root).filter(e => e.event === "supervisor.claimed").length;
  assert.equal(claimSupervisorIfUnchanged(root, "fallback", "old", "system:recovery"), false);
  assert.equal(readSupervisorSession(root), "user-selected");
  assert.equal(readEvents(root).filter(e => e.event === "supervisor.claimed").length, before);
});

test("旧主管的冷恢复失败不能让新主管继承退避", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "graph-supervisor-error-scope-"));
  const root = join(workspace, ".dsh-graph");
  init(root);
  claimSupervisor(root, "old", "test");
  const live = new Map<string, any>();
  const calls: string[] = [];
  const agents = {
    get: (id: string) => live.get(id),
    list: () => [...live.values()],
    roots: () => [...live.values()],
    resume: async ({ resumeSessionId }: any) => {
      calls.push(resumeSessionId);
      if (resumeSessionId === "old") throw new Error("old session corrupt");
      const agent = { id: resumeSessionId, session: { id: resumeSessionId, header: { cwd: workspace } } };
      live.set(resumeSessionId, agent);
      return { agent, dispose: async () => {} };
    },
  };
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const helpers = source.slice(source.indexOf("  const agentSessionId ="), source.indexOf("  // g-369：owner"));
  const parent = source.slice(source.indexOf("  const resolveSpawnParent ="), source.indexOf("  // g-241：统一执行派发服务"));
  assert.ok(helpers.includes("resumePersistedSupervisor") && parent.includes("resolveSpawnParent"));
  const lookup = new Function(
    "resolve", "dirname", "randomUUID", "graphResumeGlobal", "ctx", "readAutopilotState",
    "readExecutorModel", "readGraphSettings", "resolveModelRoute", "readSupervisorSession",
    "claimSupervisorIfUnchanged", "appendEvent",
    helpers + parent + "; return resolveSpawnParent;",
  )(
    resolve, dirname, randomUUID, { handles: new Map(), inflight: new Map() }, { get: (name: string) => name === "agents" ? agents : undefined },
    () => ({}), () => ({}), () => ({}), () => ({}), readSupervisorSession,
    claimSupervisorIfUnchanged, () => {},
  );
  const failed = await lookup(root);
  assert.match(failed.error, /old session corrupt/);
  claimSupervisor(root, "new", "agent:user");
  const restored = await lookup(root);
  assert.equal(restored.parent?.id, "new", restored.error);
  assert.deepEqual(calls, ["old", "new"]);
});

test("合并并发恢复时保留各来源证据，晚到证据继续送达", async () => {
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("  const spawnManagedManager = async ");
  const end = source.indexOf("  // A completed attempt with unchecked criteria", start);
  const state: any = {};
  const entries = new Map<string, any>();
  const nudges: string[] = [];
  let reservations = 0, invocations = 0, initialPrompt = "";
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const run = new Function(
    "resolveManagerPromptForDispatch", "managerPromptBuilder", "readAutopilotState",
    "reserveManagerRecovery", "collectManagerTaskReplies", "spawnChild", "indexManagerChild",
    "managerChildIndex", "managerChildren", "observedManagerResults", "appendEvent",
    "captureAttemptResults", "subagentSpawnErrorText", "ctx", "managerNudgeStarts",
    "writeAutopilotState", "createHash", "randomUUID", "isPromptReceiptAccepted",
    "readSupervisorSession", "managerWakeupSnapshot", "managerWakeupDeadline", "recordManagerWakeupFailure", "clearManagerWakeupSnapshot",
    source.slice(start, end) + "; return spawnManagedManager;",
  )(
    resolveManagerPromptForDispatch, { disposed: false }, () => state,
    () => { reservations++; return { allowed: true }; }, () => [],
    async (_label: string, prompt: string) => {
      invocations++;
      if (invocations === 1) { initialPrompt = prompt; enter(); await gate; return { childId: "manager", parentSessionId: "main" }; }
      return { childId: "manager", parentSessionId: "main", deduped: true };
    },
    (id: string, entry: any) => entries.set(id, entry), entries, new Map(), new WeakSet(),
    () => {}, () => {}, (e: any) => String(e),
    { get: () => ({ prompt: async (request: any) => { nudges.push(request.content[0].text); return { messageId: "accepted" }; } }) },
    new Map(), (_root: string, patch: any) => Object.assign(state, patch), createHash, randomUUID, (r: any) => Boolean(r?.messageId), ()=>null,()=>({}),()=>undefined,()=>{},()=>{},
  );
  const first = run("graph:rec-manager", "阻塞证据 A", {}, "root", "blocked");
  const second = run("graph:rec-manager", "瓶颈证据 B", {}, "root", "gatekeeper");
  await entered;
  const late = run("graph:rec-manager", "重启证据 C", {}, "root", "restart-recovery");
  release();
  await Promise.all([first, second, late]);
  assert.equal(reservations, 1);
  assert.equal(invocations, 2, "晚到信息复用已有主管，不得丢失");
  assert.match(initialPrompt, /阻塞证据 A/);
  assert.match(initialPrompt, /瓶颈证据 B/);
  assert.match(initialPrompt, /blocked/);
  assert.match(initialPrompt, /gatekeeper/);
  assert.equal(nudges.length, 1);
  assert.match(nudges[0], /重启证据 C/);
});

for (const stop of [false, true]) test(`外部主管结果未结束时保留恢复信息，并在${stop ? "停止后不再派发" : "结束后继续处理"}`, async () => {
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("  const spawnManagedManager = async ");
  const end = source.indexOf("  // A completed attempt with unchecked criteria", start);
  const state: any = {};
  const entries = new Map<string, any>();
  let starts = 0, reservations = 0;
  let release!: (result: any) => void, entered!: () => void;
  const resultPromise = new Promise(resolve => { release = resolve; });
  const begun = new Promise<void>(resolve => { entered = resolve; });
  const run = new Function(
    "resolveManagerPromptForDispatch", "managerPromptBuilder", "readAutopilotState",
    "reserveManagerRecovery", "collectManagerTaskReplies", "spawnChild", "indexManagerChild",
    "managerChildIndex", "managerChildren", "observedManagerResults", "appendEvent",
    "captureAttemptResults", "subagentSpawnErrorText", "ctx",
    "readSupervisorSession", "managerWakeupSnapshot", "managerWakeupDeadline", "recordManagerWakeupFailure", "clearManagerWakeupSnapshot",
    source.slice(start, end) + "; return spawnManagedManager;",
  )(
    resolveManagerPromptForDispatch, { disposed: false }, () => state,
    () => { reservations++; return { allowed: true }; }, () => [],
    async () => {
      starts++;
      if (starts === 1) {
        entered();
        return { childId: "external", parentSessionId: "main", deduped: true, external_route: true, route_role: "execution", resultPromise };
      }
      return { childId: "new-manager", parentSessionId: "main" };
    },
    (id: string, entry: any) => entries.set(id, entry), entries, new Map(), new WeakSet(),
    () => {}, () => {}, (e: any) => String(e), { get: () => undefined }, ()=>null,()=>({}),()=>undefined,()=>{},()=>{},
  );
  const pending = run("graph:rec-manager", "等待处理的恢复证据", {}, "root", "blocked");
  await begun;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  if (stop) state.shutdown = { phase: "stopped" };
  release({ stopReason: "completed", output: [] });
  const result = await pending;
  assert.equal(reservations, 1);
  assert.equal(starts, stop ? 1 : 2);
  assert.equal(stop ? result.reason : result.childId, stop ? "shutdown_terminal" : "new-manager");
});

test("一个目标阻塞时，同一泳道的独立就绪目标仍可派发", () => {
  const root = join(mkdtempSync(join(tmpdir(), "graph-independent-ready-")), ".dsh-graph");
  init(root);
  saveRecommendations(root, [
    { title: "阻塞目标", type: "task", description: "等待外部输入后完成。", criteria: ["输入得到验证"], reason: "test", score: 1 },
    { title: "独立目标", type: "task", description: "独立完成本地检查。", criteria: ["检查通过"], reason: "test", score: 1 },
  ], { actor: "test" });
  const { created } = adoptRecommendations(root, [1, 2], { version: "V0.1", actor: "test" });
  const file = findGoalFile(root, created[0].id);
  const blocked = loadGoal(file);
  blocked.meta.status = "blocked";
  blocked.meta.blocked_reason = "等待外部输入";
  saveGoal(file, blocked);
  const plan = laneReadiness(root, "V0.1");
  assert.ok(!plan.runnable.includes(created[0].id));
  assert.ok(plan.runnable.includes(created[1].id));
  assert.equal(scanStuckLanes(root, { lanes: ["V0.1"] })[0].stuck, false);
});
