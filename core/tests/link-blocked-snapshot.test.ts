import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createGoal, findGoalFile, init, loadGoal, saveGoal } from "../ops.ts";
import { addLink, linkBlockedGoals, linkBriefMaterial, linkGateReport } from "../autopilot.ts";

test("一次等待检查复用连线快照，下次检查读取最新状态和连线", () => {
  const parent = realpathSync(tmpdir());
  const workspace = mkdtempSync(join(parent, "graph-link-snapshot-"));
  const root = join(workspace, ".dsh-graph");
  init(root);
  const first = createGoal(root, { title: "前置", version: "v1", actor: "test" });
  const finish = createGoal(root, { title: "完成后开始", version: "v1", actor: "test" });
  const start = createGoal(root, { title: "开始后开始", version: "v1", actor: "test" });
  const peer = createGoal(root, { title: "实时协作", version: "v1", actor: "test" });
  addLink(root, { from: first, to: finish, kind: "end" }, "test");
  addLink(root, { from: first, to: start, kind: "start_to_start" }, "test");
  addLink(root, { from: first, to: peer, kind: "mid" }, "test");

  const file = findGoalFile(root, first);
  const linksFile = resolve(root, "autopilot-links.json");
  const originalRead = fs.readFileSync;
  let reads = 0;
  (fs as any).readFileSync = function (path: any, ...args: any[]) {
    if (typeof path === "string" && resolve(path) === linksFile) reads++;
    return (originalRead as any).call(fs, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(linkBlockedGoals(root), [
      { goal: finish, waiting_for: [first] },
      { goal: start, waiting_for: [first] },
    ]);
    assert.equal(reads, 1, "同一轮只读取一次连线文件");

    const doc = loadGoal(file);
    doc.meta.status = "in_progress";
    saveGoal(file, doc);
    assert.deepEqual(linkBlockedGoals(root), [{ goal: finish, waiting_for: [first] }]);
    assert.equal(reads, 2, "新一轮重新读取连线，不使用过期快照");
    doc.meta.status = "delivered";
    saveGoal(file, doc);
    assert.deepEqual(linkBlockedGoals(root), []);
    assert.equal(reads, 3);

    writeFileSync(linksFile, "{broken json");
    assert.throws(() => linkBlockedGoals(root), /任务连线读取失败/);
  } finally {
    (fs as any).readFileSync = originalRead;
    syncBuiltinESMExports();
    const realWorkspace = realpathSync(workspace);
    if (dirname(realWorkspace) !== resolve(parent) || !basename(realWorkspace).startsWith("graph-link-snapshot-")) {
      throw new Error("Refusing to remove an unexpected test workspace");
    }
    rmSync(realWorkspace, { recursive: true, force: true });
  }
});

test("派发简介按连线类型区分已开始、已交付和仍在等待的前置", () => {
  const parent = realpathSync(tmpdir());
  const workspace = mkdtempSync(join(parent, "graph-link-brief-"));
  const root = join(workspace, ".dsh-graph");
  try {
    init(root);
    const first = createGoal(root, { title: "前置", version: "v1", actor: "test" });
    const start = createGoal(root, { title: "开始后开始", version: "v1", actor: "test" });
    const finish = createGoal(root, { title: "完成后开始", version: "v1", actor: "test" });
    const peer = createGoal(root, { title: "实时协作", version: "v1", actor: "test" });
    addLink(root, { from: first, to: start, kind: "start_to_start" }, "test");
    addLink(root, { from: first, to: finish, kind: "end" }, "test");
    addLink(root, { from: first, to: peer, kind: "mid" }, "test");

    const file = findGoalFile(root, first);
    const doc = loadGoal(file);
    assert.equal(linkGateReport(root, start).blocked, true);
    assert.deepEqual(linkBriefMaterial(root, start).waiting.map((item) => item.id), [first]);

    for (const status of ["in_progress", "review"]) {
      doc.meta.status = status;
      saveGoal(file, doc);
      assert.equal(linkGateReport(root, start).blocked, false);
      const started = linkBriefMaterial(root, start);
      assert.deepEqual(started.waiting, [], "开始连线放行后不能把前置归入等待");
      assert.deepEqual(started.startedPredecessors.map((item) => item.id), [first]);
      assert.deepEqual(started.predecessors, [], "尚未交付的前置不能被描述为已交付");
      assert.deepEqual(linkBriefMaterial(root, finish).waiting.map((item) => item.id), [first]);
      assert.deepEqual(linkBriefMaterial(root, peer).collab.map((item) => item.id), [first]);
    }

    doc.meta.status = "delivered";
    saveGoal(file, doc);
    for (const goal of [start, finish]) {
      const delivered = linkBriefMaterial(root, goal);
      assert.deepEqual(delivered.waiting, []);
      assert.deepEqual(delivered.startedPredecessors, []);
      assert.deepEqual(delivered.predecessors.map((item) => item.id), [first]);
    }
  } finally {
    const realWorkspace = realpathSync(workspace);
    if (dirname(realWorkspace) !== resolve(parent) || !basename(realWorkspace).startsWith("graph-link-brief-")) {
      throw new Error("Refusing to remove an unexpected test workspace");
    }
    rmSync(realWorkspace, { recursive: true, force: true });
  }
});
