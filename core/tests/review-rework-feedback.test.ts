import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { init } from "../ops.ts";
import { appendEvent } from "../events.ts";
import { pendingReworkFeedback } from "../autopilot.ts";

test("rework feedback follows the latest decision for the same goal only", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-feedback-"));
  try {
    init(root);
    const add = (event: string, goal: string, details: Record<string, unknown>) =>
      appendEvent(root, { actor: "test", event, goal, details });
    add("autopilot.rework_requested", "g-a", { unmet: ["old"] });
    add("autopilot.rework_requested", "g-b", { unmet: ["other goal"] });
    add("autopilot.rework_requested", "g-a", { unmet: ["first", "second", "third", "fourth"] });
    assert.deepEqual(pendingReworkFeedback(root, "g-a"), ["first", "second", "third"]);
    assert.deepEqual(pendingReworkFeedback(root, "g-b"), ["other goal"]);
    assert.deepEqual(pendingReworkFeedback(root, "g-c"), []);
    add("goal.transition", "g-a", { from: "in_progress", to: "review" });
    assert.deepEqual(pendingReworkFeedback(root, "g-a"), [], "a newer review expires previous feedback");
    add("autopilot.rework_requested", "g-a", { unmet: ["new\u0000 feedback"] });
    assert.deepEqual(pendingReworkFeedback(root, "g-a"), ["new feedback"]);
    add("goal.transition", "g-a", { from: "blocked", to: "planning" });
    assert.deepEqual(pendingReworkFeedback(root, "g-a"), [], "manager replanning expires old feedback");
    add("autopilot.rework_requested", "g-a", { unmet: ["x".repeat(1200)] });
    assert.equal(pendingReworkFeedback(root, "g-a")[0].length, 1000);
    add("goal.transition", "g-a", { from: "review", to: "delivered" });
    assert.deepEqual(pendingReworkFeedback(root, "g-a"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unreadable events are reported without rewriting the event log", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-feedback-corrupt-"));
  try {
    init(root);
    const file = join(root, "events.jsonl");
    writeFileSync(file, "{broken\n");
    assert.throws(() => pendingReworkFeedback(root, "g-a"), /不是合法 JSON/);
    assert.equal(readFileSync(file, "utf8"), "{broken\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unreadable feedback releases the slot, preserves the queue, and retries with a cap", () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("      let reviewFeedback;");
  const end = source.indexOf("      if (reviewFeedback.length)", start);
  assert.ok(start >= 0 && end > start);
  const run = new Function("env", `with(env){return function(){${source.slice(start, end)}}}`);
  const scheduled: Array<{ callback: () => void; delay: number }> = [];
  const calls: string[] = [];
  const runner: any = { current: { goalId: "g-a" }, queue: [], paused: null };
  const env = {
    r: runner, root: "fixture", nextId: "g-a",
    pendingReworkFeedback: () => { throw new Error("invalid event"); },
    autopilotLog: () => {},
    clearExecutionLease: () => calls.push("released"),
    autopilotDispatchNext: () => { calls.push("retried"); },
    setTimeout: (callback: () => void, delay: number) => {
      scheduled.push({ callback, delay });
      return { unref() {} };
    },
  };
  run(env)();
  assert.deepEqual(runner.queue, ["g-a"]);
  assert.equal(runner.current, null);
  assert.equal(runner.paused, "review-feedback-unavailable");
  assert.equal(runner.feedbackError, "invalid event");
  assert.deepEqual(calls, ["released"]);
  assert.equal(scheduled[0].delay, 60000);
  scheduled[0].callback();
  assert.equal(runner.paused, null);
  assert.deepEqual(calls, ["released", "retried"]);
  runner.current = { goalId: "g-a" };
  runner.feedbackRetryCount = 9;
  run(env)();
  assert.equal(scheduled[1].delay, 300000);
  runner.stopped = true;
  scheduled[1].callback();
  assert.deepEqual(calls, ["released", "retried", "released"], "stopped runner must not restart");
});
