import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");

test("scheduler recovery task is single-flight per workspace and operation", async () => {
  const start = source.indexOf("  const schedulerTaskFlights = new Map();");
  const end = source.indexOf("  // g-112：统一 root 解析", start);
  assert.ok(start >= 0 && end > start);
  const api = new Function(`${source.slice(start, end)}; return { scheduleSchedulerTask, schedulerTaskFlights };`)();
  let starts = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const task = () => {
    starts += 1;
    return gate;
  };

  const first = api.scheduleSchedulerTask("workspace-a", "instruction-recovery", task);
  const second = api.scheduleSchedulerTask("workspace-a", "instruction-recovery", task);
  const otherOperation = api.scheduleSchedulerTask("workspace-a", "dispatch-next", task);
  const otherWorkspace = api.scheduleSchedulerTask("workspace-b", "instruction-recovery", task);

  assert.strictEqual(first, second);
  assert.notStrictEqual(first, otherOperation);
  assert.notStrictEqual(first, otherWorkspace);
  await Promise.resolve();
  assert.equal(starts, 3);
  assert.equal(api.schedulerTaskFlights.size, 3);

  release();
  await Promise.all([first, otherOperation, otherWorkspace]);
  assert.equal(api.schedulerTaskFlights.size, 0);

  await api.scheduleSchedulerTask("workspace-a", "instruction-recovery", task);
  assert.equal(starts, 4);
});
