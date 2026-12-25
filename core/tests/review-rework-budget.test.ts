import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { appendEvent } from "../events.ts";
import { init, createGoal, findGoalFile } from "../ops.ts";
import { reviewReworkStreak, reviewEvidence } from "../autopilot.ts";

test("review rework budget counts only the consecutive identical unmet fingerprint", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-review-budget-"));
  try {
    init(root);
    const unmet = ["README", "测试"];
    appendEvent(root, { actor: "test", event: "autopilot.rework_requested", goal: "g-1", details: { goal: "g-1", unmet } });
    appendEvent(root, { actor: "test", event: "autopilot.rework_requested", goal: "g-1", details: { goal: "g-1", unmet: [...unmet].reverse() } });
    assert.equal(reviewReworkStreak(root, "g-1", unmet), 2);
    appendEvent(root, { actor: "test", event: "autopilot.rework_requested", goal: "g-1", details: { goal: "g-1", unmet: ["新的证据"] } });
    assert.equal(reviewReworkStreak(root, "g-1", unmet), 0);
    appendEvent(root, { actor: "test", event: "goal.transition", goal: "g-1", details: { from: "blocked", to: "planning" } });
    appendEvent(root, { actor: "test", event: "autopilot.rework_requested", goal: "g-1", details: { goal: "g-1", unmet } });
    assert.equal(reviewReworkStreak(root, "g-1", unmet), 1, "主管重新规划后应重置旧失败预算");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("review evidence rejects placeholder results and accepts a completed real result", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-review-evidence-"));
  try {
    init(root);
    const id = createGoal(root, { title: "证据门禁夹具", version: "standalone", actor: "test" });
    const goalDir = dirname(findGoalFile(root, id));
    const attDir = join(goalDir, "attempts", "att-001");
    mkdirSync(attDir, { recursive: true });
    writeFileSync(join(attDir, "attempt.md"), `---\n${JSON.stringify({ id: "att-001", goal: id, result: "completed" })}\n---\n`, "utf8");
    writeFileSync(join(goalDir, "results-att-001.md"), "placeholder: true\nstop_reason: completed\n", "utf8");
    assert.equal(reviewEvidence(root, id).ok, false);
    writeFileSync(join(goalDir, "results-att-001.md"), "placeholder: false\nstop_reason: completed\n真实验证输出\n", "utf8");
    assert.deepEqual(reviewEvidence(root, id), { ok: true, attempt: "att-001" });
    const newerDir = join(goalDir, "attempts", "att-002");
    mkdirSync(newerDir, { recursive: true });
    writeFileSync(join(newerDir, "attempt.md"), `---\n${JSON.stringify({ id: "att-002", goal: id, result: "pending" })}\n---\n`, "utf8");
    assert.equal(reviewEvidence(root, id).ok, false, "最新 pending attempt 不得回看旧结果放行");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
