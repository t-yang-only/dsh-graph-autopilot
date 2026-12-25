import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init, createGoal } from "../ops.ts";
import { reserveManagerRecovery } from "../autopilot.ts";
import { advanceRecoveryDecision } from "../autopilot.ts";

test("相同推进阻塞第三次后停止重复唤醒，指纹变化重新放行", () => {
  const first = advanceRecoveryDecision({ fingerprint: "x", previousFingerprint: null, previousCount: 0, cooldownElapsed: true, suppressedFingerprint: null });
  assert.deepEqual(first, { same: false, count: 1, exhausted: false, shouldNudge: true, shouldReportSuppressed: false });
  const second = advanceRecoveryDecision({ fingerprint: "x", previousFingerprint: "x", previousCount: 1, cooldownElapsed: true, suppressedFingerprint: null });
  assert.equal(second.shouldNudge, true); assert.equal(second.count, 2);
  const third = advanceRecoveryDecision({ fingerprint: "x", previousFingerprint: "x", previousCount: 2, cooldownElapsed: true, suppressedFingerprint: null });
  assert.equal(third.shouldNudge, true); assert.equal(third.count, 3);
  const fourth = advanceRecoveryDecision({ fingerprint: "x", previousFingerprint: "x", previousCount: 3, cooldownElapsed: true, suppressedFingerprint: null });
  assert.equal(fourth.shouldNudge, false); assert.equal(fourth.shouldReportSuppressed, true);
  const changed = advanceRecoveryDecision({ fingerprint: "y", previousFingerprint: "x", previousCount: 3, cooldownElapsed: true, suppressedFingerprint: "x" });
  assert.equal(changed.shouldNudge, true); assert.equal(changed.count, 1);
});

test("主管恢复预算在冷却后允许同一阻塞再次重规划", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-manager-recovery-"));
  init(root);
  createGoal(root, { title: "blocked", version: "v1", actor: "test" });
  const first = reserveManagerRecovery(root, "blocked");
  const second = reserveManagerRecovery(root, "gatekeeper");
  const third = reserveManagerRecovery(root, "advance-stalled");
  const suppressed = reserveManagerRecovery(root, "restart-recovery");
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, true);
  assert.equal(suppressed.allowed, false);
  assert.equal(suppressed.reason, "same_blocker_budget");
  const file = join(root, "autopilot-manager-recovery.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.lastAttemptAt = new Date(Date.now() - 11 * 60_000).toISOString();
  writeFileSync(file, JSON.stringify(saved), "utf8");
  const retried = reserveManagerRecovery(root, "advance-stalled");
  assert.equal(retried.allowed, true);
});
