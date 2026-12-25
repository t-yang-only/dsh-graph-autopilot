import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init, createGoal, findGoalFile, loadGoal } from "../ops.ts";
import { applyManagerResult, buildManagerPrompt, extractManagerPayload, listInstructions } from "../autopilot.ts";

test("主管技术决定能指导未阻塞任务，重复结果不重复排队", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-manager-guide-")); init(root);
  const goal = createGoal(root, { title: "冒烟验证", version: "standalone", actor: "test" });
  const before = loadGoal(findGoalFile(root, goal)).meta.status;
  const input = { taskInstructions: [{ goal, text: "采用已有备份脚本，记录两处版本号并完成冒烟。", delivery: "guide" }] };
  applyManagerResult(root, input as any, "system:autopilot");
  applyManagerResult(root, input as any, "system:autopilot");
  const messages = listInstructions(root);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].goal, goal);
  assert.equal(messages[0].delivery, "guide");
  assert.equal(messages[0].status, "queued");
  assert.equal(messages[0].attempts, 0);
  assert.match(messages[0].text, /采用已有备份脚本/);
  assert.equal(loadGoal(findGoalFile(root, goal)).meta.status, before);
  assert.match(buildManagerPrompt(root, root), /指令待投递（并非已送达）/);
  assert.match(buildManagerPrompt(root, root), /采用已有备份脚本/);
});

test("主管指令校验真实目标、非空内容及投递方式，错误可见且不污染队列", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-manager-guide-")); init(root);
  const goal = createGoal(root, { title: "检查", version: "standalone", actor: "test" });
  const result: any = applyManagerResult(root, { taskInstructions: [
    { goal: "g-nonexistent", text: "不要伪造目标" },
    { goal, text: " " },
    { goal, text: "不要偷偷变更模式", delivery: "approve" },
  ] } as any, "system:autopilot");
  assert.equal(listInstructions(root).length, 0);
  assert.equal(result.instructionErrors.length, 3);
});

test("仅含任务指令的主管JSON也能被识别", () => {
  const payload = { taskInstructions: [{ goal: "g-001", text: "继续验证", delivery: "guide" }] };
  assert.deepEqual(extractManagerPayload(JSON.stringify({ analysis: "已决定", result: payload })), payload);
});
