import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const file = process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url);
const source = readFileSync(file, "utf8");
const pollStart = source.indexOf("    function autopilotPoll(");
const pollEnd = source.indexOf("    async function autopilotDispatchNext(", pollStart);
assert.ok(pollStart >= 0 && pollEnd > pollStart);
const poll = new Function("env", `with(env){${source.slice(pollStart, pollEnd)};return autopilotPoll;}`);

function makeEnv(outcome, unchecked = []) {
  const calls = [];
  const runner = { current: { goalId: "g-001" }, reviewMode: "auto", queue: [], timer: null, version: "v1" };
  const env = {
    autopilotRunners: new Map([["fixture", runner]]),
    findGoalFile: () => "goal",
    loadGoal: () => ({ meta: { status: "review" } }),
    unmetCriteria: () => [...unchecked],
    reviewEvidence: () => ({ ok: true, attempt: "att-001" }),
    selectedModelReview: () => outcome,
    requestCriteriaReview: () => calls.push("criteria-review"),
    readAutopilotState: () => ({}),
    reviewReworkStreak: () => 0,
    appendEvent: (_root, event) => calls.push(event.event),
    autopilotLog: () => {},
    transition: (_root, _goal, target) => calls.push(`transition:${target}`),
    resolveAccept: () => calls.push("accept"),
    clearExecutionLease: () => calls.push("release"),
    autopilotDispatchNext: () => calls.push("dispatch"),
    autopilotAdvance: () => calls.push("advance"),
    autopilotFailCurrent: (_root, error) => calls.push(`failure:${error}`),
    autopilotFinish: () => calls.push("finish"),
    clearTimeout: () => {},
  };
  return { calls, runner, env };
}

test("model rework becomes a queued rework, not criteria verification", () => {
  const { calls, runner, env } = makeEnv({ verdict: "rework", reason: "integration test failed" });
  poll(env)("fixture", runner);
  assert.ok(calls.includes("transition:in_progress"), JSON.stringify(calls));
  assert.ok(calls.includes("autopilot.goal_requeued_for_rework"), JSON.stringify(calls));
  assert.ok(!calls.includes("criteria-review"), JSON.stringify(calls));
  assert.deepEqual(runner.queue, ["g-001"]);
});

test("unchecked criteria still request independent verification", () => {
  const { calls, runner, env } = makeEnv({ verdict: "accept" }, ["run tests"]);
  poll(env)("fixture", runner);
  assert.ok(calls.includes("criteria-review"));
  assert.ok(!calls.includes("transition:in_progress"));
});

test("accepted review and pending review preserve existing behavior", () => {
  for (const [result, expected] of [[{ verdict: "accept" }, ["accept", "advance"]], [{ waiting: true }, []]]) {
    const { calls, runner, env } = makeEnv(result);
    poll(env)("fixture", runner);
    assert.deepEqual(calls, expected);
  }
});

test("repeated model rejection stops identical retries and requests replanning", async () => {
  const { calls, runner, env } = makeEnv({ verdict: "rework", reason: "integration test failed" });
  env.reviewReworkStreak = () => 2;
  env.dirname = () => "workspace";
  env.buildManagerPrompt = async () => "manager context";
  env.spawnManagedManager = () => { calls.push("replan"); return Promise.resolve({ childId: "manager" }); };
  poll(env)("fixture", runner);
  assert.ok(calls.includes("transition:blocked"), JSON.stringify(calls));
  assert.ok(calls.includes("autopilot.review_failure_budget_exhausted"), JSON.stringify(calls));
  assert.ok(calls.includes("replan"), JSON.stringify(calls));
  assert.ok(!calls.includes("criteria-review"), JSON.stringify(calls));
  assert.deepEqual(runner.queue, []);
});

test("periodic advance distinguishes reviewer rework from unchecked criteria", () => {
  const start = source.indexOf('if (g.status !== "review") continue;', source.indexOf("const reviewerLanes ="));
  const end = source.indexOf("                    }\n                  }\n                  if (adjudicated)", start);
  assert.ok(start >= 0 && end > start);
  const loop = source.slice(start, end);
  const exec = new Function("env", `with(env){for(const g of plan2.goals){${loop}};return calls;}`);
  const calls = [];
  const env = {
    calls, plan2: { goals: [{ id: "g-001", status: "review" }] }, r: "fixture", ln: "v1",
    st: {}, adjudicated: 0,
    unmetCriteria: () => [],
    reviewEvidence: () => ({ ok: true, attempt: "att-001" }),
    selectedModelReview: () => ({ verdict: "rework", reason: "integration test failed" }),
    requestCriteriaReview: () => calls.push("criteria-review"),
    reviewReworkStreak: () => 0,
    appendEvent: (_root, event) => calls.push(event.event),
    transition: (_root, _goal, target) => calls.push(`transition:${target}`),
    resolveAccept: () => calls.push("accept"),
    autopilotLog: () => {},
  };
  exec(env);
  assert.ok(calls.includes("transition:in_progress"), JSON.stringify(calls));
  assert.ok(calls.includes("autopilot.advance_auto_rework"), JSON.stringify(calls));
  assert.ok(!calls.includes("criteria-review"), JSON.stringify(calls));
});
