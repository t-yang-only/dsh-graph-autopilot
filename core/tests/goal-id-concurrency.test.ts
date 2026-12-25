import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGoal, findGoalFile, init, loadGoal, nextGoalSeq, saveGoal } from "../ops.ts";

test("concurrent goal creation reserves unique IDs and preserves every goal", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "graph-goal-concurrency-"));
  init(root);
  const worker = fileURLToPath(new URL("./fixtures/goal-create-worker.mjs", import.meta.url));
  const children = Array.from({ length: 8 }, (_, index) => {
    const name = String(index);
    let output = "", errors = "";
    const child = spawn(process.execPath, [worker, root, name], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (data) => { output += String(data); });
    child.stderr.on("data", (data) => { errors += String(data); });
    const done = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    return { child, done, name, output: () => output, errors: () => errors };
  });
  try {
    const deadline = Date.now() + 15000;
    while (!children.every((item) => existsSync(join(root, `ready-${item.name}`))) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(children.every((item) => existsSync(join(root, `ready-${item.name}`))), "all creators must contend for g-001");
    writeFileSync(join(root, "continue"), "go");
    const codes = await Promise.all(children.map((item) => item.done));
    assert.deepEqual(codes, Array(8).fill(0), children.map((item) => item.output() + item.errors()).join("\n"));
    const results = children.map((item) => JSON.parse(item.output()) as { id: string; name: string });
    assert.equal(new Set(results.map((item) => item.id)).size, 8);
    for (const result of results) {
      assert.equal(loadGoal(findGoalFile(root, result.id)).meta.title, `goal-${result.name}`);
    }
    // A creator that died after reservation must not cause that ID to be reused.
    writeFileSync(join(root, ".goal-id-reservations", "g-009"), "");
    assert.equal(nextGoalSeq(root), "g-010");
    assert.equal(createGoal(root, { title: "after crash", version: "standalone", actor: "test" }), "g-010");
  } finally {
    for (const item of children) if (item.child.exitCode === null && item.child.signalCode === null) item.child.kill();
    await Promise.allSettled(children.map((item) => item.done));
    rmSync(root, { recursive: true, force: true });
  }
});

test("existing five-digit IDs are honored without treating legacy random IDs as a sequence", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-goal-large-id-"));
  try {
    init(root);
    const id = createGoal(root, { title: "legacy", version: "standalone", actor: "test" });
    const file = findGoalFile(root, id);
    const goal = loadGoal(file);
    goal.meta.id = "g-10000";
    saveGoal(file, goal);
    saveGoal(join(root, "backlog", "legacy-random.md"), {
      ...goal, meta: { ...goal.meta, id: "g-77647351" },
    });
    assert.equal(nextGoalSeq(root), "g-10001");
    assert.equal(createGoal(root, { title: "next", version: "standalone", actor: "test" }), "g-10001");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
