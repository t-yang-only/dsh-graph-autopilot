/**
 * [v0.46] 判据「已验」的双口径对齐回归测试。
 *
 * 真 bug 背景（2026-10-05 实测 g-003 att-028）：本项目有两套并行的「判据已验」表述——
 *   ① meta.criteria_checked（勾选框，客户端 / graph_set_criteria 写入）；
 *   ② 判据行尾文本 `✅已验`（allCriteriaVerified 用于机器快速放行门禁 ④）。
 * `unmetCriteria` 原先只认 ①，于是执行子代理按文档要求写好 `✅已验`、落盘并 transition 到
 * review 之后，自动裁决仍判「判据未完成 3 条」并打回执行层 —— 目标在 review⇄in_progress
 * 之间死循环（事件流里 `criteria-unmet-rework` 反复出现）。
 *
 * 本测试锚定：两种口径都视为已确认；都没做才算未完成。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init, createGoal, findGoalFile, loadGoal, saveGoal, setCriteria } from "../ops.ts";
import { unmetCriteria, setCriteriaChecked } from "../autopilot.ts";

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-criteria-align-"));
  init(dir);
  return dir;
}

const ITEMS = ["第一步范围明确", "产出物可验证", "向全局目标推进可度量"];

/** 落盘后的判据条目原文（带 `N. ` 序号）—— criteria_checked 的比较口径就是它。 */
function onDiskItems(root: string, id: string): string[] {
  const doc = loadGoal(findGoalFile(root, id));
  const raw = String(doc.body ?? "").match(/##\s*质量判据\s*\n([\s\S]*?)(?=\n##\s|$)/)?.[1] ?? "";
  return raw.replace(/<!--[\s\S]*?-->/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
}

test("v0.46：勾选框全勾 → unmet 为空", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "判据口径夹具", version: "standalone", actor: "test" });
  setCriteria(root, id, ITEMS, "test");
  setCriteriaChecked(root, id, onDiskItems(root, id), "test");
  assert.deepEqual(unmetCriteria(root, id), []);
});

test("v0.46：全部行尾带 ✅已验（子代理文档要求写法）→ unmet 也为空（修复前恒为 3 条）", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "判据口径夹具", version: "standalone", actor: "test" });
  setCriteria(root, id, ITEMS.map((t) => `${t} ✅已验`), "test");
  const unmet = unmetCriteria(root, id);
  assert.deepEqual(unmet, [], `行尾 ✅已验 应视为已确认，实际未完成 ${unmet.length} 条：${JSON.stringify(unmet)}`);
});

test("v0.46：都没做（无勾选、无标记）→ 全部计入未完成", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "判据口径夹具", version: "standalone", actor: "test" });
  setCriteria(root, id, ITEMS, "test");
  assert.equal(unmetCriteria(root, id).length, 3);
});

test("v0.46：混合口径（一条勾选、一条行尾标记、一条都没做）→ 只报最后一条", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "判据口径夹具", version: "standalone", actor: "test" });
  setCriteria(root, id, ["A 判据", "B 判据 ✅已验", "C 判据"], "test");
  // 勾选框存的是**落盘后的条目原文**（带 `1. ` 序号）—— 与 unmetCriteria 的比较口径一致
  const onDisk = unmetCriteria(root, id);
  setCriteriaChecked(root, id, [onDisk[0]], "test"); // 勾中第一条（A）
  const unmet = unmetCriteria(root, id);
  assert.equal(unmet.length, 1, `只应剩 C 未完成，实际 ${JSON.stringify(unmet)}`);
  assert.ok(unmet[0].includes("C 判据"), `未完成项应为 C，实际 ${unmet[0]}`);
});

test("v0.46：标记必须在**行尾**（中间出现不算已验，避免「已验前不视为完成」这类模板串误判）", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "判据口径夹具", version: "standalone", actor: "test" });
  // 这正是模板后缀的真实形态：`✅已验前不视为完成` —— 它不是已验，必须仍算未完成
  setCriteria(root, id, ["某判据 ✅已验前不视为完成"], "test");
  const unmet = unmetCriteria(root, id);
  assert.equal(unmet.length, 1, "「✅已验前不视为完成」不是行尾标记，必须仍判未完成");
  // 对照：把它改成真正的行尾标记后就应通过
  const doc = loadGoal(findGoalFile(root, id));
  doc.meta.criteria_checked = [];
  saveGoal(findGoalFile(root, id), doc);
  setCriteria(root, id, ["某判据 ✅已验"], "test");
  assert.deepEqual(unmetCriteria(root, id), [], "真正的行尾 ✅已验 应视为已确认");
});
