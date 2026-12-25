import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
const start = source.indexOf("    function shutdownTick(root) {");
const end = source.indexOf("    function autopilotStop(", start);
assert.ok(start >= 0 && end > start, "actual shutdown tick must exist");

function harness() {
  let now = Date.parse("2026-10-28T12:00:00Z");
  const goal = "g-001";
  const meta = { status: "blocked", blocked_reason: "waiting for review" };
  const fingerprint = () => createHash("sha256").update(JSON.stringify({
    goal, status: meta.status, reason: meta.blocked_reason,
  })).digest("hex").slice(0, 24);
  const state: any = {
    shutdown: { phase: "draining", goalIds: [goal] },
    managerRecoveryAt: new Date(now - 400_000).toISOString(),
    shutdownRecovery: { fingerprint: fingerprint(), attempts: 2, lastAt: new Date(now - 400_000).toISOString() },
  };
  const notices = new Map<string, number>();
  const events: any[] = [];
  let reconciliations = 0;
  let managerWrites = 0;
  let appendFails = false;
  const deps = {
    shutdownOperations: new Map(),
    shutdownRecoveryNotices: notices,
    readAutopilotState: () => state,
    reapStaleAttempts: () => ({ reaped: [], kept: [] }),
    reconcileExecutionLeases: () => { reconciliations++; },
    retryQueuedInstructions: async () => {},
    appendEvent: (_root: string, event: any) => {
      if (appendFails && event.event === "autopilot.shutdown_recovery_suppressed") throw Error("disk full");
      events.push(event);
    },
    autopilotLog: () => {},
    findGoalFile: () => "",
    loadGoal: () => ({ meta }),
    createHash,
    managerChildren: new Map([["workspace", "manager-1"], ["another-workspace", "manager-2"]]),
    childLiveState: () => "running",
    writeAutopilotState: () => { managerWrites++; },
    shutdownSnapshot: () => ({ remaining: 1, pendingAdmissions: 0 }),
    Date: class extends Date { static now() { return now; } },
  };
  const tick = new Function(...Object.keys(deps), source.slice(start, end) + "return shutdownTick;")(...Object.values(deps));
  return {
    tick: (root = "workspace") => tick(root),
    state, meta, notices, events, fingerprint,
    get now() { return now; },
    advance: (ms: number) => { now += ms; },
    setAppendFailure: (value: boolean) => { appendFails = value; },
    get reconciliations() { return reconciliations; },
    get managerWrites() { return managerWrites; },
  };
}

test("unchanged shutdown blockage records once while reconciliation continues", () => {
  const h = harness();
  for (let i = 0; i < 31; i++) assert.equal(h.tick(), true);
  assert.equal(h.reconciliations, 31);
  assert.equal(h.managerWrites, 0);
  assert.equal(h.events.filter(event => event.event === "autopilot.shutdown_recovery_suppressed").length, 1);
});

test("suppression reports again after cooldown or when reason, blocker, or workspace changes", () => {
  const h = harness();
  h.tick();
  h.advance(10 * 60_000 - 1);
  h.tick();
  assert.equal(h.events.length, 1);
  h.advance(1);
  h.tick();
  assert.equal(h.events.length, 2);

  h.state.shutdownRecovery.attempts = 3;
  h.state.shutdownRecovery.lastAt = new Date(h.now - 60_000).toISOString();
  h.tick();
  assert.equal(h.events.at(-1).details.reason, "same_blocker_budget");
  assert.equal(h.events.length, 3);

  h.meta.blocked_reason = "different failure";
  h.state.shutdownRecovery = { fingerprint: h.fingerprint(), attempts: 2, lastAt: h.state.shutdownRecovery.lastAt };
  h.tick();
  assert.equal(h.events.length, 4);
  assert.notEqual(h.events[3].details.fingerprint, h.events[0].details.fingerprint);

  h.tick("another-workspace");
  assert.equal(h.events.length, 5);
});

test("diagnostic write failure does not prevent recovery, and is retried next tick", () => {
  const h = harness();
  h.setAppendFailure(true);
  assert.equal(h.tick(), true);
  assert.equal(h.events.length, 0);
  h.setAppendFailure(false);
  assert.equal(h.tick(), true);
  assert.equal(h.events.length, 1);
  assert.equal(h.reconciliations, 2);
});
