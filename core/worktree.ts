import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { resolve, relative, join, sep, dirname, basename } from "node:path";
import { appendEvent, readEventSnapshot as readEvents, nowIso } from "./events.ts";
import { discoverGitWorktree, isScratchWorkspace } from "./root.ts";
import { findGoalFile, loadGoal } from "./ops.ts";
import { GraphError } from "./machine.ts";

export interface WorktreeCandidate {
  id: string; goal: string; attempt: string; path: string; branch: string | null;
  head: string | null; target_branch: string | null; merged: boolean; clean: boolean;
  active: boolean; status: "candidate" | "protected" | "unknown" | "cleaned";
  reason: string | null; discovered_at: string;
}

type GitTree = { path: string; head: string | null; branch: string | null };
function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function trees(cwd: string): GitTree[] {
  const lines = git(cwd, ["worktree", "list", "--porcelain"]).split(/\r?\n/);
  const result: GitTree[] = []; let current: GitTree | null = null;
  for (const line of lines) {
    if (line.startsWith("worktree ")) { if (current) result.push(current); current = { path: resolve(line.slice(9).trim()), head: null, branch: null }; }
    else if (current && line.startsWith("HEAD ")) current.head = line.slice(5).trim() || null;
    else if (current && line.startsWith("branch ")) current.branch = line.slice(7).trim().replace(/^refs\/heads\//, "") || null;
  }
  if (current) result.push(current);
  return result;
}
function goalStatus(root: string, goal: string): string | null {
  try { return String(loadGoal(findGoalFile(root, goal)).meta.status ?? ""); } catch { return null; }
}
/**
 * g-329：attempt.md 中 `result` 的**终态取值**——命中即代表该 attempt 不再活跃。
 *
 * 该表必须与所有「结束 attempt」写入点的实际取值逐一核对，写入方新增取值时必须同步
 * 在此登记，否则 isActive 会保守地把已结束的 attempt 判为活跃，其 worktree 被
 * `protected / attempt_active` 永久锁死（放弃路径漏登记 `cancelled` 即此故障的成因）。
 * 写入点与对应事件（事件流为审计真源，见 events.ts 的追加语义）：
 *  - `abandonAttempt`（core/ops.ts）：`attempt.abandoned` → `result="cancelled"`
 *  - `unbindGoalChild` 正常解绑（core/ops.ts）：`attempt.unbound` → 原 pending 置 `result="detached"`
 *  - 解绑时被取代的旧 attempt（core/ops.ts, g-190）：`attempt.superseded` → `result="superseded"`
 *  - 评审/交付路径：`selected` / `merged` / `rejected` / `completed` / `failed`
 * 口径对齐：ops.ts 的 `attemptIsActive()`（暂缓/删除门禁）以 `detached === true || result !== "pending"`
 * 判非活跃，客户端 `hasActiveExecutionAttempt()` 亦以 `result !== "pending"` 收敛；
 * 本表是同一语义的工作树侧显式版本，只对已知终态放行，未知取值仍保守视为活跃。
 */
const ATTEMPT_TERMINAL_RESULTS = [
  "completed", "failed", "selected", "merged", "rejected", "superseded",
  "cancelled", "detached",
] as const;
function isActive(root: string, goal: string, attempt: string): boolean {
  try {
    const file = join(dirname(findGoalFile(root, goal)), "attempts", attempt, "attempt.md");
    if (!existsSync(file)) return true;
    const meta = loadGoal(file).meta as any;
    const result = meta.result;
    if (typeof result !== "string") return true;
    if (result !== "pending" && !(ATTEMPT_TERMINAL_RESULTS as readonly string[]).includes(result)) return true;
    if (result !== "pending") return false;
    // g-247: structured state is authoritative; legacy text parsing is fallback only.
    if (["working", "blocked", "done", "error"].includes(meta.status_state)) return meta.status_state === "working";
    const line = String(meta.status_line ?? "").trim().toLowerCase();
    const terminal = /(完成|完毕|空闲|等待\s*review|待命|已提交|结束|completed|idle|done|waiting\s*review)/i.test(line);
    // pending 且非明确终态一律保守视为活跃，包括 child 启动失败/本地执行。
    return !terminal;
  } catch { return true; }
}
function ancestor(cwd: string, head: string | null, target: string | null): boolean {
  if (!head || !target) return false;
  try { git(cwd, ["merge-base", "--is-ancestor", head, target]); return true; } catch { return false; }
}
function parseAssociation(tree: GitTree): { assoc: { goal: string; attempt: string } | null; reason?: string } {
  const pathName = tree.path.split(/[\\/]/).pop() ?? "";
  const pathMatch = pathName.match(/^g-(\d+)-att-(\d{2,3})$/);
  const branchMatch = tree.branch?.match(/^g-(\d+)-att-(\d{2,3})$/) ?? null;
  // g-272 att-002：reason 一律为稳定枚举（客户端按枚举做 i18n 双语映射），不再下发中文句子。
  if (!pathMatch) return { assoc: null, reason: "path_not_canonical_name" };
  const assoc = { goal: `g-${pathMatch[1]}`, attempt: `att-${String(Number(pathMatch[2])).padStart(3, "0")}` };
  if (tree.branch && !branchMatch) return { assoc, reason: "branch_not_canonical_name" };
  if (branchMatch && (branchMatch[1] !== pathMatch[1] || branchMatch[2] !== pathMatch[2])) return { assoc, reason: "path_branch_mismatch" };
  return { assoc };
}
function candidateId(goal: string, attempt: string, path: string): string { return `${goal}:${attempt}:${path}`; }

const EVIDENCE_PATH_KEYS = new Set([
  "codeRoot", "code_root", "workspace", "workspaceRoot", "workspace_root",
  "root", "path", "worktree", "worktreePath", "worktree_path",
  "canonical_root", "canonicalRoot", "mainWorktree", "main_worktree",
  "cwd", "directory", "dir",
]);

function addEvidencePath(value: string, out: Set<string>): void {
  // Structured fields can contain a path with spaces. Keep the full value
  // after trimming only wrappers; prose fields are split below.
  const trimmed = value.trim().replace(/^["'`]+|["'`]+$/g, "");
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) out.add(trimmed);
}

function pathStringsFromEvidence(value: unknown, out: Set<string>, depth = 0, key?: string): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (key && EVIDENCE_PATH_KEYS.has(key)) addEvidencePath(value, out);
    // Keep the extractor deliberately narrow: only absolute Windows paths are
    // candidates for a sibling code repository. Prompt prose may contain
    // arbitrary relative paths and must never steer admission.
    const matches = value.match(/[A-Za-z]:[\\/](?:(?:[^\s"'<>|,;:()[\]{}，。；：、】）]+)|(?:\s(?=[^\s"'<>|,;:()[\]{}，。；：、】）]*[\\/])))+/g) ?? [];
    for (const match of matches) {
      addEvidencePath(match.replace(/[),.;:，。；】\]}]+$/g, ""), out);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(-64)) pathStringsFromEvidence(item, out, depth + 1, key);
    return;
  }
  if (typeof value === "object") {
    for (const [itemKey, item] of Object.entries(value as Record<string, unknown>).slice(-128)) {
      pathStringsFromEvidence(item, out, depth + 1, itemKey);
    }
  }
}

function evidenceGitRoots(root: string): string[] {
  const graphRoot = resolve(root);
  const workspaceParent = resolve(dirname(graphRoot));
  const parentPrefix = `${workspaceParent}${sep}`.toLowerCase();
  const roots = new Set<string>();
  const paths = new Set<string>();
  try {
    for (const event of readEvents(root).slice(-256)) pathStringsFromEvidence(event?.details, paths);
  } catch {
    // A damaged event stream must not make the worktree helper throw while
    // deciding whether it can safely admit a task.
  }
  const gitRootFrom = (candidate: string): string | null => {
    const initial = resolve(candidate);
    const probes = [initial];
    // Manager directives often concatenate a path and the next Chinese word:
    // `D:\repo确认真实 Git 根`. If the exact path is absent, recover existing
    // sibling directory names that are prefixes of the final segment. Every
    // recovered candidate is still validated by Git below.
    try {
      if (!existsSync(initial)) {
        const parent = dirname(initial);
        const tail = basename(initial).toLowerCase();
        if (existsSync(parent) && statSync(parent).isDirectory()) {
          for (const entry of readdirSync(parent, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const name = entry.name.toLowerCase();
            if (tail.startsWith(name) && name.length >= 2) probes.push(join(parent, entry.name));
          }
        }
      }
    } catch {
      // An unreadable evidence parent is simply not a usable Git candidate.
    }
    const seen = new Set<string>();
    for (const start of probes) {
      let probe = start;
      for (let i = 0; i < 8; i++) {
        const probeKey = probe.toLowerCase();
        if (seen.has(probeKey)) break;
        seen.add(probeKey);
        if (!probeKey.startsWith(parentPrefix) && probeKey !== workspaceParent.toLowerCase()) break;
        let current = probe;
        try {
          if (existsSync(current) && !statSync(current).isDirectory()) current = dirname(current);
        } catch { current = dirname(current); }
        const info = discoverGitWorktree(current);
        if (info?.mainWorktree) return resolve(info.mainWorktree);
        try {
          const top = git(current, ["rev-parse", "--show-toplevel"]);
          if (top) return resolve(top);
        } catch { /* walk one parent; the evidence may point inside a worktree */ }
        const next = dirname(current);
        if (next === current) break;
        probe = next;
      }
    }
    return null;
  };
  for (const path of paths) {
    const candidate = resolve(path);
    const lower = candidate.toLowerCase();
    if (!(lower.startsWith(parentPrefix) || lower === workspaceParent.toLowerCase())) continue;
    const found = gitRootFrom(candidate);
    if (found) roots.add(found);
  }
  return [...roots].sort();
}

function codeWorkspaceCandidates(root: string): string[] {
  const resolved = resolve(root);
  const candidates = new Set<string>();
  // g-149 / 独立数据仓库支持：如果 root 名为 .dsh-graph，且其父目录是 Git 仓库，真正的工程代码库是父目录。
  // 恢复时 dsh-worktree 的缓存/忽略判定可能短暂返回 null；此处必须再用 Git 原生命令核对，
  // 否则真实仓库会被错误当成“非 Git”，进而反复失败并堵塞泳道。
  const parent = dirname(resolved);
  // A positive scratch verdict is an isolation boundary, not a discovery miss.
  // rev-parse succeeds inside ignored directories by finding the enclosing repo.
  if (isScratchWorkspace(parent)) return [];
  const parentInfo = discoverGitWorktree(parent);
  if (parentInfo) candidates.add(parentInfo.mainWorktree);
  const directInfo = discoverGitWorktree(resolved);
  if (directInfo) candidates.add(directInfo.mainWorktree);
  const directGitRoot = (cwd: string): string | null => {
    if (isScratchWorkspace(cwd)) return null;
    try {
      const top = git(cwd, ["rev-parse", "--show-toplevel"]);
      return top ? resolve(top) : null;
    } catch { return null; }
  };
  // Only the graph-root parent is considered as a fallback code workspace; this
  // preserves scratch-directory isolation for arbitrary nested paths.
  if (basename(resolved) === ".dsh-graph") {
    const parentRoot = directGitRoot(parent);
    const directRoot = directGitRoot(resolved);
    if (parentRoot) candidates.add(parentRoot);
    if (directRoot) candidates.add(directRoot);
    // A graph root can intentionally live beside its code repository (for
    // example D:\repo\.dsh-graph beside D:\repo\biu).  Use
    // existing task/worktree evidence only when it identifies exactly one
    // sibling Git root; never choose the first directory returned by fs.
    for (const evidenceRoot of evidenceGitRoots(resolved)) candidates.add(evidenceRoot);
  } else {
    const directRoot = directGitRoot(resolved);
    if (directRoot) candidates.add(directRoot);
  }
  return [...candidates].sort();
}

function resolveCodeWorkspace(root: string): string | null {
  const candidates = codeWorkspaceCandidates(root);
  return candidates.length === 1 ? candidates[0] : null;
}

export function listWorktrees(root: string, goalId?: string): WorktreeCandidate[] {
  const mainWorktree = resolveCodeWorkspace(root); if (!mainWorktree) return [];
  let list: GitTree[]; try { list = trees(mainWorktree); } catch { return []; }
  const main = resolve(mainWorktree); const target = list[0]?.branch ?? null; const out: WorktreeCandidate[] = [];
  const events = readEvents(root);
  for (const tree of list) {
    if (resolve(tree.path) === main) continue;
    const rel = relative(main, tree.path);
    let real = tree.path; try { real = realpathSync(tree.path); } catch { /* deleted/invalid path remains protected */ }
    const realRel = relative(main, real);
    const inside = rel.startsWith(`.worktrees${sep}`) && realRel.startsWith(`.worktrees${sep}`) && !realRel.startsWith(`..${sep}`);
    const parsed = parseAssociation(tree); const assoc = parsed.assoc;
    if (!assoc || (goalId && assoc.goal !== goalId)) continue;
    const id = candidateId(assoc.goal, assoc.attempt, tree.path);
    const registrations = events.filter(e => e.event === "worktree.candidate_registered" && e.details?.id === id);
    const registered = registrations.at(-1)?.details as any;
    const reused = events.some(e => (e.event === "worktree.cleaned" || e.event === "worktree.external_removed") && e.details?.id === id);
    const snapshotDrift = registered && (registered.path !== tree.path || registered.head !== tree.head || registered.branch !== tree.branch);
    const delivered = goalStatus(root, assoc.goal) === "delivered";
    let attemptMeta: any = null;
    try { const gf = findGoalFile(root, assoc.goal); const af = join(dirname(gf), "attempts", assoc.attempt, "attempt.md"); if (existsSync(af)) attemptMeta = loadGoal(af).meta; } catch { /* evidence missing */ }
    let clean = false; try { clean = git(tree.path, ["status", "--porcelain"]) === ""; } catch { clean = false; }
    const active = isActive(root, assoc.goal, assoc.attempt); const merged = ancestor(main, tree.head, target);
    let status: WorktreeCandidate["status"] = "protected"; let reason: string | null = null;
    if (!inside) { status = "unknown"; reason = "outside_canonical_worktrees"; }
    else if (reused) { status = "unknown"; reason = "reuse_suspected"; }
    else if (snapshotDrift) { status = "unknown"; reason = "snapshot_drift"; }
    else if (parsed.reason) { status = "unknown"; reason = parsed.reason; }
    else if (!attemptMeta || String(attemptMeta.goal ?? "") !== assoc.goal || String(attemptMeta.id ?? "") !== assoc.attempt) { status = "unknown"; reason = "missing_attempt_evidence"; }
    else if (!delivered) reason = "not_delivered";
    else if (active) reason = "attempt_active";
    else if (!clean) reason = "worktree_dirty";
    else if (!merged) { status = "unknown"; reason = "not_merged"; }
    else status = "candidate";
    out.push({ id, ...assoc, path: tree.path, branch: tree.branch, head: tree.head, target_branch: target, merged, clean, active, status, reason, discovered_at: nowIso() });
  }
  const seen = new Set(out.map(x => x.id));
  for (const e of events.filter(e => e.event === "worktree.candidate_registered")) {
    const d = e.details as any; if (!d?.id || seen.has(d.id) || (goalId && e.goal !== goalId)) continue;
    const external = events.some(x => x.event === "worktree.external_removed" && x.details?.id === d.id);
    const cleaned = events.some(x => x.event === "worktree.cleaned" && x.details?.id === d.id);
    out.push({ ...d, status: cleaned ? "cleaned" : "unknown", reason: cleaned ? "user_cleaned" : "externally_removed" });
    if (!external && !cleaned) appendEvent(root, { actor: "core", event: "worktree.external_removed", goal: e.goal, details: { id: d.id, path: d.path, removed_at: nowIso() } });
  }
  return out;
}
export function registerWorktreeCandidates(root: string, goal: string, actor = "core"): WorktreeCandidate[] {
  const found = listWorktrees(root, goal); const ids = new Set(readEvents(root).filter(e => e.event === "worktree.candidate_registered").map(e => String(e.details?.id)));
  for (const c of found) if (!ids.has(c.id)) appendEvent(root, { actor, event: "worktree.candidate_registered", goal, details: c });
  return found;
}
export function cleanWorktree(root: string, id: string, actor = "human:gui", confirm = false): { ok: boolean; candidate?: WorktreeCandidate; reason?: string } {
  const c = listWorktrees(root).find(x => x.id === id);
  if (!confirm) return { ok: false, ...(c ? { candidate: c } : {}), reason: "confirm_required" };
  const block = (reason: string) => { appendEvent(root, { actor, event: "worktree.clean_blocked", goal: c?.goal, details: { id, reason, candidate: c ?? null } }); return { ok: false, ...(c ? { candidate: c } : {}), reason }; };
  if (!c) return block("unknown_candidate");
  // g-272 att-002：枚举等值判断（原为对中文 reason 的字符串包含判断），语义不变。
  if (c.status === "cleaned" || (c.status === "unknown" && c.reason === "externally_removed")) return { ok: true, candidate: c, reason: "already_cleaned" };
  if (c.status !== "candidate") return block(c.reason ?? "protected");
  const mainWorktree = resolveCodeWorkspace(root); if (!mainWorktree) return block("git_unavailable");
  const main = resolve(mainWorktree); const rel = relative(main, resolve(c.path));
  if (rel === "" || rel.startsWith(`..${sep}`) || !(rel.startsWith(`.worktrees${sep}`))) return block("outside_canonical_worktrees");
  let live: GitTree | undefined; try { live = trees(main).find(x => resolve(x.path) === resolve(c.path)); } catch { return block("git_worktree_list_unavailable"); }
  if (!live || live.head !== c.head || live.branch !== c.branch) return block("live_record_drift");
  let realPath: string; try { realPath = realpathSync(live.path); } catch { return block("realpath_unavailable"); }
  const realRel = relative(main, realPath);
  if (!realRel.startsWith(`.worktrees${sep}`) || realRel === ".worktrees" || realRel.startsWith(`..${sep}`)) return block("realpath_escape");
  if (goalStatus(root, c.goal) !== "delivered" || isActive(root, c.goal, c.attempt)) return block("state_changed");
  try { git(main, ["worktree", "remove", c.path]); appendEvent(root, { actor, event: "worktree.cleaned", goal: c.goal, details: { ...c, cleaned_at: nowIso() } }); return { ok: true, candidate: c }; }
  catch (error) { return block(String(error instanceof Error ? error.message : error)); }
}

/**
 * g-283：根据目标类型计算是否默认隔离 worktree 的纯函数：
 * patch / chore / task 默认不勾选（false）；
 * 其余（feature / bug / improvement 等）默认勾选（true）。
 * 空值/非法类型按默认类型 task 处理（false）。
 */
export function defaultWorktreeForGoalType(rawType: unknown): boolean {
  if (rawType === null || rawType === undefined || rawType === "") {
    return false;
  }
  const t = String(rawType).trim().toLowerCase();
  if (t === "patch" || t === "chore" || t === "task") {
    return false;
  }
  return true;
}

export type GitCleanlinessResult =
  | { clean: true }
  | { clean: false; dirtyReason: string }
  | { clean: null; error: string };

/**
 * g-289：探测工作区/主工作树 Git 干净度（git status --porcelain）。
 * - clean=true：集成分支工作树干净，无未提交改动；
 * - clean=false：集成分支存在未提交改动（dirtyReason 记录 porcelain 摘要或状态）；
 * - clean=null：探测不可靠（非 git 仓库 / git 不可用 / 命令超时或执行失败）。
 *
 * 注：clean=null 只表示「拿不到可靠的干净度信号」。是否据此改变默认隔离，交由
 * {@link resolveWorktreeIsolationDecision} 结合可靠性语义裁定，见其注释。
 *
 * g-363：workspaceDir 若是**仓库内被 git 忽略的 scratch 目录**（仓库 `tmp/` 下的测试夹具、
 * `tmp/dsh-test/<版本>/workspace` 隔离实例），它不属于任何仓库项目 —— `git status` 给出的是
 * **外层仓库**的干净度，属于答非所问，一律按 clean=null（探测不可靠）返回，绝不伪称干净。
 */
export function detectWorkspaceCleanliness(
  workspaceDir: string,
  gitRunner?: (cwd: string, args: string[]) => string,
): GitCleanlinessResult {
  const runner = gitRunner ?? git;
  try {
    if (isScratchWorkspace(resolve(workspaceDir))) {
      return {
        clean: null,
        error: `workspace 是仓库内 git-ignored 的 scratch 目录（${workspaceDir}），不属于该仓库项目，无法判定干净度`,
      };
    }
  } catch {
    // 发现失败不影响原有探测路径（下面按原逻辑走 git status）
  }
  try {
    const out = runner(workspaceDir, ["status", "--porcelain"]);
    if (out.trim() === "") {
      return { clean: true };
    }
    const lines = out.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const summary = lines.slice(0, 3).join("; ") + (lines.length > 3 ? ` ... (+${lines.length - 3} more)` : "");
    return { clean: false, dirtyReason: summary };
  } catch (err: any) {
    return { clean: null, error: String(err?.message ?? err) };
  }
}

export interface WorktreeIsolationDecision {
  isolate: boolean;
  /** 区分四种决策来源：显式 / 脏工作区 / 干净时类型默认 / 探测失败回退按类型默认 */
  reason: "explicit" | "dirty_workspace" | "type_default" | "type_default_unknown";
  probeState?: GitCleanlinessResult;
  userMessage?: {
    zh: string;
    en: string;
  };
}

/**
 * g-289：根据目标类型与工作区干净度综合决策是否默认启用 worktree 隔离（单一可单测函数）。
 *
 * 规则（自上而下短路求值）：
 * - 规则 1（显式覆盖优先级最高）：explicitIsolate 非 undefined/null 时尊重显式参数，reason="explicit"。
 *   探测只影响默认值，永远不推翻显式选择。
 * - 规则 2（脏工作树防御，核心增量）：探测拿到「可靠」的不干净信号（clean === false）时，
 *   即使 patch/chore/task 也默认隔离（isolate=true），reason="dirty_workspace" 并附中英提示。
 *   这正是 g-280/281/282 串扰事故的防护点——事故发生在「真实 git 仓库且有未提交改动」，恰是可可靠探测到的情形。
 * - 规则 3（干净基线）：探测拿到干净的信号（clean === true）或未传入 probe 时，按类型默认：
 *   patch/chore/task=false，其余=true，reason="type_default"。
 * - 规则 4（探测不可靠的回退）：clean === null（非 git / git 不可用 / 超时等）时，
 *   「拿不到可靠信号」≠「一定不安全」，且此时也无法真正创建 worktree（准备阶段会失败即停），
 *   为避免凭空翻转默认值造成可预测性损失与误伤，回退到按类型默认，reason="type_default"。
 *   这是刻意选择的「探测不可靠 ⇒ 回退按类型默认」而非「一律强制隔离」的降级策略；
 *   真正的 fail-closed 保护体现在：一旦探测到真实脏工作树（规则 2）必升级隔离，
 *   以及显式/默认要求隔离时 prepareAttemptWorktree 在非 git 环境下仍会「失败即停」拒绝派发。
 */
export function resolveWorktreeIsolationDecision(
  rawType: unknown,
  explicitIsolate?: boolean | null,
  probeState?: GitCleanlinessResult | null,
): WorktreeIsolationDecision {
  if (explicitIsolate !== undefined && explicitIsolate !== null) {
    return {
      isolate: Boolean(explicitIsolate),
      reason: "explicit",
      ...(probeState ? { probeState } : {}),
    };
  }

  // 工作树脏：即便是 patch/chore/task 也默认启用隔离（核心增量）
  if (probeState && probeState.clean === false) {
    return {
      isolate: true,
      reason: "dirty_workspace",
      probeState,
      userMessage: {
        zh: "⚠️ 集成工作区存在未提交改动，已默认启用隔离以防串扰",
        en: "⚠️ Integration workspace has uncommitted changes; isolation enabled by default to prevent crosstalk",
      },
    };
  }

  // 探测不可靠（clean=null）：记录 unknown 回退，不伪称干净
  if (probeState && probeState.clean === null) {
    const byType = defaultWorktreeForGoalType(rawType);
    return {
      isolate: byType,
      reason: "type_default_unknown",
      probeState,
    };
  }

  // 干净工作树或无 probe：按类型默认
  const byType = defaultWorktreeForGoalType(rawType);
  return {
    isolate: byType,
    reason: "type_default",
    ...(probeState ? { probeState } : {}),
  };
}

export interface PrepareWorktreeResult {
  enabled: boolean;
  worktree: Record<string, string> | false;
  reason?: string | null;
  created?: boolean;
  reused?: boolean;
}

/**
 * g-283：派发前准备工作树（真实创建 / 幂等复用 / 失败即停）。
 * - enabled=false：不创建，返回 worktree=false 与原因；
 * - enabled=true：
 *   - 目标路径与分支已存在且匹配 → 复用（reused=true），不报错；
 *   - 路径被占用但归属/分支不匹配、非 git 仓库、git 不可用、创建失败 → 抛出 GraphError 拒绝派发；
 *   - 绝不静默降级为主树执行。
 */
export function prepareAttemptWorktree(
  root: string,
  goalId: string,
  attemptId: string,
  opts: {
    enabled: boolean;
    baselineCommit?: string | null;
    reason?: string | null;
  },
): PrepareWorktreeResult {
  if (!opts.enabled) {
    return {
      enabled: false,
      worktree: false,
      // g-289：不再臆造 "user_choice" 兜底——未启用隔离的真实原因（explicit/type_default/
      // dirty 豁免等）由调用方解析后经 reason 透传，保证 attempt 记录可观测「为何没建树」。
      reason: opts.reason || null,
      created: false,
      reused: false,
    };
  }

  const mainWorktree = resolveCodeWorkspace(root);
  if (!mainWorktree) {
    const candidates = codeWorkspaceCandidates(root);
    if (candidates.length > 1) {
      throw new GraphError(`当前看板对应多个可能的 Git 根（${candidates.join("、")}），请在目标描述或工作区设置中明确 codeRoot 后再创建隔离工作树（拒绝盲选）`);
    }
    throw new GraphError("当前工作区不是 Git 仓库或 git 不可用，无法创建隔离工作树（拒绝派发）");
  }

  try {
    git(mainWorktree, ["rev-parse", "--git-dir"]);
  } catch (e) {
    throw new GraphError(`Git 不可用或仓库无效（${(e as any)?.message ?? e}），无法创建隔离工作树（拒绝派发）`);
  }

  let baseline = "";
  if (opts.baselineCommit && opts.baselineCommit.trim()) {
    try {
      baseline = git(mainWorktree, ["rev-parse", "--verify", `${opts.baselineCommit.trim()}^{commit}`]);
    } catch {
      throw new GraphError(`基线 commit 无效或不存在（${opts.baselineCommit}），无法创建隔离工作树（拒绝派发）`);
    }
  } else {
    try {
      baseline = git(mainWorktree, ["rev-parse", "HEAD"]);
    } catch {
      throw new GraphError("仓库当前无有效提交（HEAD 不存在），无法创建隔离工作树（拒绝派发）");
    }
  }

  const seqMatch = attemptId.match(/^att-(\d+)$/);
  const seqNum = seqMatch ? Number(seqMatch[1]) : 1;
  const name2 = `${goalId}-att-${String(seqNum).padStart(2, "0")}`;
  const name3 = `${goalId}-att-${String(seqNum).padStart(3, "0")}`;

  const targetPath2 = resolve(mainWorktree, ".worktrees", name2);
  const targetPath3 = resolve(mainWorktree, ".worktrees", name3);

  let liveTrees: GitTree[] = [];
  try {
    liveTrees = trees(mainWorktree);
  } catch (e) {
    throw new GraphError(`无法读取 Git worktree 列表：${(e as any)?.message ?? e}`);
  }

  // 1. 检查是否存在已登记的匹配 worktree（支持两位或三位数字后缀）
  const existing2 = liveTrees.find((t) => resolve(t.path) === targetPath2);
  const existing3 = liveTrees.find((t) => resolve(t.path) === targetPath3);
  const matchedTree = existing2 || existing3;

  if (matchedTree) {
    const expectedBranch = matchedTree === existing2 ? name2 : name3;
    const actualBranch = matchedTree.branch?.replace(/^refs\/heads\//, "");
    const assoc = parseAssociation(matchedTree);
    if (actualBranch === expectedBranch && assoc.assoc?.goal === goalId && assoc.assoc?.attempt === attemptId) {
      let head = "";
      try {
        head = git(matchedTree.path, ["rev-parse", "HEAD"]);
      } catch {
        head = matchedTree.head ?? baseline;
      }
      return {
        enabled: true,
        created: false,
        reused: true,
        worktree: {
          path: matchedTree.path,
          relative_path: relative(mainWorktree, matchedTree.path),
          branch: `refs/heads/${expectedBranch}`,
          canonical_root: resolve(root),
          head,
        },
      };
    } else {
      throw new GraphError(
        `工作树路径已存在但归属/分支不匹配（路径: ${matchedTree.path}, 分支: ${actualBranch ?? "无"}, 目标: ${goalId}, attempt: ${attemptId}），拒绝派发`,
      );
    }
  }

  // 2. 检查候选路径是否被文件系统占用（非有效 worktree 目录或残留）
  if (existsSync(targetPath2)) {
    throw new GraphError(`工作树路径已被文件系统占用且非有效工作树（路径: ${targetPath2}），拒绝派发`);
  }
  if (existsSync(targetPath3)) {
    throw new GraphError(`工作树路径已被文件系统占用且非有效工作树（路径: ${targetPath3}），拒绝派发`);
  }

  // 3. 检查分支是否已被其他 worktree 检出
  const checkedOut2 = liveTrees.find((t) => t.branch === name2 || t.branch === `refs/heads/${name2}`);
  if (checkedOut2) {
    throw new GraphError(`分支 ${name2} 已在其他工作树（${checkedOut2.path}）检出，无法创建工作树（拒绝派发）`);
  }
  const checkedOut3 = liveTrees.find((t) => t.branch === name3 || t.branch === `refs/heads/${name3}`);
  if (checkedOut3) {
    throw new GraphError(`分支 ${name3} 已在其他工作树（${checkedOut3.path}）检出，无法创建工作树（拒绝派发）`);
  }

  // 4. 真实创建 worktree（优先规范的 2 位序号后缀）
  const chosenName = name2;
  const chosenPath = targetPath2;

  let branchExists = false;
  try {
    git(mainWorktree, ["rev-parse", "--verify", `refs/heads/${chosenName}`]);
    branchExists = true;
  } catch {
    branchExists = false;
  }

  try {
    mkdirSync(resolve(mainWorktree, ".worktrees"), { recursive: true });
    if (branchExists) {
      git(mainWorktree, ["worktree", "add", chosenPath, chosenName]);
    } else {
      git(mainWorktree, ["worktree", "add", "-b", chosenName, chosenPath, baseline]);
    }
  } catch (e) {
    throw new GraphError(
      `创建隔离工作树失败（路径: ${chosenPath}, 分支: ${chosenName}, 基线: ${baseline}）：${(e as any)?.message ?? e}`,
    );
  }

  let head = "";
  try {
    head = git(chosenPath, ["rev-parse", "HEAD"]);
  } catch {
    head = baseline;
  }

  return {
    enabled: true,
    created: true,
    reused: false,
    worktree: {
      path: chosenPath,
      relative_path: relative(mainWorktree, chosenPath),
      branch: `refs/heads/${chosenName}`,
      canonical_root: resolve(root),
      head,
    },
  };
}
