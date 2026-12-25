import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { init, listGoalFiles } from "../ops.ts";
import { adoptRecommendations, readAutopilotState, saveRecommendations, writeAutopilotState } from "../autopilot.ts";

test("shutdown and recommendation adoption have an ordered cross-process cutoff", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "graph-adopt-stop-"));
  init(root);
  writeAutopilotState(root, { steward: { enabled: true } });
  saveRecommendations(root, [{ title: "one", type: "feature", description: "test", criteria: [], reason: "test", score: 1 }]);
  const worker = fileURLToPath(new URL("./fixtures/adoption-stop-worker.mjs", import.meta.url));
  const children: ReturnType<typeof spawn>[] = [];
  const start = (action: string) => {
    const child = spawn(process.execPath, [worker, root, action], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let output = "";
    child.stdout?.on("data", (data) => { output += String(data); });
    child.stderr?.on("data", (data) => { output += String(data); });
    const done = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
    return { done, output: () => output };
  };
  const waitFor = async (name: string) => {
    const deadline = Date.now() + 15000;
    while (!existsSync(join(root, name)) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(join(root, name)), `worker did not reach ${name}`);
  };
  let adopter: ReturnType<typeof start> | undefined;
  let stopper: ReturnType<typeof start> | undefined;
  try {
    adopter = start("adopt");
    await waitFor("adoption-paused");
    stopper = start("stop");
    await waitFor("stop-attempted");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(existsSync(join(root, "stop-committed")), false, "shutdown cannot overtake in-flight adoption");
    writeFileSync(join(root, "continue-adoption"), "go");
    assert.equal(await adopter.done, 0, adopter.output());
    assert.equal(await stopper.done, 0, stopper.output());
    assert.ok(readAutopilotState(root).shutdown);
    assert.equal(listGoalFiles(root).length, 1);
    assert.throws(() => adoptRecommendations(root, [1], { actor: "test" }), /收尾/);
    assert.equal(listGoalFiles(root).length, 1);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.allSettled([adopter?.done, stopper?.done].filter(Boolean));
    rmSync(root, { recursive: true, force: true });
  }
});
