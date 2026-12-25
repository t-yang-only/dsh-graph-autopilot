/** g-009：注入留痕 —— 「技能/预设的登记 → 落库（goal.md frontmatter 的 skill_refs / agent_preset）
 *  → 派发时注入 brief → 事后可核对」这条链路的**最后一环**。
 *
 * 为什么需要本套件：代码改了不等于链路可核对。派发产物此前只记通用 brief ⇒「这次到底注入了哪些
 * 技能与预设」只能读插件源码推断。本套件把质量判据钉成可复跑的断言：
 *   ① 派发后 attempt 产物/事件流能读到「本次实际注入的技能与预设清单」，且与 frontmatter 逐字一致；
 *   ② 反向对照：清空 skill_refs / agent_preset 后派发，产物中**不得出现**技能/预设注入段
 *      （证明清单来自登记值，而不是固定文案）；
 *   ③ 负向用例：登记一个**确实不存在**的技能名（夹具 zzz-not-a-skill）必须有**可见告警**，
 *      不得静默忽略。**不得拿 ai-config 当"不存在的样本"**——它真实存在于 ~/.agents/skills
 *      （见本文件「多根核实」一例：技能目录是多根的，判定存在性前必须枚举全部根）。
 *
 * 端到端部分走**真实派发路径**：宿主 autopilot 泳道（autopilot_run_lane）→ dispatchExecutionAttempt
 * → startAttempt → attempt.md / attempt.started 事件。宿主桩见 _g374-harness.ts。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import {
  init,
  createGoal,
  setCriteria,
  findGoalFile,
  loadGoal,
  startAttempt,
  transition,
  buildInjectionTrace,
  formatInjectionWarningsSection,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { setGoalExtras } from "../autopilot.ts";
import { createHarness } from "./_g374-harness.ts";

const SKILL_SECTION_MARK = "【本目标指定技能（必须加载并遵循）】";
const PRESET_SECTION_MARK = "【本目标指定 Agent 预设】";
const WARN_SECTION_MARK = "【技能登记核对未通过（必须处理）】";

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g009-"));
  init(dir);
  return dir;
}

/** 多根夹具：root-a 有 anysearch、root-b 有 ai-config、root-missing 刻意不创建。 */
function fixtureRoots(): { roots: string[]; a: string; b: string; missing: string } {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g009-roots-"));
  const a = join(dir, "root-a");
  const b = join(dir, "root-b");
  const missing = join(dir, "root-missing");
  mkdirSync(join(a, "anysearch"), { recursive: true });
  writeFileSync(join(a, "anysearch", "SKILL.md"), "# anysearch\n", "utf8");
  mkdirSync(join(b, "ai-config"), { recursive: true });
  writeFileSync(join(b, "ai-config", "SKILL.md"), "# ai-config\n", "utf8");
  return { roots: [a, b, missing], a, b, missing };
}

/** 生成一个"材料齐全、可被泳道派发"的目标（描述 + 已确认判据 + 非 draft/非 in_progress）。
 *  in_progress 会被就绪判定按「已在执行中」阻断（本目标尚无绑定子代理），draft 会被按草稿阻断；
 *  真实链路里正是「泳道就绪判定放行 → 派发时 ensureExecutionInProgress 再进 in_progress」。 */
function readyGoal(root: string, id?: { title?: string }) {
  const goal = createGoal(root, {
    title: id?.title ?? "g-009 泳道夹具",
    description: "描述完整。",
    version: "v1.0",
    actor: "human:gui",
  });
  setCriteria(root, goal, ["判据：注入留痕可核对"], "human:gui");
  if (String(loadGoal(findGoalFile(root, goal)).meta.status ?? "") === "draft") {
    transition(root, goal, "planning", { actor: "human:gui" });
  }
  return goal;
}

/** 从宿主桩捕获的派发请求里取出最终 prompt 文本（真实形状：{ provider, label, request: { prompt: [{type,text}] } }）。 */
function promptTextOf(req: any): string {
  const p = req?.request?.prompt ?? req?.prompt;
  if (typeof p === "string") return p;
  if (Array.isArray(p)) return p.map((x: any) => (typeof x === "string" ? x : x?.text ?? "")).join("\n");
  return "";
}

/** 调工具：autopilot_* 这类工具注册的是 `run`（不是 `execute`），两种都要能调。 */
async function callTool(h: any, name: string, args: any) {
  const t = h.toolsByName.get(name);
  assert.ok(t, `工具未注册：${name}`);
  const fn = typeof t.execute === "function" ? t.execute.bind(t) : t.run?.bind(t);
  assert.ok(typeof fn === "function", `工具 ${name} 既无 execute 也无 run`);
  return await fn(args, h.execContext);
}

async function waitFor(fn: () => boolean, ms = 6000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
}

/** 跑一条真实泳道直到它派发出第一个 attempt，返回可核对的产物快照。 */
async function runLaneOnce(meta: { skillRefs?: string[]; preset?: string | null; envRoots?: string }) {
  const h = createHarness();
  writeFileSync(join(h.root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
  const goal = readyGoal(h.root);
  if (meta.skillRefs !== undefined || meta.preset !== undefined) {
    setGoalExtras(h.root, goal, {
      skill_refs: meta.skillRefs ?? [],
      preset: meta.preset ?? null,
      actor: "human:gui",
    });
  }
  const prevEnv = process.env.DSH_GRAPH_SKILL_ROOTS;
  if (meta.envRoots) process.env.DSH_GRAPH_SKILL_ROOTS = meta.envRoots;
  let laneErr: unknown = null;
  try {
    try {
      await callTool(h, "autopilot_run_lane", { version: "v1.0" });
    } catch (e) {
      laneErr = e;
    }
    const dispatched = await waitFor(() => h.capturedRequests.length > 0);
    const prompt = promptTextOf(h.capturedRequests[0]);
    const frontmatter = loadGoal(findGoalFile(h.root, goal)).meta;
    const attDir = join(dirname(findGoalFile(h.root, goal)), "attempts");
    const attIds = existsSync(attDir) ? readdirSync(attDir).sort() : [];
    const attempt = attIds.length
      ? loadGoal(join(attDir, attIds[attIds.length - 1], "attempt.md")).meta
      : null;
    return { h, goal, prompt, dispatched, frontmatter, attempt, laneErr, attIds };
  } finally {
    try { await callTool(h, "autopilot_stop_lane", {}); } catch { /* 已停或无泳道 */ }
    if (prevEnv === undefined) delete process.env.DSH_GRAPH_SKILL_ROOTS;
    else process.env.DSH_GRAPH_SKILL_ROOTS = prevEnv;
  }
}

// ---------------------------------------------------------------------------
// 判据①内核：留痕以登记值为唯一来源（逐字、多根、诚实记录"没查哪里"）
// ---------------------------------------------------------------------------

test("g-009 判据①内核：留痕逐字来自登记值；多根各自命中；未搜索的候选根如实记录", () => {
  const { roots, a, b, missing } = fixtureRoots();
  const trace = buildInjectionTrace(
    { skill_refs: ["anysearch", "ai-config"], agent_preset: "expert-mode" },
    { skillRoots: roots },
  );
  assert.deepEqual(trace.skills, ["anysearch", "ai-config"], "技能清单逐字来自登记值（顺序不变、不加工）");
  assert.equal(trace.preset, "expert-mode", "预设名逐字留痕");
  assert.deepEqual(trace.resolutions.map((r) => r.resolved), [true, true], "两个技能都必须命中");
  assert.ok(trace.resolutions[0].path?.startsWith(resolve(a)), "第一个技能命中 root-a");
  assert.ok(trace.resolutions[1].path?.startsWith(resolve(b)), "多根：只查第一个根是不够的（命中了 root-b）");
  assert.deepEqual(trace.warnings, [], "全部命中时不得产生任何告警");
  assert.equal(formatInjectionWarningsSection(trace), "", "无告警 ⇒ 不产生任何注入/告警段");
  assert.deepEqual(trace.roots, [resolve(a), resolve(b)], "roots 只列真实存在、已搜索的根");
  assert.deepEqual(trace.roots_missing, [resolve(missing)], "不存在的候选根要如实记录，而不是把『没查』说成『没有』");
});

test("g-009 判据①：留痕不加工登记值（前后空白逐字保留），未命中即为可见告警", () => {
  const { a } = fixtureRoots();
  // 注意：只断言「前后空白」这一条 —— 大小写在 Windows/macOS 的文件系统上不敏感，
  // 拿大小写当判据会变成平台相关的假断言（本机实测 "AnySearch" 会命中 anysearch/SKILL.md）。
  const trace = buildInjectionTrace({ skill_refs: [" anysearch ", "anysearch"] }, { skillRoots: [a] });
  assert.deepEqual(trace.skills, [" anysearch ", "anysearch"], "逐字保留（不 trim、不归一，避免对账时漂移）");
  assert.equal(trace.resolutions[0].resolved, false, "带前后空白的登记值不会被静默 trim 后命中");
  assert.equal(trace.warnings.length, 1, "未命中必须出告警（写错登记值要看得见，不能静默）");
  assert.ok(trace.warnings[0].includes(" anysearch "));
});

test("g-009 判据②内核：登记为空 ⇒ 清单为空（[] / null）且不产生任何注入段", () => {
  const { a } = fixtureRoots();
  for (const meta of [{}, { skill_refs: [], agent_preset: "" }, { skill_refs: ["", "   "], agent_preset: "   " }]) {
    const trace = buildInjectionTrace(meta, { skillRoots: [a] });
    assert.deepEqual(trace.skills, [], "[] 是『明确登记为空』，不是『未采集』");
    assert.equal(trace.preset, null);
    assert.deepEqual(trace.warnings, []);
    assert.equal(formatInjectionWarningsSection(trace), "", "登记为空 ⇒ 不得出现技能/预设注入段");
  }
});

test("g-009 判据③内核：确实不存在的技能名（zzz-not-a-skill）必须产生可见告警", () => {
  const { roots, missing } = fixtureRoots();
  const trace = buildInjectionTrace(
    { skill_refs: ["zzz-not-a-skill"], agent_preset: "expert-mode" },
    { skillRoots: roots },
  );
  assert.equal(trace.warnings.length, 1, "未命中必须有告警，不得静默忽略");
  const section = formatInjectionWarningsSection(trace);
  assert.ok(section.startsWith(WARN_SECTION_MARK), "告警段必须有醒目标题");
  assert.ok(section.includes("zzz-not-a-skill"), "告警要点名是哪个登记值没命中");
  assert.ok(section.includes("未命中"));
  assert.ok(section.includes(resolve(missing)), "告警必须写出『哪些候选根没被搜索』（诚实记录核查边界）");
  assert.ok(section.includes("不要静默忽略"), "告警必须写明处置要求");
});

test("g-009 多根核实（本机）：ai-config / anysearch 在真实多根下能命中——不得复现『只查一个根 ⇒ 误判不存在』", { skip: existsSync(join(homedir(), ".agents", "skills", "ai-config", "SKILL.md")) ? false : "本机无 ~/.agents/skills/ai-config"},
  () => {
    const trace = buildInjectionTrace({ skill_refs: ["anysearch", "ai-config"], agent_preset: "expert-mode" });
    assert.deepEqual(trace.warnings, [], `真实登记值不得报不存在（已枚举根=${JSON.stringify(trace.roots)}）`);
    assert.ok(trace.roots.length >= 1, "本机至少要枚举到一个真实技能根");
  });

// ---------------------------------------------------------------------------
// 判据①产物侧：attempt.md 与 attempt.started 同源同值
// ---------------------------------------------------------------------------

test("g-009 判据①产物侧：attempt.md 与事件流同时记下注入清单，且逐字等于 frontmatter 登记值", () => {
  const root = tmpRoot();
  const goal = createGoal(root, { title: "落盘夹具", description: "描述完整。", version: "v1.0", actor: "human:gui" });
  setCriteria(root, goal, ["判据：留痕可核对"], "human:gui");
  setGoalExtras(root, goal, { skill_refs: ["anysearch", "ai-config"], preset: "expert-mode", actor: "human:gui" });
  const goalFile = findGoalFile(root, goal);
  const doc = loadGoal(goalFile);
  const { roots } = fixtureRoots();

  const attId = startAttempt(root, goal, {
    executor: "test",
    actor: "test",
    attemptBrief: "夹具 brief",
    injectionTrace: buildInjectionTrace(doc.meta, { skillRoots: roots }),
  });

  const attDoc = loadGoal(join(dirname(goalFile), "attempts", attId, "attempt.md"));
  assert.deepEqual(attDoc.meta.injected_skills, doc.meta.skill_refs, "attempt.md 的清单必须与 frontmatter 逐字一致");
  assert.equal(attDoc.meta.injected_preset, doc.meta.agent_preset);
  assert.deepEqual(attDoc.meta.injection_check.resolutions.map((r: any) => r.name), doc.meta.skill_refs, "核对明细逐项对应登记值");

  const started = readEvents(root).filter((e) => e.event === "attempt.started" && e.details?.attempt === attId).pop();
  assert.ok(started, "必须有 attempt.started 事件");
  assert.deepEqual(started.details.injected_skills, doc.meta.skill_refs, "事件流侧与产物侧同源同值");
  assert.equal(started.details.injected_preset, doc.meta.agent_preset);
  assert.ok(started.details.injection_check, "事件流同时带核对明细（多根/告警）");
});

// ---------------------------------------------------------------------------
// 端到端（真实派发路径：autopilot 泳道 → dispatchExecutionAttempt → attempt.md）
// ---------------------------------------------------------------------------

test("g-009 判据①端到端：泳道派发后，brief 与 attempt.md 都能读到本次注入的技能/预设清单", async () => {
  const fx = fixtureRoots();
  const r = await runLaneOnce({
    skillRefs: ["anysearch", "ai-config"],
    preset: "expert-mode",
    envRoots: [fx.a, fx.b].join(process.platform === "win32" ? ";" : ":"),
  });
  assert.ok(r.dispatched, `泳道必须派发 attempt（laneErr=${String((r.laneErr as any)?.message ?? r.laneErr)}）`);
  assert.ok(r.prompt.includes(SKILL_SECTION_MARK), "brief 必须包含技能注入段");
  assert.ok(r.prompt.includes("- anysearch") && r.prompt.includes("- ai-config"), "brief 里的技能名逐字来自登记值");
  assert.ok(r.prompt.includes(`${PRESET_SECTION_MARK}请按「expert-mode」`), "brief 必须包含预设注入段");
  assert.ok(!r.prompt.includes(WARN_SECTION_MARK), "全部命中时不得出现告警段");

  assert.ok(r.attempt, "attempt.md 必须存在");
  assert.deepEqual(r.attempt!.injected_skills, r.frontmatter.skill_refs, "产物清单逐字等于 frontmatter 的 skill_refs");
  assert.deepEqual(r.attempt!.injected_skills, ["anysearch", "ai-config"]);
  assert.equal(r.attempt!.injected_preset, r.frontmatter.agent_preset);
  assert.equal(r.attempt!.injected_preset, "expert-mode");

  const started = readEvents(r.h.root).filter((e) => e.event === "attempt.started").pop();
  assert.ok(started, "事件流必须记 attempt.started");
  assert.deepEqual(started!.details.injected_skills, r.frontmatter.skill_refs, "事件流侧同样可核对");
  assert.equal(started!.details.injected_preset, r.frontmatter.agent_preset);
});

test("g-009 判据②端到端（反向对照）：清空登记后派发，产物中不得出现技能/预设注入段", async () => {
  const r = await runLaneOnce({ skillRefs: [], preset: "" });
  assert.ok(r.dispatched, `泳道必须派发 attempt（laneErr=${String((r.laneErr as any)?.message ?? r.laneErr)}）`);
  assert.ok(!r.prompt.includes(SKILL_SECTION_MARK), "未登记技能 ⇒ brief 不得出现技能注入段（证明清单来自登记值，不是固定文案）");
  assert.ok(!r.prompt.includes(`${PRESET_SECTION_MARK}请按`), "未登记预设 ⇒ brief 不得出现预设注入段");
  assert.ok(!r.prompt.includes(WARN_SECTION_MARK), "登记为空不是『未命中』，不得误报告警");
  assert.deepEqual(r.attempt!.injected_skills, [], "[] = 明确登记为空");
  assert.equal(r.attempt!.injected_preset, null);
});

test("g-009 判据③端到端（负向）：登记确实不存在的技能名时，brief 给出可见告警而非静默忽略", async () => {
  const r = await runLaneOnce({ skillRefs: ["zzz-not-a-skill"], preset: "expert-mode" });
  assert.ok(r.dispatched, `泳道必须派发 attempt（laneErr=${String((r.laneErr as any)?.message ?? r.laneErr)}）`);
  assert.ok(r.prompt.includes(WARN_SECTION_MARK), "未登记的技能名必须在 brief 里可见告警");
  assert.ok(r.prompt.includes("zzz-not-a-skill"));
  assert.equal(r.attempt!.injection_check.warnings.length, 1, "告警必须同时落进产物");
  assert.deepEqual(r.attempt!.injected_skills, ["zzz-not-a-skill"], "登记值逐字留痕（哪怕是错的登记值）");
});
