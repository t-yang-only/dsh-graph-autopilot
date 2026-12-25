// [autopilot-fork] 自动驾驶面板 + 模板行 —— 推荐卡/模板卡（标准卡片，可拖进泳道直接建目标）+ 全局目标/全局提示词 + 执行状态行（启停在泳道行头 ▶/■）+ 归档行。
// 工厂作用域组件；自取数据（/api/dsh-graph-autopilot/*），不侵入看板数据流。
// 拖拽协议：卡片 onDragStart 记 apDragPick（工厂作用域），看板泳道落点 onDrop 调 apAdoptIntoLane(target)。
//   target = 版本 slug（落进该版本）| "standalone"（独立目标）| null（草稿/backlog）
// ⚠️ 落点侧必须**无条件挂载** onDragOver/onDrop（不能只在看板自身拖拽状态 anyDrag 为真时才挂）——
//   推荐/模板卡的拖拽不经过看板的 React drag state，条件挂载会让落点根本不存在（曾致「拖上去没反应」）。
let apDragPick = null; // {kind:"rec"|"tpl", idx}
let apPanelWorkspace = null;
let apNoticeSink = null; // AutopilotPanel 挂载时注册：给协议函数（非 React 上下文）回显结果
// i18n-keep(category-a)：API排队和真实上游响应诊断，不将响应块或字符数当作token。
function apApiQueueStatus(queue) {
  const seconds = value => Math.floor(Math.max(0, Number.isFinite(value) ? value : 0) / 1000);
  const waiting = Math.max(0, Number(queue?.waitingResponse) || 0);
  const longest = seconds(queue?.longestResponseWaitMs);
  const title = [
    `仅托管子任务跨工作区共用请求队列，普通对话不限流；托管请求至少间隔 ${seconds(queue?.startIntervalMs ?? 3000)} 秒`,
    queue?.queued > 0 ? `最长排队 ${seconds(queue.oldestQueuedMs)} 秒` : "当前没有排队请求",
    ...(queue?.activeRequests ?? []).map(request => `${[request.backend ?? request.provider, request.model].filter(Boolean).join(" / ") || "请求"}：${request.phase === "waiting-response" ? `等待上游响应 ${seconds(request.ageMs)} 秒` : request.phase === "external" ? `外部执行 ${seconds(request.ageMs)} 秒` : `接收中，距最近响应 ${seconds(request.quietMs)} 秒`}`),
    `托管模型首响应等待上限 ${seconds(queue?.firstResponseTimeoutMs ?? 180000)} 秒；响应中断等待上限 ${seconds(queue?.responseIdleTimeoutMs ?? 300000)} 秒。超时会中止本次请求并释放槽位，由任务恢复流程处理；普通对话不受此限制。`,
    "收到响应不代表已有Token用量；外部 Codex/Claude 执行仍等待原生结果，不按流式响应超时取消。",
  ].join("\n");
  return { title, waiting, longest, label: `API ${queue?.active ?? 0}/${queue?.limit ?? 6} · 排队 ${queue?.queued ?? 0}${waiting ? ` · 待响应 ${waiting}（${longest}秒）` : ""}` };
}
function apDragStart(kind, idx, workspace = apPanelWorkspace, scope = "workspace") { apDragPick = { kind, idx, workspace, scope }; }
function apDragEnd() { apDragPick = null; }
function apNotify(text) { try { apNoticeSink && apNoticeSink(text); } catch { /* 面板未挂载 */ } }
function apAdoptIntoLane(target, workspace = apPanelWorkspace) {
  const pick = apDragPick;
  apDragPick = null;
  if (!pick || !workspace) return;
  // i18n-keep(category-a)：跨工作区拖放必须明确目标且仅共享模板可跨区。
  if (pick.workspace && pick.workspace !== workspace && !(pick.kind === "tpl" && pick.scope === "global")) {
    apNotify("❌ 请在原工作区放置该条目"); return;
  }
  const version = target === undefined ? null : target;
  // [v0.18] 从回收站拖出：恢复该目标并直接落到目标泳道
  if (pick.kind === "trash") {
    // [v0.51] 三种语义：① 版本条目（drag key 前缀 "v:"）→ restore-version 整体还原；
    // ② 落在草稿行（target=null）→ to-draft 撤回草稿（force，与看板卡片「→草稿」同路径）；
    // ③ 落在版本/独立泳道 → restore-goal 落到该泳道。
    const dragKey = String(pick.idx ?? "");
    const isVersion = dragKey.startsWith("v:");
    // i18n-keep(category-a)：本处新增的用户可见提示文案按要求直接使用中文（不新增 i18n 词条）。
    apNotify("… 正在从回收站恢复到 " + (version || "草稿"));
    const body = isVersion
      ? { action: "restore-version", dir: dragKey.slice(2) }
      : version
        ? { action: "restore-goal", goal: dragKey, version }
        : { action: "to-draft", goal: dragKey, force: true };
    fetch("/api/dsh-graph-autopilot/trash", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, ...body }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：本段恢复结果提示文案按要求直接使用中文（不新增 i18n 词条）。
        if (!ok) { apNotify("❌ 恢复失败：" + (d?.error ?? "未知错误")); return; }
        apNotify("✅ 已恢复并落到 " + (version || "草稿") + "：" + (d?.restored ?? ""));
        window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
        window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: d }));
      })
      // i18n-keep(category-a)：本处新增的用户可见提示文案按要求直接使用中文（不新增 i18n 词条）。
      .catch((e) => apNotify("❌ 网络错误：" + (e?.message ?? e)));
    return;
  }
  const isTpl = pick.kind === "tpl";
  const payload = isTpl
    ? { workspace, template: pick.idx, version }
    : { workspace, picks: [pick.idx], version };
  apNotify("… 正在按" + (isTpl ? "模板" : "推荐") + "建目标");
  fetch("/api/dsh-graph-autopilot/" + (isTpl ? "template-apply" : "adopt"), {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      if (!ok) { apNotify("❌ 建目标失败：" + (d?.error ?? "未知错误")); return; }
      const names = (d?.created ?? []).map((c) => `${c.id} ${c.title}`).join("、");
      apNotify("✅ 已建目标：" + (names || "—") + (payload.version ? "（" + payload.version + "）" : "（草稿）"));
      window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: d }));
    })
    .catch((e) => apNotify("❌ 网络错误：" + (e?.message ?? e)));
}

// ---------------------------------------------------------------------------
// [v0.24] 行运行按钮：运行中的泳道按钮变绿并可点中断，附「运行中」提示
// ---------------------------------------------------------------------------
let apRunState = { version: null, paused: null };
const apRunSubs = new Set();
let apRunTimer = null;
function apRunEnsurePoll() {
  if (apRunTimer) return;
  apRunTimer = setInterval(() => {
    if (!apPanelWorkspace) return;
    fetch("/api/dsh-graph-autopilot/state?workspace=" + encodeURIComponent(apPanelWorkspace), { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.ok) return;
        apRunState = { version: d.runner?.version ?? null, paused: d.runner?.paused ?? null };
        for (const s of apRunSubs) { try { s(apRunState); } catch { /* 订阅者已卸载 */ } }
      })
      .catch(() => {});
  }, 5000);
  if (apRunTimer.unref) apRunTimer.unref();
}

function LaneRunButton(props) {
  const version = props?.lane ? String(props.lane) : "";
  const label = props?.label ?? version;
  const [st, setSt] = React.useState(apRunState);
  React.useEffect(() => {
    apRunEnsurePoll();
    const s = (v) => setSt(v);
    apRunSubs.add(s);
    s(apRunState);
    return () => { apRunSubs.delete(s); };
  }, []);
  const running = !!version && st.version === version;
  // [v0.28] 问题(P1)：按钮只用图标——原「■ 运行中」文字太宽，绝对定位在行头右侧会盖住「后端/交互」等泳道标题。
  // 运行中=绿色「■」（title 说明点此中断），未运行=灰「▶」；padding 收窄为 "0 4px"。位置约定不变（right:34，旁边 right:6 是「＋」）。
  const base = { ...AP_ROW_BTN, position: "absolute", right: 34, top: 8, bottom: "auto", fontSize: 11, padding: "0 4px", lineHeight: 1.4 };
  return h("button", {
    style: running ? { ...base, background: "#2e9e5b", borderColor: "#2e9e5b", color: "#fff", fontWeight: 700 } : base,
    className: "dg-btn",
    "data-ap-run-btn": version,
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    title: running ? "运行中：点此中断" : "自动驾驶本行：逐目标 收集→执行→评审→交付",
    onClick: (e) => { e.stopPropagation(); if (running) apStopLane(label); else apRunLane(version, label); },
  }, running ? "■" : "▶");
}

/** [v0.20] 行自带 ▶：直接在这个泳道行上启动自动驾驶（不用回面板） */
function apRunLane(version, label) {
  if (!version || !apPanelWorkspace) return;
  apNotify("▶ 正在启动「" + (label || version) + "」的自动驾驶…");
  fetch("/api/dsh-graph-autopilot/run", {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspace: apPanelWorkspace, version }),
  })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      if (!ok) { apNotify("❌ 启动失败：" + (d?.error ?? "未知错误")); return; }
      apNotify("✅ 已启动自动驾驶：" + (label || version));
      window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: d }));
    })
    .catch((e) => apNotify("❌ 网络错误：" + (e?.message ?? e)));
}

/** [v0.20] 行自带 ⏸：中断本行自动驾驶 */
function apStopLane(label) {
  if (!apPanelWorkspace) return;
  apNotify("⏸ 正在中断" + (label ? "「" + label + "」" : "") + "的自动驾驶…");
  fetch("/api/dsh-graph-autopilot/stop", {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspace: apPanelWorkspace }),
  })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      if (!ok) { apNotify("❌ 中断失败：" + (d?.error ?? "未知错误")); return; }
      apNotify("⏸ 已中断本行自动驾驶");
      window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: d }));
    })
    .catch((e) => apNotify("❌ 网络错误：" + (e?.message ?? e)));
}

/** Move a board goal into the recycle bin; preserve the existing storage API. */
function apArchiveGoal(goalId, collection = "trash", workspace = apPanelWorkspace) {
  if (!goalId || !workspace) return;
  const archiving = collection === "archive";
  // i18n-keep(category-a)：本处新增的用户可见提示文案按要求直接使用中文（不新增 i18n 词条）。
  apNotify((archiving ? "… 正在归档：" : "… 正在移入回收站：") + goalId);
  fetch("/api/dsh-graph-autopilot/archive", {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspace, goal: goalId, collection }),
  })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      if (!ok) { apNotify((archiving ? "❌ 归档失败：" : "❌ 移入回收站失败：") + (d?.error ?? "未知错误")); return; }
      apNotify(archiving ? "📥 已归档：" + goalId : "🗑 已移入回收站：" + goalId + "（可在看板底部「回收站」行恢复或回草稿）");
      window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
      window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: { archived: goalId } }));
    })
    .catch((e) => apNotify("❌ 网络错误：" + (e?.message ?? e)));
}

function AutopilotPanel(props) {
  const workspace = props?.workspace ?? null;
  const requestScope = apUseRequestScope(workspace);
  apPanelWorkspace = workspace;
  const [st, setSt] = apUseWorkspaceState(requestScope, null);
  const [versions, setVersions] = apUseWorkspaceState(requestScope, []);
  // ⚠️ [v0.30] 以下「运行数据 / 输入草稿」**刻意不持久化**（重启会显示过期内容或错误草稿）：
  //    goalText/promptText（服务端真源，load() 拉回）、picked/runVersion（依赖当下服务端数据）、
  //    busy/msg（瞬时）、mgr/mgrPrompt（服务端 managerPrompt 为真源）、recHint（一次性输入）、
  //    laneText/lanePrompts（服务端真源 + 正在编辑的草稿）。只有用户显式选的界面开关才落盘。
  const [goalText, setGoalText] = apUseWorkspaceState(requestScope, "");
  const [promptText, setPromptText] = apUseWorkspaceState(requestScope, "");
  const [promptOpen, setPromptOpen] = apUsePersistedState("prompt-open", false); // [v0.30] 持久化：全局提示词展开
  const [picked, setPicked] = apUseWorkspaceState(requestScope, {});
  const [runVersion, setRunVersion] = apUseWorkspaceState(requestScope, "");
  const [busy, setBusy] = apUseWorkspaceState(requestScope, "");
  const [msg, setMsg] = apUseWorkspaceState(requestScope, "");
  // [v0.55] 面板内的「已归档 N」清单已删除（用户：上面下面的重复的归档不要显示）——
  // 已归档目标统一由看板底部「📥 归档」行呈现，这里只留「待归档」的已交付目标。
  // [v0.18] 推荐管理员 + 协作频道
  const [mgr, setMgr] = apUseWorkspaceState(requestScope, null);
  const [mgrPrompt, setMgrPrompt] = apUseWorkspaceState(requestScope, "");
  const [recHint, setRecHint] = apUseWorkspaceState(requestScope, ""); // [v0.19] 按输入内容推荐
  const [laneSel, setLaneSel] = apUsePersistedState("lane-sel", ""); // [v0.30] 持久化：泳道职责下拉选择
  const [laneText, setLaneText] = apUseWorkspaceState(requestScope, "");
  const [lanePrompts, setLanePrompts] = apUseWorkspaceState(requestScope, {});
  const [laneOpen, setLaneOpen] = apUsePersistedState("lane-open", false); // [v0.30] 持久化：泳道职责编辑展开
  // [v0.27] 推荐列表折叠开关（默认展开；折叠时只留「条数 + 提示」一行摘要）
  // [v0.30] recsOpen/mgrOpen 已持久化：刷新后保留「收起/展开」的选择（用户要求按键有记忆性）
  const [recsOpen, setRecsOpen] = apUsePersistedState("recs-open", true);
  const [mgrOpen, setMgrOpen] = apUsePersistedState("mgr-open", false);
  const [collab, setCollab] = apUseWorkspaceState(requestScope, { messages: [], claims: [], teams: [] });
  const [collabTeam, setCollabTeam] = apUsePersistedState("collab-team", "");
  const [collabOpen, setCollabOpen] = apUsePersistedState("collab-open", false); // [v0.30] 持久化：协作频道展开
  const [collabText, setCollabText] = apUseWorkspaceState(requestScope, "");
  const [tokenRate, setTokenRate] = React.useState(null);
  const [recentAgents, setRecentAgents] = React.useState([]);
  const [execBoardOpen, setExecBoardOpen] = apUsePersistedState("exec-board-open", false);
  const agentSamplesRef = React.useRef(new Map());
  // [v0.65.138] 任务台全量刷新单飞：慢响应期间合并刷新触发，避免同时堆积多批重请求。
  // A refresh gate belongs to one request scope; an old finally must not own the next workspace.
  const loadInFlightRef = React.useMemo(() => ({ current: false }), [requestScope]);
  const loadQueuedRef = React.useMemo(() => ({ current: false }), [requestScope]);
  // [v0.65.139] 执行板统计也单飞；后台标签页不应继续请求会话/子代理数据。
  const agentPollInFlightRef = React.useMemo(() => ({ current: false }), [requestScope]);
  const agentPollQueuedRef = React.useMemo(() => ({ current: false }), [requestScope]);
  // 拖拽协议（模块作用域函数）在 React 之外执行 → 结果回显走这个注册出口
  apNoticeSink = setMsg;
  React.useEffect(() => () => { if (apNoticeSink === setMsg) apNoticeSink = null; }, [setMsg]);

  const load = React.useCallback(() => {
    if (!workspace || !requestScope.isCurrent()) return;
    if (loadInFlightRef.current) {
      loadQueuedRef.current = true;
      return;
    }
    loadInFlightRef.current = true;
    loadQueuedRef.current = false;
    const isLatest = requestScope.beginRead();
    const requests = [];
    requests.push(fetch("/api/dsh-graph-autopilot/state?workspace=" + encodeURIComponent(workspace), { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!isLatest()) return;
        if (!d || !d.ok) return;
        setSt(d);
        setGoalText(d.state?.globalGoal?.text ?? "");
        setPromptText(d.state?.globalPrompt ?? "");
      })
      .catch(() => {}));
    requests.push(fetch("/api/dsh-graph?workspace=" + encodeURIComponent(workspace), { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!isLatest()) return;
        if (!d) return;
        const vs = [];
        try { for (const v of (d.versions ?? [])) vs.push(v?.name ?? v?.id ?? v); } catch { /* 形状防御 */ }
        setVersions(vs.filter((x) => typeof x === "string" && x));
      })
      .catch(() => {}));
    // [v0.18] 推荐管理员状态 + 协作频道
    requests.push(fetch("/api/dsh-graph-autopilot/manager", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "get" }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!isLatest()) return;
        if (!d?.ok) return;
        setMgr(d);
        setMgrPrompt(d.managerPrompt ?? d.defaultPrompt ?? "");
      })
      .catch(() => {}));
    requests.push(fetch("/api/dsh-graph-autopilot/manager", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "lane-prompt-get" }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!isLatest()) return; if (d?.ok) setLanePrompts(d.lanePrompts ?? {}); })
      .catch(() => {}));
    requests.push(fetch("/api/dsh-graph-autopilot/collab", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "list", limit: 50, team: collabTeam || null }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!isLatest()) return; if (d?.ok) setCollab({ messages: d.messages ?? [], claims: d.claims ?? [], teams: d.teams ?? [] }); })
      .catch(() => {}));
    Promise.allSettled(requests).finally(() => {
      if (!requestScope.isCurrent()) return;
      loadInFlightRef.current = false;
      if (loadQueuedRef.current) {
        loadQueuedRef.current = false;
        setTimeout(() => load(), 0);
      }
    });
  }, [workspace]);

  React.useEffect(() => {
    if (!workspace) { setTokenRate(null); setRecentAgents([]); return undefined; }
    let alive = true;
    const pollAgents = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (agentPollInFlightRef.current) {
        agentPollQueuedRef.current = true;
        return;
      }
      agentPollInFlightRef.current = true;
      agentPollQueuedRef.current = false;
      fetch("/api/dsh-graph/agents?workspace=" + encodeURIComponent(workspace), { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!alive || !d?.ok || !Array.isArray(d.agents)) return;
          const now = Date.now();
          let sumRate = 0;
          let activeCount = 0;
          const newSamples = new Map();
          for (const a of d.agents) {
            if (!a || !a.child_id) continue;
            if (a.live === "running") activeCount++;
            const key = `${a.parent_session_id}:${a.child_id}:${a.attempt}`;
            const output = [a.out_tokens, a.output_tokens, a.outputTokens, a.completion_tokens].find((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
            const count = output ?? (typeof a.tokens === "number" && Number.isFinite(a.tokens) && a.tokens >= 0 ? a.tokens : null);
            if (count != null && a.live === "running") {
              const prev = agentSamplesRef.current.get(key);
              if (prev && now > prev.at && count >= prev.count) {
                const elapsed = (now - prev.at) / 1000;
                if (elapsed >= 1 && elapsed <= 60) {
                  sumRate += (count - prev.count) / elapsed;
                }
              }
              newSamples.set(key, { count, at: now });
            }
          }
          agentSamplesRef.current = newSamples;
          setTokenRate(activeCount > 0 ? sumRate : null);
          setRecentAgents(d.agents.slice(0, 16));
        })
        .catch(() => {})
        .finally(() => {
          agentPollInFlightRef.current = false;
          if (alive && agentPollQueuedRef.current) {
            agentPollQueuedRef.current = false;
            setTimeout(pollAgents, 0);
          }
        });
    };
    pollAgents();
    const timer = setInterval(pollAgents, 6000);
    return () => {
      alive = false;
      agentPollQueuedRef.current = false;
      clearInterval(timer);
    };
  }, [workspace]);

  React.useEffect(() => { load(); }, [load]);
  React.useEffect(() => {
    const h = () => load();
    window.addEventListener("autopilot:adopted", h);
    return () => window.removeEventListener("autopilot:adopted", h);
  }, [load]);

  const running = !!(st?.runner && !st.runner.paused);
  // i18n-keep(category-a)：主管运行态直接来自 state.supervisor_runtime，不把已写入配置误显示成在线。
  const supervisorRuntime = st?.supervisor_runtime ?? null;
  // 收尾/强停是比旧主管会话更高优先级的运行态。否则 DSH 重启后残留
  // supervisor_session 会继续显示“在线”，用户会误以为任务仍会自动推进。
  const shutdownPhase = st?.scheduler?.shutdown?.phase ?? null;
  const supervisorStatus = shutdownPhase === "draining"
    ? "draining"
    : shutdownPhase === "forcing"
      ? "forcing"
      : shutdownPhase === "forced" || shutdownPhase === "stopped"
        ? "stopped"
        : supervisorRuntime?.status ?? (st?.supervisor_session ? "unknown" : "unconfigured");
  // i18n-keep(category-a)：收尾/强停状态文案属于托管控制区的产品固定中文。
  const supervisorLabel = supervisorStatus === "draining"
    ? "主管收尾中"
    : supervisorStatus === "forcing"
      ? "主管强停中"
      : supervisorStatus === "stopped"
        ? "主管已停止"
        : supervisorStatus === "live"
    ? "GRAPH主管在线"
    : supervisorStatus === "stale-recoverable"
      ? "主管待恢复"
      : supervisorStatus === "offline"
        ? "主管离线"
        // i18n-keep(category-a)：主管未配置与已接管是控制区固定中文状态。
        : st?.supervisor_session ? "GRAPH主管已接管" : "主管未配置";
  // [v0.34] 问题 5（前半）轮询修复：原实现**只在 running 时**开 4s 轮询 ⇒ 空闲/暂停时面板完全不
  // 自我更新（归档、交付、恢复、别的窗口/主管会话改数据都看不见，必须手动刷新才出现）。
  // 现在改成两档，依据是「数据变化只会来自人/管理 AI 的离散动作，不需要 4s 级实时」：
  //   ① running：保持 4s 全量 load（跑动中需要紧跟 runner 快照）；
  //   ② 空闲/暂停：常开 10s 的**轻量**轮询——只拉 state 端点并 setSt（不再重复拉
  //      board/manager/collab/lane-prompt 那四个重端点），保证归档/交付/状态变化能自动出现。
  React.useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [running, st?.runner?.current, (st?.runner?.pending ?? []).length, load]);
  React.useEffect(() => {
    if (running || !workspace) return undefined;
    // 轻量刷新：只更新 state 快照（归档行/托管开关/推荐条数）。其余端点（board/manager/collab）
    // 仍只在 load() 里拉——避免空闲时每 10s 四次重请求。
    const pullState = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return; // 后台零请求
      fetch("/api/dsh-graph-autopilot/state?workspace=" + encodeURIComponent(workspace), { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d?.ok) setSt(d); })
        .catch(() => {});
    };
    const t = setInterval(pullState, 10000);
    // [v0.34] 切回前台立即补一次（后台期间不轮询，回来时数据可能已过期）
    const onVis = () => { if (typeof document !== "undefined" && document.visibilityState === "visible") pullState(); };
    try { document.addEventListener("visibilitychange", onVis); } catch { /* 无 document */ }
    return () => { clearInterval(t); try { document.removeEventListener("visibilitychange", onVis); } catch { /* ignore */ } };
  }, [running, workspace]);

  // [v0.30] laneSel/laneOpen 持久化后的恢复兜底：重启回来时编辑框必须显示该泳道**已保存**的职责，
  // 否则出现「已设置」标签 + 空编辑框，用户一点「保存泳道职责」就会把服务端已存的文本清掉（静默数据丢失）。
  // 仅在用户没在本泳道里动过草稿时自动回填（laneText 本身是草稿，按边界说明不落盘）。
  const laneDraftTouchedRef = React.useRef(false);
  React.useEffect(() => { laneDraftTouchedRef.current = false; }, [laneSel]);
  React.useEffect(() => {
    if (!laneSel || laneDraftTouchedRef.current) return;
    setLaneText(lanePrompts[laneSel] ?? "");
  }, [laneSel, lanePrompts]);

  const post = (path, body) => {
    setBusy(path);
    return fetch("/api/dsh-graph-autopilot/" + path, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, ...(body ?? {}) }),
    })
      .then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!ok) setMsg("❌ " + (data.error ?? "请求失败"));
        else setMsg("");
        return data;
      })
      .catch((e) => { setMsg("❌ " + (e?.message ?? "网络错误")); return null; })
      .finally(() => setBusy(""));
  };

  if (!workspace) return null;

  /** [v0.18] 推荐管理员设置写入 */
  const mgrSet = (patch) => {
    setBusy("manager-set");
    return fetch("/api/dsh-graph-autopilot/manager", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "set", ...patch }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        // i18n-keep(category-a)：模板保存失败提示。
        if (!ok) setMsg("❌ " + (d?.error ?? "保存失败"));
        else setMgr((m) => ({ ...(m ?? {}), ...d }));
        return d;
      })
      .catch((e) => { setMsg("❌ " + (e?.message ?? "网络错误")); return null; })
      .finally(() => setBusy(""));
  };

  const btn = { borderRadius: 6, padding: "3px 9px", fontSize: 12, cursor: "pointer", border: "1px solid rgba(140,145,155,.55)", background: "rgba(120,125,135,.30)", color: "inherit", whiteSpace: "nowrap" };
  const btnPrimary = { ...btn, background: "#3b7ddd", borderColor: "#3b7ddd", color: "#fff" };
  const chip = { fontSize: 11, borderRadius: 5, padding: "1px 6px", background: "rgba(120,125,135,.28)", color: "inherit" };
  const input = { flex: 1, minWidth: 160, borderRadius: 6, border: "1px solid rgba(140,145,155,.5)", background: "rgba(20,22,27,.55)", color: "inherit", padding: "3px 8px", fontSize: 12 };
  // [v0.29] runner 快照随执行状态行一并移除（面板不再渲染跑动状态细字；跑动状态只在泳道行头 ▶/■ 表达）
  const recs = st?.recommendations ?? [];
  const pickedIdxs = Object.keys(picked).filter((k) => picked[k]).map(Number);
  // 推荐卡类型 → 粗左边框色（与看板卡片视觉约定一致）
  const typeColor = { feature: "#4c8dff", bug: "#e05a5a", task: "#3ecf8e", improvement: "#b07cff", patch: "#e0a53a", chore: "#8a8f98" };

  // [v0.27] 采纳所选推荐（version=null，先落草稿）→ 紧接着运行管理 AI：
  // 管理 AI 读看板与协作频道，自行决定把任务放到哪条泳道、建什么连线（其上行文已含「自由编排任务」职责）。
  const adoptAndManage = () => {
    if (busy) return;
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    if (pickedIdxs.length === 0) { setMsg("请先勾选要采纳的推荐，再点「采纳并由管理 AI 分配」"); return; }
    setBusy("adopt-manager");
    setMsg("… 正在采纳所选推荐…");
    let createdText = "";
    fetch("/api/dsh-graph-autopilot/adopt", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, picks: pickedIdxs, version: null }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!ok) { setMsg("❌ 采纳失败：" + (d?.error ?? "未知错误")); return null; }
        createdText = (d?.created ?? []).map((c) => `${c.id} ${c.title}`).join("、") || "—";
        setPicked({});
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        setMsg("✅ 已采纳：" + createdText + "；🤖 正在唤起管理 AI 分配…");
        return fetch("/api/dsh-graph-autopilot/manager", {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspace, action: "run" }),
        }).then((r) => r.json().then((d2) => ({ ok: r.ok, d2 })));
      })
      .then((res) => {
        if (!res) return;
        if (!res.ok) { setMsg("✅ 已采纳：" + createdText + "；❌ 管理 AI 启动失败：" + (res.d2?.error ?? "未知错误")); return; }
        setMsg("✅ 已采纳：" + createdText + "；🤖 管理 AI 已启动（" + (res.d2?.child_id ?? "") + "），它会读看板与协作频道，自行决定放到哪条泳道、建哪些连线");
        window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: { manager: res.d2 } }));
      })
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
      .finally(() => { setBusy(""); load(); });
  };

  // [v0.34] 面板写操作统一走「先广播、再本地 load」：看板（kanban.js）监听
  // autopilot:adopted / autopilot:trash-changed 并强制刷新，只调 setState 不会让别处重绘。
  const apBroadcast = () => {
    try {
      window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
      window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: { panel: true } }));
    } catch { /* 极早期环境忽略 */ }
  };
  // [v0.57] archiveFromPanel / toDraftFromPanel 已随「✅ 已交付，待归档」行一起删除
  // （该行是它们唯一的调用点）。归档改走目标详情弹窗，移回草稿改走主对话的 trash_to_draft。

  return h("div", {
    "data-autopilot-panel": "",
    style: { display: "flex", flexDirection: "column", gap: 8, margin: "14px 0 10px", padding: "10px 12px", borderRadius: 10, border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))", background: "var(--dsw-alias-fill-tsp-primary, rgba(128,128,128,.06))", fontSize: 12 },
  },
    // —— [v0.29] 🌐 托管（问题 4）：主功能 → 提到面板**最上面**，包一层显眼容器 ——
    // 显式色背景 + 蓝色左边框 + 加粗放大标题 + 两个 checkbox 之间留距；勾选态整块加高亮描边。
    // [v0.34] 问题 4：容器内的两条 apHint 说明已删除（用户嫌啰嗦）；checkbox 的 title 悬停说明保留。
    h("div", {
      "data-ap-steward": "",
      style: {
        display: "flex", flexDirection: "column", gap: 6,
        padding: "8px 10px", borderRadius: 8,
        background: "rgba(59,125,221,.12)",
        borderLeft: "3px solid #3b7ddd",
        ...((mgr?.steward?.enabled || mgr?.advanceMode) ? { outline: "1px solid rgba(59,125,221,.8)", outlineOffset: 1 } : {}),
      },
    },
      h("div", { style: { display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" } },
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        h("strong", { style: { flexShrink: 0, fontSize: 14, fontWeight: 800, color: "#2f6fd0" } }, "🌐 托管"),
        h("label", { style: { display: "inline-flex", gap: 6, alignItems: "center", fontWeight: 600, cursor: "pointer" } },
          h("input", {
            type: "checkbox", checked: !!mgr?.steward?.enabled,
            title: "全局托管：自动扫描/采纳/起跑并处理阻塞，持续不停（勾选即生效）",
            disabled: st?.scheduler?.shutdown?.phase === "forcing" || st?.scheduler?.shutdown?.finalizing === true,
            onChange: (e) => e.target.checked ? mgrSet({ steward: { enabled: true }, advanceMode: false }) : post("manager", { action: "shutdown" }).then(load),
          }),
          "全局托管",
        ),
        h("label", { style: { display: "inline-flex", gap: 6, alignItems: "center", fontWeight: 600, cursor: "pointer" } },
          h("input", {
            type: "checkbox", checked: !!mgr?.advanceMode,
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            title: "目标推进：不加新任务，把非草稿任务全部推到交付（勾选即生效）",
            disabled: st?.scheduler?.shutdown?.phase === "forcing" || st?.scheduler?.shutdown?.finalizing === true,
            onChange: (e) => e.target.checked ? mgrSet({ advanceMode: true, steward: { enabled: false } }) : post("manager", { action: "shutdown" }).then(load),
          }),
          "目标推进",
        ),
      ),
      h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", color: "rgba(235,240,250,.86)", fontSize: 11 } },
        (() => {
          const currentLimit = st?.state?.concurrencyLimit ?? st?.scheduler?.limit ?? 6;
          // i18n-keep(category-a)：共享并发设置控件的中文说明按产品约定保留。
          return h("label", {
            style: { ...chip, display: "inline-flex", alignItems: "center", gap: 5, background: "rgba(35,48,74,.72)", border: "1px solid rgba(120,165,255,.28)" },
            title: "设置 Graph 托管子任务及其后代的共享执行槽位（1–16）；普通对话和普通子代理不受此限制。",
          },
            `执行中 ${st?.scheduler?.active ?? 0}/`,
            h("input", {
              type: "number", min: 1, max: 16, step: 1, value: currentLimit,
              "aria-label": "Graph 托管并发上限",
              style: { width: 38, padding: "1px 3px", borderRadius: 4, border: "1px solid rgba(160,190,255,.45)", background: "rgba(10,18,35,.55)", color: "inherit", font: "inherit", textAlign: "center" },
              onChange: (e) => {
                const value = Number(e.target.value);
                if (Number.isInteger(value) && value >= 1 && value <= 16 && value !== currentLimit) post("manager", { action: "set", concurrencyLimit: value }).then(load);
              },
            }),
          );
        })(),
        // i18n-keep(category-a)：全局API排队与错峰状态。
        st?.scheduler?.apiQueue && h("span", {
          style: { ...chip, whiteSpace: "normal", maxWidth: "100%", overflowWrap: "anywhere", ...(st.scheduler.apiQueue.longestResponseWaitMs >= 60000 ? { color: "#ffd28a", background: "rgba(170,110,20,.24)" } : {}) },
          title: apApiQueueStatus(st.scheduler.apiQueue).title,
        }, apApiQueueStatus(st.scheduler.apiQueue).label),
        h("span", {
          style: {
            ...chip,
            color: tokenRate != null && tokenRate > 0 ? "#6ee7c0" : "#bdc9da",
            background: tokenRate != null && tokenRate > 0 ? "rgba(40,130,75,.22)" : "rgba(35,48,74,.72)",
            border: "1px solid " + (tokenRate != null && tokenRate > 0 ? "rgba(110,231,192,.35)" : "rgba(120,165,255,.28)"),
            fontVariantNumeric: "tabular-nums",
          },
          // i18n-keep(category-a)：Token 吞吐速度提示文案按要求直接使用中文。
          title: "工作区当前实时 Token 吞吐速度（执行中子代理累计 tok/s）",
        }, tokenRate != null && tokenRate > 0 ? `⚡ ${tokenRate.toFixed(1)} tok/s` : "Token 速度：—"),
        // i18n-keep(category-a)：主管身份沿用托管控制区中文口径，不新增词条。
        st?.supervisor_session && h("span", {
          style: {
            ...chip,
            color: supervisorStatus === "live" ? "#b9f0c8" : supervisorStatus === "stale-recoverable" ? "#ffd28a" : "#ffb2a8",
            background: supervisorStatus === "live" ? "rgba(40,130,75,.22)" : supervisorStatus === "stale-recoverable" ? "rgba(170,110,20,.24)" : "rgba(150,45,35,.25)",
          },
          title: supervisorRuntime?.recovery_available
            ? `主管会话：${st.supervisor_session}（检测到同工作区存活会话，下一次唤起会自动恢复）`
            : `主管会话：${st.supervisor_session}`,
        }, supervisorLabel),
        // i18n-keep(category-a)：主管恢复入口沿用托管控制区中文口径，不新增词条。
        supervisorStatus === "stale-recoverable" && h("button", {
          style: { ...btn, fontSize: 11, padding: "2px 7px", color: "#ffe0a0", borderColor: "rgba(255,190,110,.5)" },
          disabled: !!busy,
          title: "使用同一工作区的存活主会话恢复主管，不会重复派发已有执行目标",
          onClick: () => post("manager", { action: "run" }).then(load),
        }, busy === "manager" ? "…" : "↻ 恢复主管"),
        // i18n-keep(category-a)：排队原因悬停提示沿用托管控制区中文口径，不新增词条。
        h("span", {
          style: chip,
          title: (st?.scheduler?.queuedLaneDetails ?? []).length
            ? (st.scheduler.queuedLaneDetails ?? []).map((x) => `${x.version}：${x.reason || "等待"}${x.queuedAt ? `（${x.queuedAt}）` : ""}`).join("\n")
            : "暂无排队泳道",
        }, `排队 ${st?.scheduler?.queued ?? 0}`),
        // i18n-keep(category-a)：审核冷却只限制重复唤起，不表示主管正在运行。
        st?.scheduler?.recommendationReview && h("span", {
          style: { ...chip, color: "#ffd28a", background: "rgba(170,110,20,.24)" },
          title: st.scheduler.recommendationReview.status === "waiting"
            ? `同一批推荐已尝试 ${st.scheduler.recommendationReview.attempts} 次；下次可重新审核：${new Date(st.scheduler.recommendationReview.retryAt).toLocaleString()}。已有任务仍可继续；暂停或收尾时以实际运行状态为准。`
            : "当前推荐尚未通过主管筛选，将由后续托管轮次处理；已有任务仍可继续。",
          role: "status",
        }, st.scheduler.recommendationReview.status === "waiting"
          ? `推荐审核等待 ${st.scheduler.recommendationReview.count}`
          : `推荐待审核 ${st.scheduler.recommendationReview.count}`),
        // i18n-keep(category-a)：阻塞守卫状态直接显示中文，避免主管只在后台事件里提示重规划。
        (st?.scheduler?.blockerGuard?.repeatCount ?? 0) > 0 && h("span", {
          style: {
            ...chip,
            color: st.scheduler.blockerGuard.retrySuppressed ? "#ffb2a8" : st.scheduler.blockerGuard.replanRequired ? "#ffd28a" : "#f1d38a",
            background: st.scheduler.blockerGuard.retrySuppressed ? "rgba(150,45,35,.25)" : "rgba(170,110,20,.24)",
            border: "1px solid rgba(255,190,110,.35)",
          },
          title: st.scheduler.blockerGuard.retrySuppressed
            ? "同一阻塞已超过重试预算，重复唤起已抑制；等待主管重新规划或补齐阻塞条件"
            : st.scheduler.blockerGuard.replanRequired
              ? "同一阻塞已连续出现 3 次，主管下一轮必须重新规划"
              : "同一阻塞正在累计；主管会在连续 3 次后重新规划",
        // i18n-keep(category-a)：阻塞状态短标签沿用控制区中文口径。
        }, st.scheduler.blockerGuard.retrySuppressed
          ? `阻塞重试已抑制 ×${st.scheduler.blockerGuard.repeatCount}`
          : st.scheduler.blockerGuard.replanRequired
            ? "需要重新规划"
            : `阻塞重复 ×${st.scheduler.blockerGuard.repeatCount}`),
        // i18n-keep(category-a)：托管指令状态沿用控制区中文口径，不新增词条。
        (st?.scheduler?.instructions?.actionable ?? st?.scheduler?.instructions?.queued ?? 0) > 0 && h("span", { style: { ...chip, color: "#ffd28a", background: "rgba(170,110,20,.24)" }, title: `符合当前推进范围，仍需子代理确认送达。全部待投递 ${st.scheduler.instructions.queued}；${st.scheduler.instructions.lastError || "等待真实投递回执"}` }, `指令待投递 ${st.scheduler.instructions.actionable ?? st.scheduler.instructions.queued}`),
        // i18n-keep(category-a)：暂缓指令保留原始记录，按目标状态和收尾范围解释等待。
        (st?.scheduler?.instructions?.held ?? 0) > 0 && h("span", { style: { ...chip, color: "#b9c5d8", background: "rgba(110,125,150,.16)" }, title: `指令保留待主管核对，未确认或删除。已交付目标 ${st.scheduler.instructions.reasons?.delivered ?? 0}；草稿 ${st.scheduler.instructions.reasons?.draft ?? 0}；收尾范围外 ${st.scheduler.instructions.reasons?.outside_shutdown ?? 0}；原文缺失 ${st.scheduler.instructions.reasons?.missing_text ?? 0}；目标待读取 ${st.scheduler.instructions.reasons?.unknown ?? 0}。全部待投递中阻塞目标 ${st.scheduler.instructions.byGoalStatus?.blocked ?? 0}` }, `暂缓指令 ${st.scheduler.instructions.held}`),
        // i18n-keep(category-a)：托管指令状态沿用控制区中文口径，不新增词条。
        (st?.scheduler?.instructions?.delivered ?? 0) > 0 && h("span", { style: { ...chip, color: "#9fe3b1", background: "rgba(40,130,75,.22)" } }, `指令已送达 ${st.scheduler.instructions.delivered}`),
        // i18n-keep(category-a)：主管恢复错误直接显示在托管控制区，避免只存在于事件流里。
        (st?.scheduler?.errorCount ?? 0) > 0 && h("span", {
          style: { ...chip, color: "#ffb2a8", background: "rgba(150,45,35,.25)", border: "1px solid rgba(255,130,115,.35)" },
          title: (st.scheduler.errors ?? []).map((x) => `${x.event}：${x.error}${x.count > 1 ? ` ×${x.count}` : ""}${x.at ? `（${x.at}）` : ""}`).join("\n"),
        }, `恢复错误 ${st.scheduler.errorCount}`),
        (st?.scheduler?.errorCount ?? 0) > 0 && h("button", {
          style: { ...btn, fontSize: 11, padding: "2px 7px", color: "#ffd0c8", borderColor: "rgba(255,130,115,.5)" },
          disabled: !!busy,
          title: "重新唤起主管；不会重复派发已有执行目标",
          onClick: () => post("manager", { action: "run" }).then(load),
        }, busy === "manager" ? "…" : "↻ 重试主管"),
        // i18n-keep(category-a)：暂停/恢复按钮沿用控制区中文口径，不新增词条。
        st?.scheduler?.paused && !st?.scheduler?.shutdown && h("span", { style: { ...chip, color: "#ffd28a", background: "rgba(170,110,20,.24)" } }, "⏸ 已暂停新派发"),
        // i18n-keep(category-a)：暂停/恢复按钮沿用控制区中文口径，不新增词条。
        // i18n-keep(category-a)：托管状态区的暂停/恢复文案按产品约定直接显示中文。
        !st?.scheduler?.shutdown && h("button", { style: { ...btn, fontSize: 11, padding: "2px 7px" }, title: "暂停或恢复新任务派发；已有任务继续收尾", onClick: () => mgrSet({ schedulerPaused: !(st?.scheduler?.paused === true) }) }, st?.scheduler?.paused ? "▶ 恢复派发" : "⏸ 暂停派发"),
        // i18n-keep(category-a)：区分收尾、已停止和取消失败，不能把请求受理显示为完成。
        st?.scheduler?.shutdown && h("span", {
          style: { ...chip, color: st.scheduler.shutdown.error ? "#ffb2a8" : "#ffd28a", whiteSpace: "normal", overflowWrap: "anywhere" },
          title: [st.scheduler.shutdown.error, ...(st.scheduler.shutdown.goals ?? []).filter(x => x.status !== "delivered").map(x => `${x.id}：${x.reason || x.status}`)].filter(Boolean).join("\n"),
          role: "status",
        }, st.scheduler.shutdown.phase === "draining" ? `收尾中 · ${st.scheduler.shutdown.finalizing ? "释放子代理" : `剩余 ${st.scheduler.shutdown.remaining} 项（停止新派发）`}${st.scheduler.shutdown.error ? " · 等待处理" : ""}`
          : st.scheduler.shutdown.phase === "forcing" ? "强制停止中 · 尚未确认全部释放"
          : st.scheduler.shutdown.phase === "forced" ? "已强制停止" : "已完成收尾并停止"),
        // i18n-keep(category-a)：普通停止保护在途工作，强制停止是独立且明确的操作。
        !st?.scheduler?.shutdown && h("button", { style: { ...btn, fontSize: 11, padding: "2px 7px" }, disabled: !!busy, title: "停止新派发；在途任务继续评审、合并和验证，完成后关闭", onClick: () => post("manager", { action: "shutdown" }).then(load) }, "收尾后停止"),
        // i18n-keep(category-a)：只取消当前工作区Graph任务和子代理，不影响其他工作区或主对话。
        h("button", { style: { ...btn, fontSize: 11, padding: "2px 7px", color: "#ffb2a8", borderColor: "rgba(255,130,115,.5)", maxWidth: "100%", whiteSpace: "normal", overflowWrap: "anywhere" }, disabled: !!busy, title: "立即取消当前工作区所有Graph任务及其子代理，未完成的工作保留记录", onClick: () => post("manager", { action: "force_stop" }).then(load) }, st?.scheduler?.shutdown?.phase === "forcing" ? "重试强制停止" : "强制停止全部任务和子代理"),
      ),
      // i18n-keep(category-a)：托管策略与预算状态在此直接显示中文，沿用面板既有中文控制区。
      h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11, opacity: 0.86 } },
        h("span", { style: chip }, `策略 ${mgr?.orchestrationMode === "throughput" ? "吞吐" : mgr?.orchestrationMode === "quality" ? "质量" : "平衡"}`),
        h("span", { style: chip }, `自动采纳上限 ${mgr?.tokenPolicy?.maxAutoAdopt ?? 16}`),
        h("span", { style: chip }, mgr?.tokenPolicy?.perWindowBudget ? `本窗口 ${mgr.tokenPolicy.perWindowBudget.toLocaleString()} tokens` : "本窗口不限额"),
      ),
      // [v0.34] 问题 4（后半）：两条托管说明（🌐 全局托管：… / 🌐 目标推进：…）按要求**删除**——
      // 用户嫌啰嗦。两个 checkbox 的 title 悬停说明保留（上一行 h("input", { title: ... }) 原样未动）。
      // [v0.31] 链路瓶颈：把「整条链路堵在谁身上」直接写在最显眼处。
      // 实测背景：g-003 等 g-008、g-008 等 g-006，而 g-006 停在评审中 ⇒ 三个任务全堵，
      // 上游被反复重试 72 次。用户此前无从得知「该先处理谁」——这条提示解决它。
      (st?.gatekeepers ?? []).length > 0 && h("div", {
        style: {
          display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap",
          padding: "4px 8px", borderRadius: 6,
          background: "rgba(224,90,90,.14)", border: "1px solid rgba(224,90,90,.5)",
        },
      },
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        h("b", { style: { color: "#e05a5a" } }, "⛔ 链路瓶颈"),
        h("span", null, st.gatekeeper_hint),
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        h("button", {
          style: { ...btn, fontSize: 11, padding: "1px 6px" },
          title: "把该瓶颈任务直接拖到「执行」列或点它所在泳道的 ▶ 即可推进",
          onClick: () => {
            const g = (st.gatekeepers ?? [])[0];
            if (!g?.goal) return;
            const el = document.getElementById("goal-" + g.goal) || document.querySelector(`[data-goal-id="${g.goal}"]`);
            if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.style.outline = "2px solid #e05a5a"; setTimeout(() => { el.style.outline = ""; }, 2500); }
            else setMsg("该瓶颈任务不在当前视图（可能在其它泳道或已归档）");
          },
        }, "定位该任务"),
        // i18n-keep(category-a)：瓶颈计数提示（中文），与上方同段。
        (st.gatekeepers ?? []).length > 1 && h("span", { style: { opacity: 0.75, fontSize: 11 } }, `（另有 ${st.gatekeepers.length - 1} 个瓶颈）`),
      ),
    ),
    // —— 推荐行（标准卡片，可拖进泳道）—— [v0.28] 问题20修复：折叠只隐藏**推荐卡片网格**，
    // 标题行 + 全部操作按钮（含输入框）保持常显；折叠态标题显示「💡 推荐（已收起）· N 条」。
    h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
      h("strong", {
        style: { flexShrink: 0, cursor: "pointer", userSelect: "none" },
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        title: "点此展开 / 收起推荐卡片（操作按钮始终保留）",
        onClick: () => setRecsOpen((o) => !o),
      }, recsOpen ? "▾ 💡 推荐" : "▸ 💡 推荐（已收起）· " + recs.length + " 条"),
      h("button", {
        style: btn,
        title: "展开 / 收起推荐卡片（操作按钮始终保留）",
        onClick: () => setRecsOpen((o) => !o),
      }, recsOpen ? "收起" : "展开"),
      recsOpen && h("span", { style: chip }, recs.length + " 条"),
      !recsOpen && h("span", { className: "dg-hint", style: { opacity: 0.65 } }, "已收起：只隐藏推荐卡片，操作按钮常显；点标题或「展开」查看卡片"),
      h(React.Fragment, null,
        h("button", { style: btn, disabled: !!busy, onClick: () => post("scan", {}).then(load) }, busy === "scan" ? "扫描中…" : "扫描推荐"),
        h("button", {
          style: btn, disabled: !!busy,
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          title: "完整扫描：拉一个子代理深度分析工作区与项目正式文件（README/构建配置/提交历史等），再由 AI 回写推荐清单",
          onClick: () => post("deep-scan", { hint: recHint }).then((d) => { if (d?.ok) setMsg("🔍 完整扫描已启动（子代理 " + (d.child_id ?? "") + "），完成后推荐清单会自动更新"); return load(); }),
        }, busy === "deep-scan" ? "启动中…" : "🔍 完整扫描"),
        // [v0.19] 按输入内容做推荐（走完整扫描，把输入作为本次推荐方向）
        h("input", {
          style: { ...input, minWidth: 200, flex: "1 1 200px" },
          placeholder: "输入推荐方向（如：把部署脚本补齐 / 修掉登录超时）→ 按它推荐",
          value: recHint,
          onChange: (e) => setRecHint(e.target.value),
          onKeyDown: (e) => { if (e.key === "Enter" && recHint.trim()) post("deep-scan", { hint: recHint }).then((d) => { if (d?.ok) setMsg("🔍 已按输入启动推荐扫描"); return load(); }); },
        }),
        h("button", {
          style: { ...btn, background: recHint.trim() ? "#3b7ddd" : undefined, borderColor: recHint.trim() ? "#3b7ddd" : undefined, color: recHint.trim() ? "#fff" : "inherit" },
          disabled: !!busy || !recHint.trim(),
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          title: "按你输入的内容生成推荐（把输入作为本次推荐方向，交给 AI 深度扫描）",
          onClick: () => post("deep-scan", { hint: recHint }).then((d) => { if (d?.ok) { setMsg("🔍 已按输入启动推荐扫描"); setRecHint(""); } return load(); }),
        }, "按输入推荐"),
        h("span", { style: { opacity: 0.65 } }, "把卡片拖到任意泳道即可建目标执行；或勾选后批量采纳"),
        // [v0.34] 问题 5：采纳会往看板落新目标 → 同走「写成功后广播」（否则看板要等自己的自动刷新）
        pickedIdxs.length > 0 && h("button", { style: btn, disabled: !!busy, onClick: () => post("adopt", { picks: pickedIdxs, version: null }).then(() => { setPicked({}); apBroadcast(); load(); }) }, "采纳所选 → backlog"),
        pickedIdxs.length > 0 && versions.length > 0 && h(React.Fragment, null,
          h("select", { style: input, value: runVersion, onChange: (e) => setRunVersion(e.target.value) },
            h("option", { value: "" }, "选择版本…"),
            versions.map((v) => h("option", { key: v, value: v }, v)),
          ),
          h("button", { style: btnPrimary, disabled: !!busy || !runVersion, onClick: () => post("adopt", { picks: pickedIdxs, version: runVersion, run: true }).then(() => { setPicked({}); apBroadcast(); load(); }) }, "采纳并 ▶ 自动执行"),
        ),
        // [v0.27] 采纳当前勾选 → 紧接着运行管理 AI（它读看板与协作频道，自行决定放哪条泳道、建哪些连线）
        recs.length > 0 && h("button", {
          style: { ...btn, background: "#7a5af8", borderColor: "#7a5af8", color: "#fff", fontWeight: 700 },
          disabled: !!busy,
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          title: "采纳当前勾选的推荐，然后立刻运行管理 AI：它读取看板与协作频道，自行把任务分配到合适泳道并建立连线",
          onClick: adoptAndManage,
        }, busy === "adopt-manager" ? "分配中…" : "🤖 采纳并由管理 AI 分配"),
      ),
    ),
    recsOpen && recs.length > 0 && h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 8 } },
      recs.map((r, i) => h("div", {
        key: i,
        draggable: true,
        title: "拖到泳道即建目标；松手即采纳",
        onDragStart: (e) => { try { e.dataTransfer.setData("text/plain", "autopilot-rec:" + (i + 1)); e.dataTransfer.effectAllowed = "copy"; } catch { /* 旧引擎 */ } apDragStart("rec", i + 1, workspace); },
        onDragEnd: () => apDragEnd(),
        style: {
          background: "var(--dsw-alias-bg-card, rgba(24,26,32,.85))", borderRadius: 8, padding: "8px 10px",
          border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))",
          borderLeft: "3px solid " + (typeColor[r.type] ?? "#4c8dff"),
          cursor: "grab", display: "flex", flexDirection: "column", gap: 4,
        },
      },
        h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
          h("input", { type: "checkbox", checked: !!picked[i + 1], onClick: (e) => e.stopPropagation(), onChange: (e) => setPicked((p) => ({ ...p, [i + 1]: e.target.checked })) }),
          h("b", { style: { fontSize: 12 } }, r.title),
          h("span", { style: chip }, r.type),
        ),
        h("div", { style: { opacity: 0.72, fontSize: 11 } }, r.description),
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        Array.isArray(r.criteria) && r.criteria.length > 0 && h("div", { style: { opacity: 0.55, fontSize: 11 } }, "判据: " + r.criteria.slice(0, 2).join(" / ") + (r.criteria.length > 2 ? " …" : "")),
        h("div", { style: { display: "flex", gap: 6, alignItems: "center", marginTop: 2 } },
          h("span", { style: { opacity: 0.5, fontSize: 11 } }, "来源: " + (r.reason ?? "")),
          h("span", { style: { flex: 1 } }),
          h("button", { style: { ...btn, fontSize: 11, padding: "2px 7px" }, disabled: !!busy, onClick: (e) => { e.stopPropagation(); post("adopt", { picks: [i + 1], version: null }).then(() => { apBroadcast(); load(); }); } }, "采纳"),
        ),
      )),
    ),
    // —— 全局目标 + 全局提示词 ——
    h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
      h("strong", { style: { flexShrink: 0 } }, "🎯 全局目标"),
      h("input", { style: input, value: goalText, placeholder: "输入全局目标：推荐与持续检查以此为核心", onChange: (e) => setGoalText(e.target.value) }),
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("button", { style: btnPrimary, disabled: !!busy, onClick: () => post("global-goal", { text: goalText }).then(load) }, busy === "global-goal" ? "…" : "保存"),
      h("button", { style: btn, onClick: () => setPromptOpen(!promptOpen) }, promptOpen ? "收起全局提示词" : "全局提示词"),
    ),
    promptOpen && h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: "0 0 0 14px" } },
      h("textarea", {
        style: { ...input, minWidth: 0, height: 64, resize: "vertical", fontFamily: "inherit" },
        value: promptText,
        placeholder: "全局提示词：设置后所有子 AI（执行/推荐/检查）都必须遵循；可随时修改，立即对后续派发生效。空保存=清除。",
        onChange: (e) => setPromptText(e.target.value),
      }),
      h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
        h("button", { style: btnPrimary, disabled: !!busy, onClick: () => post("global-prompt", { text: promptText }).then(load) }, busy === "global-prompt" ? "…" : "保存全局提示词"),
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        h("span", { style: chip }, st?.state?.autoPreset ? "自动选预设：开" : "自动选预设：关"),
      ),
    ),
    // —— [v0.57] 面板「✅ 已交付，待归档」整行删除（用户：「现在先移除这条」）——
    // 该行的数据源是 listDelivered()（status=delivered 且未归档），这些目标在看板的「交付」列
    // 本来就有卡片，同屏再列一份属于重复。删掉后各动作仍可达：
    //   · 归档    → 目标详情弹窗的「归档」按钮（canArchive 含 delivered，走 /api/dsh-graph/archive）
    //   · 移回草稿 → 主对话的 graph_ap_control {action:"trash_to_draft"}（supervisor 代劳）
    // ⚠️ 注意：看板卡片右下角的「→ 草稿」早在 v0.37 就被用户要求撤掉了（嫌占位、易误触），
    // 所以删掉本行后，**界面上的「移回草稿」入口只剩下「📥 归档」行里的归档卡**；
    // 已交付但未归档的目标要回草稿，目前得走主对话。若用户日后要补图形入口，加回本行或给交付列卡片加动作。
    // [v0.27] 「⚙ 高级」（无提示模式 + 按泳道选模型）已整体迁至看板设置（问题 16/23）；
    // noHints/laneDraft 状态与相关 setter 随块删除，apApplyNoHints/apNoHintsOn/apHint 机制函数保留。
    // —— [v0.29] 🌐 托管 / 目标推进（面板开关行）已提到面板最上面并包进显眼容器（问题 4）；
    // 原地不再留任何占位文案。数据契约不变：POST /api/dsh-graph-autopilot/manager
    // {action:"set", steward:{enabled}|advanceMode}；读回 get 的 steward?.enabled 与 advanceMode。
    // —— [v0.18] AI 推荐管理员（独立上行文；实时管理推荐 / 全局目标 / 全局提示词）——
    h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("strong", { style: { flexShrink: 0 } }, "🤖 推荐管理"),
      h("label", { style: { display: "inline-flex", gap: 4, alignItems: "center" } },
        h("input", {
          type: "checkbox", checked: !!mgr?.managerEnabled,
          onChange: (e) => mgrSet({ managerEnabled: e.target.checked }),
        }),
        "启用实时管理",
      ),
      h("span", { style: chip }, "间隔"),
      h("input", {
        style: { ...input, width: 56 }, type: "number", min: 1, max: 1440,
        value: mgr?.managerIntervalMin ?? 30,
        onChange: (e) => setMgr((m) => ({ ...(m ?? {}), managerIntervalMin: Number(e.target.value) })),
        onBlur: (e) => mgrSet({ managerIntervalMin: Number(e.target.value) }),
      }),
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("span", { style: chip }, "分钟"),
      h("label", { style: { display: "inline-flex", gap: 4, alignItems: "center" } },
        h("input", {
          type: "checkbox", checked: mgr?.managerUpdateGlobals !== false,
          onChange: (e) => mgrSet({ managerUpdateGlobals: e.target.checked }),
        }),
        "允许维护全局目标/提示词",
      ),
      h("button", { style: btnPrimary, disabled: !!busy, onClick: () => post("manager", { action: "run" }).then(load) }, busy === "manager" ? "…" : "立即运行管理"),
      h("button", { style: btn, onClick: () => setMgrOpen(!mgrOpen) }, mgrOpen ? "收起上行文" : "编辑上行文"),
      mgr?.managerLastRun && h("span", { style: { opacity: 0.6, fontSize: 11 } }, "上次：" + String(mgr.managerLastRun).replace("T", " ").slice(0, 19)),
    ),
    mgrOpen && h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: "0 0 0 14px" } },
      h("textarea", {
        style: { ...input, minWidth: 0, height: 110, resize: "vertical", fontFamily: "inherit" },
        value: mgrPrompt,
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        placeholder: "管理员独立上行文：定义它如何管理推荐清单、全局目标与全局提示词（留空=用内置默认上行文）",
        onChange: (e) => setMgrPrompt(e.target.value),
      }),
      h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
        h("button", { style: btnPrimary, disabled: !!busy, onClick: () => mgrSet({ managerPrompt: mgrPrompt }) }, "保存上行文"),
        h("button", { style: btn, onClick: () => setMgrPrompt(mgr?.defaultPrompt ?? "") }, "载入内置默认"),
      ),
    ),
    // —— [v0.19] 泳道职责提示词（每条泳道/固定分组可单独设置，派发时告知执行子代理）——
    h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0, maxWidth: "100%" } },
      h("strong", { style: { flex: "0 0 auto" } }, "🏷 泳道职责"),
      h("select", {
        style: { ...input, flex: "0 1 190px", width: 190, minWidth: 130, maxWidth: "min(190px, 100%)", boxSizing: "border-box" },
        value: laneSel,
        onChange: (e) => { const v = e.target.value; setLaneSel(v); setLaneText(lanePrompts[v] ?? ""); setLaneOpen(true); },
      },
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        h("option", { value: "" }, "选择泳道…"),
        versions.map((v) => h("option", { key: "v-" + v, value: v }, "🏷️ " + v)),
        h("option", { value: "standalone" }, "独立目标"),
        h("option", { value: "backlog" }, "草稿"),
        h("option", { value: "*" }, "全部泳道（通配）"),
      ),
      laneSel && h("span", { style: { ...chip, flex: "0 0 auto" } }, lanePrompts[laneSel] ? "已设置" : "未设置"),
      h("span", { style: { opacity: 0.6, fontSize: 11, flex: "1 1 180px", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: "告诉 AI 这条泳道是干什么的（如：后端=服务端接口与数据；部署测试=发版与冒烟）" }, "告诉 AI 这条泳道是干什么的（如：后端=服务端接口与数据；部署测试=发版与冒烟）"),
      laneSel && h("button", { style: btn, onClick: () => setLaneOpen(!laneOpen) }, laneOpen ? "收起" : "编辑提示词"),
    ),
    laneOpen && laneSel && h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: "0 0 0 14px", minWidth: 0, maxWidth: "100%", boxSizing: "border-box" } },
      h("textarea", {
        style: { ...input, minWidth: 0, height: 64, resize: "vertical", fontFamily: "inherit" },
        value: laneText,
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        placeholder: "例如：本泳道负责服务端接口与数据层；改动需同时给出接口签名与兼容性说明。留空保存=清除。",
        // [v0.30] 用户已在本泳道动过草稿 → 后续 lanePrompts 刷新不得再回填覆盖（含「清空后保存」场景）
        onChange: (e) => { laneDraftTouchedRef.current = true; setLaneText(e.target.value); },
      }),
      h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
        h("button", {
          style: btnPrimary, disabled: !!busy,
          onClick: () => post("manager", { action: "lane-prompt-set", lane: laneSel, text: laneText }).then((d) => {
            if (d?.ok) { setLanePrompts(d.lanePrompts ?? {}); setMsg("✅ 已保存泳道职责：" + laneSel); }
            return load();
          }),
        }, "保存泳道职责"),
        // i18n-keep(category-a)：面板内说明文案，按项目约定保留中文（不新增 i18n 词条）。
        h("span", { style: { opacity: 0.6, fontSize: 11 } }, "派发该泳道任务时会注入这条提示词"),
      ),
    ),
    // —— [v0.18] 协作频道（任务间沟通 + 资源占用，防冲突）——
    h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("strong", { style: { flexShrink: 0 } }, "💬 协作"),
      h("span", { style: chip }, (collab.messages?.length ?? 0) + " 条消息"),
      (collab.claims?.length ?? 0) > 0 && h("span", { style: chip }, "占用中 " + collab.claims.length),
      h("button", { style: btn, onClick: () => setCollabOpen(!collabOpen) }, collabOpen ? "收起频道" : "打开频道"),
      h("button", { style: btn, disabled: !!busy, onClick: () => load() }, "刷新"),
    ),
    // i18n-keep(category-a)：协作频道的中文状态、占位和指令说明沿用既有中文交互约定。
    collabOpen && h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: "0 0 0 14px", maxHeight: 200, overflow: "auto" } },
        h("select", {
          style: input,
          value: collabTeam,
          onChange: (e) => {
            const next = e.target.value;
            setCollabTeam(next);
            post("collab", { action: "list", limit: 50, team: next || null }).then((d) => {
              if (d?.ok) setCollab({ messages: d.messages ?? [], claims: d.claims ?? [], teams: d.teams ?? [] });
            });
          },
        },
          // i18n-keep(category-a)：协作频道切换选项。
          h("option", { value: "" }, "工作区主频道"),
          // i18n-keep(category-a)：主管全景频道。
          h("option", { value: "*" }, "👁 全部小队（主管全景）"),
          (collab.teams ?? []).map((team) => h("option", { key: team.id, value: team.id }, "小队：" + (team.name || team.id))),
        ),
        (collab.messages ?? []).slice(-15).map((m, i) => h("div", { key: i, style: { fontSize: 11, opacity: 0.85 } },
          String(m.at ?? "").slice(11, 19) + " " + m.actor + (m.goal ? " @" + m.goal : "") + (m.team ? " [" + m.team + "]" : "") + (m.kind === "release" ? "（释放）" : "") + "：" + (m.text || (m.claims ?? []).join("、")))),
        (collab.messages ?? []).length === 0 && h("div", { style: { fontSize: 11, opacity: 0.6 } }, "暂无消息。执行子代理开工时会在此声明要改的文件；你也可以发指令给它们。"),
        h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
          h("input", { style: { ...input, flex: 1 }, placeholder: "输入消息或指令（发送=普通广播，引导=队列提醒，打断=重要打断）", value: collabText, onChange: (e) => setCollabText(e.target.value) }),
          h("button", {
            style: btnPrimary, disabled: !!busy || !collabText.trim(),
            title: "普通广播消息，记录在当前频道",
            onClick: () => post("collab", { action: "post", text: collabText, actor: "human:gui", team: (collabTeam && collabTeam !== "*") ? collabTeam : null }).then((d) => { if (d?.ok) { setCollabText(""); load(); } }),
          // i18n-keep(category-a)：频道消息发送按钮。
          }, "💬 发送"),
          h("button", {
            style: { ...btn, background: "rgba(60,140,80,.25)", borderColor: "rgba(80,180,100,.5)" },
            disabled: !!busy || !collabText.trim(),
            title: "向子代理发送温和引导指令（队列插入）",
            onClick: () => post("control", { action: "instruction", text: collabText, delivery: "guide", team: (collabTeam && collabTeam !== "*") ? collabTeam : null }).then((d) => {
              if (d?.ok) { setCollabText(""); setMsg("💡 引导指令已投递"); load(); }
            }),
          // i18n-keep(category-a)：引导指令按钮。
          }, "💡 引导"),
          h("button", {
            style: { ...btn, background: "rgba(220,60,60,.25)", borderColor: "rgba(240,80,80,.5)", color: "#ff8b8b" },
            disabled: !!busy || !collabText.trim(),
            title: "向子代理发送高优先级打断指令",
            onClick: () => post("control", { action: "instruction", text: collabText, delivery: "interrupt", team: (collabTeam && collabTeam !== "*") ? collabTeam : null }).then((d) => {
              if (d?.ok) { setCollabText(""); setMsg("⚡ 重要打断指令已下发"); load(); }
            }),
          // i18n-keep(category-a)：打断指令按钮。
          }, "⚡ 打断"),
        ),
      ),
      // i18n-keep(category-a)：任务执行板共用面板入口与状态文案。
      h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 2 } },
        h("strong", { style: { flexShrink: 0 } }, "🛰 执行板"),
        h("span", { style: chip }, `${recentAgents.filter((a) => a?.live === "running").length} 运行中 · 共 ${recentAgents.length} 个任务`),
        h("button", { style: btn, onClick: () => setExecBoardOpen(!execBoardOpen) }, execBoardOpen ? "收起执行板" : "并排展示执行板"),
      ),
      execBoardOpen && h("div", {
        style: {
          display: "flex", flexDirection: "column", gap: 6,
          padding: "8px 10px", borderRadius: 8,
          background: "rgba(20,24,32,.75)", border: "1px solid rgba(120,165,255,.25)",
          maxHeight: 280, overflowY: "auto", fontSize: 11,
        },
      },
        // i18n-keep(category-a)：执行板空态与子代理状态列表。
        recentAgents.length === 0
          ? h("div", { style: { opacity: 0.6, padding: "8px 0" } }, "暂无执行子代理记录")
          : recentAgents.map((a) => {
              const liveColor = a.live === "running" ? "#6ee7c0" : a.live === "idle" ? "#ffd28a" : "rgba(180,190,205,.65)";
              return h("div", {
                key: `${a.child_id || ""}-${a.attempt || ""}`,
                style: {
                  display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
                  padding: "4px 8px", borderRadius: 6, background: "rgba(255,255,255,.03)", border: "1px solid rgba(128,128,128,.15)",
                },
              },
                h("div", { style: { display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap" } },
                  // i18n-keep(category-a)：执行状态标签。
                  h("span", { style: { color: liveColor, fontWeight: 700 } }, a.live === "running" ? "● 运行中" : a.live === "idle" ? "◌ 空闲" : "○ 已结束"),
                  h("strong", { style: { color: "var(--dsw-alias-state-business-primary, #8ab4ff)" } }, a.goal || "—"),
                  h("span", { style: chip }, a.lane || "standalone"),
                  h("span", { style: { opacity: 0.8 } }, a.attempt || ""),
                  a.model ? h("span", { style: { opacity: 0.65 } }, String(a.model)) : null,
                  typeof a.tokens === "number" ? h("span", { style: { color: "#c9a4ff" } }, `${(a.tokens / 1000).toFixed(1)}k tok`) : null,
                ),
                // i18n-keep(category-a)：执行子代理对话跳转入口。
                a.child_id ? h("a", {
                  href: "#",
                  style: { color: "var(--dsw-alias-state-business-primary, #8ab4ff)", textDecoration: "none", flexShrink: 0, fontWeight: 600 },
                  onClick: (e) => {
                    e.preventDefault();
                    try { window.dispatchEvent(new CustomEvent("dsh:open-session", { detail: { sessionId: a.child_id } })); } catch {}
                  },
                }, "↗ 对话") : null,
              );
            }),
      ),
      msg && h("div", { style: { color: "#e05a5a" } }, msg),
  );
}
// ---------------------------------------------------------------------------
// 底部行共用外壳：**可折叠（默认折叠，不占位置）** + **实时刷新**（⟳ 手动 + 展开时每 10s 轮询）
// ---------------------------------------------------------------------------
// [v0.19] 按钮/输入统一用**显式颜色**（不再依赖主题变量：实测 --dsw-alias-fill-tsp-secondary 在该主题下解析成白色 → 白底白字看不见）
const AP_ROW_BTN = { borderRadius: 6, padding: "2px 8px", fontSize: 11, cursor: "pointer", border: "1px solid rgba(140,145,155,.55)", background: "rgba(120,125,135,.30)", color: "inherit", whiteSpace: "nowrap" };
const AP_ROW_CHIP = { fontSize: 11, borderRadius: 5, padding: "0 6px", background: "rgba(120,125,135,.28)", color: "inherit" };
const AP_ROW_INPUT = { borderRadius: 6, border: "1px solid rgba(140,145,155,.5)", background: "rgba(20,22,27,.55)", color: "inherit", padding: "3px 8px", fontSize: 12, fontFamily: "inherit" };
const AP_ROW_PRIMARY = { ...AP_ROW_BTN, background: "#3b7ddd", borderColor: "#3b7ddd", color: "#fff" };
// 固定分组（与「独立目标」同属性：不可删除）——须与 core/autopilot.ts 的 PROTECTED_VERSION_SLUGS 保持一致
const AP_PROTECTED_VERSION_SLUGS = ["interaction", "deploy-test", "backend"];
function isApProtectedVersion(slug) { return AP_PROTECTED_VERSION_SLUGS.indexOf(String(slug ?? "").trim()) >= 0; }
// [v0.23] 常驻分组（与 core 的 DEFAULT_GROUPS 保持一致）：与独立目标同属性，无版本语义
const AP_DEFAULT_GROUP_SLUGS = ["interaction", "deploy-test", "backend"];
// [v0.27] 面板「⚙ 高级」迁至设置后本文件不再引用；保留给设置面板（按泳道选模型）等工厂作用域代码复用，勿删。
// i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
const AP_GROUP_NAMES = { interaction: "交互", "deploy-test": "部署测试", backend: "后端" };
function isDefaultGroup(slug) { return AP_DEFAULT_GROUP_SLUGS.indexOf(String(slug ?? "").trim()) >= 0; }

// Async replies belong to a component identity, not the last rendered workspace.
function apUseRequestScope(workspace, role = "") {
  const ref = React.useRef(null);
  if (!ref.current || ref.current.workspace !== workspace || ref.current.role !== role) {
    const owner = { workspace, role, active: true, sequence: 0 };
    owner.isCurrent = () => ref.current === owner && owner.active;
    owner.invalidate = () => { owner.sequence++; };
    owner.beginRead = () => {
      const sequence = ++owner.sequence;
      return () => owner.isCurrent() && sequence === owner.sequence;
    };
    ref.current = owner;
  }
  const scope = ref.current;
  React.useEffect(() => { scope.active = true; return () => { scope.active = false; }; }, [scope]);
  return scope;
}

function apUseWorkspaceState(scope, initial) {
  const initialValue = () => typeof initial === "function" ? initial() : initial;
  const [record, setRecord] = React.useState(() => ({ owner: scope, value: initialValue() }));
  const value = record.owner === scope ? record.value : initialValue();
  const setValue = React.useCallback((next) => {
    if (!scope.isCurrent()) return;
    setRecord((previous) => ({ owner: scope, value: typeof next === "function"
      ? next(previous.owner === scope ? previous.value : initialValue()) : next }));
  }, [scope]);
  return [value, setValue];
}

function apLoadLaneData(workspace, endpoint, scope, project, setData, setRefreshing, setError, silent) {
  if (!workspace) return;
  const isLatest = scope.beginRead();
  if (!silent) setRefreshing(true);
  return fetch(endpoint, { method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace, action: "list" }),
  })
    .then((response) => response.json().then((data) => {
      if (!response.ok || !data?.ok) throw new Error(data?.error ?? "HTTP " + response.status);
      return data;
    }))
    .then((data) => { if (isLatest()) { setData(project(data)); setError(""); } })
    // i18n-keep(category-a)：读取失败明确回显，避免误显示空集合。
    .catch((error) => { if (isLatest()) setError("❌ 读取失败：" + (error?.message ?? error)); })
    .finally(() => { if (isLatest()) setRefreshing(false); });
}

function apLaneShell(opts) {
  const { key, title, count, countUnit, collapsed, onToggle, onRefresh, refreshing, fullWidth, actions, hint, children, dropProps } = opts;
  // [v0.56] countUnit：计数的**单位**（如「个版本」「个目标」）。两行装的对象种类不同，
  // 只写「· 4」会让人以为都是同一类收纳区（Codex 复核建议）。省略时退回纯数字。
  const countText = countUnit ? (count + " " + countUnit) : String(count);
  const labelEl = h("div", {
    key: key + "-label",
    onClick: onToggle,
    title: hint,
    ...(dropProps ? { onDragOver: dropProps.onDragOver, onDrop: dropProps.onDrop } : {}),
    style: {
      padding: "5px 10px", borderRadius: 8, background: "rgba(128,128,128,.10)",
      display: "flex", flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap",
      minWidth: 0, cursor: "pointer", userSelect: "none",
      // [v0.58] **行名必须钉在行顶**——这是「归档和回收站弄反」的真正根因（用真实 DOM 几何量出来的）：
      // 看板根容器是 CSS Grid，行名与 body 是同一行的两个格。行名格默认 align-self=auto（=stretch），
      // 于是它被拉高到与 body 同高；而它自己是 flex-wrap 容器、align-content 默认 stretch，
      // 于是行名那行内容被**垂直居中**到格中间，落在自己正文标题的下方。
      // 后果：展开「📥 归档」时，视觉上「已归档的目标」小节标题挂去了上一行（回收站），
      // 而「▾ 📥 归档」标签漂进了卡片堆里 —— 用户读到的就是「两行内容反了」。
      // 归档行格子越高越明显（回收站那行空、只有 70px 高，所以偏移只有 5px，看不出问题）。
      // 修法：alignSelf + alignContent 都钉到 flex-start，行名恒在行顶。
      alignSelf: "flex-start", alignContent: "flex-start",
      ...(dropProps && dropProps._active ? { background: "rgba(76,141,255,.18)", outline: "1px dashed rgba(76,141,255,.6)" } : {}),
      ...(fullWidth || collapsed ? { gridColumn: "1 / -1" } : {}),
    },
  },
    h("span", { style: { fontWeight: 700, fontSize: 12 } }, (collapsed ? "▸ " : "▾ ") + title + " · " + countText),
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    collapsed ? h("span", { style: { opacity: 0.55, fontSize: 11 } }, "点击展开") : null,
    h("span", { style: { flex: 1 } }),
    ...(actions ?? []),
    h("button", {
      style: AP_ROW_BTN, title: "立即刷新这一行（展开时也会每 10 秒自动刷新）",
      onClick: (e) => { e.stopPropagation(); onRefresh(); },
    }, refreshing ? "…" : "⟳ 刷新"),
  );
  const bodyEl = collapsed ? null : h("div", {
    key: key + "-body",
    ...(dropProps ? { onDragOver: dropProps.onDragOver, onDrop: dropProps.onDrop } : {}),
    style: {
      gridColumn: fullWidth ? "1 / -1" : "2 / -1", display: "flex", flexDirection: "column", gap: 8, minWidth: 0, padding: "8px 10px", borderRadius: 8, background: "rgba(128,128,128,.04)",
      // [v0.29] 内容区同样呈现拖拽悬停高亮（与标签行一致），让落点一眼可见
      ...(dropProps && dropProps._active ? { background: "rgba(76,141,255,.12)", outline: "1px dashed rgba(76,141,255,.6)" } : {}),
    },
  }, ...(children ?? []));
  return h(React.Fragment, null, labelEl, bodyEl);
}

// ---------------------------------------------------------------------------
// 模板行（看板底部一行）：可复用目标蓝图 —— 卡片直接拖到任意泳道即按模板建目标
// ---------------------------------------------------------------------------
const AP_TEMPLATE_TYPES = ["feature", "bug", "task", "improvement", "patch", "chore"];

function TemplateLane(props) {
  const workspace = props?.workspace ?? null;
  const requestScope = apUseRequestScope(workspace);
  if (workspace) apPanelWorkspace = workspace; // 保底：面板未挂载时模板拖拽也有 workspace
  const [items, setItems] = apUseWorkspaceState(requestScope, []);
  const [form, setForm] = apUseWorkspaceState(requestScope, null); // {id?, title, type, description, criteriaText}
  const [busy, setBusyValue] = apUseWorkspaceState(requestScope, false);
  const busyRef = React.useRef(false);
  busyRef.current = !!busy;
  const setBusy = (value) => {
    if (!requestScope.isCurrent()) return;
    busyRef.current = !!value;
    if (value) requestScope.invalidate();
    setBusyValue(value);
  };
  const [msg, setMsg] = apUseWorkspaceState(requestScope, "");
  const [collapsed, setCollapsed] = apUsePersistedState("tpl-collapsed", true); // [v0.30] 持久化（默认 true=折叠：不占位置）
  const [refreshing, setRefreshing] = apUseWorkspaceState(requestScope, false);
  // [v0.29] 问题 9：本行现在也承接**看板卡片**拖入（卡片拖拽由看板 React 状态驱动，不是 apDragPick）
  const [goalHover, setGoalHover] = apUseWorkspaceState(requestScope, false);

  const [loadError, setLoadError] = apUseWorkspaceState(requestScope, "");
  const load = React.useCallback((silent) => {
    if (busyRef.current) return;
    return apLoadLaneData(workspace, "/api/dsh-graph-autopilot/templates", requestScope,
      (data) => Array.isArray(data.templates) ? data.templates : [], setItems, setRefreshing, setLoadError, silent);
  }, [workspace]);

  React.useEffect(() => {
    const clearHover = () => setGoalHover(false);
    window.addEventListener("dragend", clearHover, true);
    window.addEventListener("drop", clearHover, true);
    return () => { window.removeEventListener("dragend", clearHover, true); window.removeEventListener("drop", clearHover, true); };
  }, [requestScope]);
  React.useEffect(() => { load(true); }, [load]);
  React.useEffect(() => {
    const h = () => load(true);
    window.addEventListener("autopilot:adopted", h);
    return () => window.removeEventListener("autopilot:adopted", h);
  }, [load]);
  // 实时刷新：展开时每 10 秒自动同步（折叠时不发请求，零开销；页面后台时跳过，切回立即补一次）
  React.useEffect(() => {
    if (collapsed) return undefined;
    const t = setInterval(() => {
      // [v0.34] 问题 5：后台标签页零请求——隐藏时跳过这一拍；可见时照常 10s 同步。
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      load(true);
    }, 10000);
    // [v0.34] 切回前台若数据可能已过期（超过一个周期）→ 立刻补拉一次
    const onVis = () => { if (typeof document !== "undefined" && document.visibilityState === "visible") load(true); };
    try { document.addEventListener("visibilitychange", onVis); } catch { /* 无 document */ }
    return () => { clearInterval(t); try { document.removeEventListener("visibilitychange", onVis); } catch { /* ignore */ } };
  }, [collapsed, load]);

  const send = (body) => fetch("/api/dsh-graph-autopilot/templates", {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspace, ...body }),
  }).then((r) => r.json().then((d) => ({ ok: r.ok, d })));

  const save = () => {
    if (!form) return;
    const title = String(form.title ?? "").trim();
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    if (!title) { setMsg("❌ 模板标题不能为空"); return; }
    setBusy(true); setMsg("");
    send({
      action: form.id ? "update" : "create",
      id: form.id ?? null,
      scope: form.scope ?? "global",
      title,
      type: form.type,
      description: form.description,
      criteria: String(form.criteriaText ?? "").split("\n").map((s) => s.trim()).filter(Boolean),
    })
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：模板保存失败提示。
        if (!ok) setMsg("❌ " + (d?.error ?? "保存失败"));
        else { setItems(Array.isArray(d.templates) ? d.templates : []); setForm(null); setMsg(""); }
      })
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
      .finally(() => setBusy(false));
  };

  const del = (id, scope) => {
    setBusy(true);
    send({ action: "delete", id, scope })
      .then(({ ok, d }) => {
        if (!ok) setMsg("❌ " + (d?.error ?? "删除失败"));
        else { setItems(Array.isArray(d.templates) ? d.templates : []); setMsg(""); }
      })
      .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
      .finally(() => setBusy(false));
  };

  // [v0.29] 问题 9：把任意**看板任务卡片**拖到「模板」行 → 生成模板。
  // props 契约（调用方在 kanban.js 接上）：h(TemplateLane, { workspace, fullWidth, anyDrag, dragGoalId, onDropGoal })。
  // anyDrag 为真 = 看板正拖着一张卡片；dragGoalId = 被拖卡片的 goalId。
  // 缺 props（anyDrag 为空）时不挂任何落点 → 行为完全不变。
  const goalDrag = !!props?.anyDrag;
  const dragGoalId = props?.dragGoalId ?? null;
  const dropGoalToTemplate = () => {
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    if (!dragGoalId) { setMsg("❌ 没拿到被拖拽任务的 id"); return; }
    if (typeof props?.onDropGoal !== "function") { setMsg("❌ 未接入 onDropGoal（调用方未连接）"); return; }
    props.onDropGoal(dragGoalId); // 由调用方负责请求与刷新
    setMsg("✅ 已由任务生成模板（管理 AI 会把它通用化）");
  };
  const goalDropProps = goalDrag ? {
    _active: goalHover,
    onDragOver: (e) => {
      e.preventDefault();
      try { e.dataTransfer.dropEffect = "copy"; } catch { /* 旧引擎 */ }
      if (collapsed) setCollapsed(false); // 展开以便看到结果提示（与回收站行一致）
      if (!goalHover) setGoalHover(true);
    },
    onDrop: (e) => {
      e.preventDefault();
      setGoalHover(false);
      dropGoalToTemplate();
    },
  } : undefined;

  const btn = AP_ROW_BTN;
  const btnPrimary = { ...btn, background: "var(--dsw-alias-button-primary-fill, rgba(76,141,255,.9))", color: "#fff", borderColor: "transparent" };
  const chip = AP_ROW_CHIP;
  const input = { borderRadius: 6, border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.35))", background: "transparent", color: "inherit", padding: "3px 8px", fontSize: 12, fontFamily: "inherit" };

  const cards = items.length > 0
    ? h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", gap: 8 } },
      items.map((t) => h("div", {
        key: t.id,
        draggable: true,
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        title: "拖到任意泳道/列即按模板建目标；模板保留可重复使用",
        onDragStart: (e) => {
          try { e.dataTransfer.setData("text/plain", "autopilot-tpl:" + t.id); e.dataTransfer.effectAllowed = "copy"; } catch { /* 旧引擎 */ }
          apDragStart("tpl", t.id, workspace, t.scope ?? "workspace");
        },
        onDragEnd: () => apDragEnd(),
        style: {
          background: "var(--dsw-alias-bg-card, rgba(24,26,32,.85))", borderRadius: 8, padding: "8px 10px",
          border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))",
          borderLeft: "3px solid #8a8f98", cursor: "grab", display: "flex", flexDirection: "column", gap: 4, fontSize: 12,
          minWidth: 0, maxWidth: "100%", boxSizing: "border-box", overflowWrap: "anywhere",
        },
      },
        h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
          h("b", { style: { fontSize: 12 } }, t.title),
          h("span", { style: chip }, t.type),
          // i18n-keep(category-a)：模板共享范围提示。
          h("span", { style: { ...chip, opacity: 0.75 } }, t.scope === "global" ? "所有工作区" : "当前工作区"),
        ),
        t.description && h("div", { style: { opacity: 0.72, fontSize: 11 } }, t.description),
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        Array.isArray(t.criteria) && t.criteria.length > 0 && h("div", { style: { opacity: 0.55, fontSize: 11 } }, "判据: " + t.criteria.slice(0, 2).join(" / ") + (t.criteria.length > 2 ? " …" : "")),
        h("div", { style: { display: "flex", gap: 6, alignItems: "center", marginTop: 2 } },
          h("span", { style: { flex: 1 } }),
          h("button", { style: btn, disabled: !!busy, onClick: () => setForm({ id: t.id, scope: t.scope ?? "workspace", title: t.title, type: t.type, description: t.description, criteriaText: (t.criteria ?? []).join("\n") }) }, "✎ 编辑"),
          h("button", { style: btn, disabled: !!busy, onClick: () => del(t.id, t.scope ?? "workspace") }, "✕ 删除"),
        ),
      )))
    : loadError ? null : h("div", { style: { opacity: 0.6, fontSize: 12, padding: "6px 0" } }, "暂无模板。点「＋ 新建」创建所有工作区共享的任务模板；建好后拖到任意泳道即可创建任务。");

  return apLaneShell({
    key: "tpl-lane",
    title: "🧩 模板",
    count: items.length,
    collapsed,
    onToggle: () => setCollapsed((c) => !c),
    onRefresh: () => load(false),
    refreshing,
    fullWidth: !!props?.fullWidth,
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    hint: "新建模板在所有工作区共享；模板卡可拖到任意泳道创建任务，看板任务卡拖到本行可生成全局模板",
    // [v0.29] 问题 9：承接看板卡片拖入 → 生成模板（无 props 时 undefined，行为不变）
    dropProps: goalDropProps,
    actions: [
      h("button", {
        key: "new", style: btn, disabled: !!busy,
        title: "新建模板：填写标题、类型、描述和验收条件，之后拖到泳道即可复用",
        onClick: (e) => { e.stopPropagation(); setCollapsed(false); setForm((f) => f ?? { id: null, scope: "global", title: "", type: "task", description: "", criteriaText: "" }); },
      }, "＋ 新建"),
    ],
    children: [
      loadError && h("div", { key: "load-error", role: "alert", style: { fontSize: 12, color: "#e05a5a" } }, loadError),
      form && h("div", { key: "form", style: { display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 8, border: "1px dashed var(--dsw-alias-border-secondary, rgba(128,128,128,.4))" } },
        h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          h("span", { style: { fontSize: 12, fontWeight: 700 } }, form.id ? "编辑模板" : "新建模板"),
          h("input", { style: { ...input, flex: 1, minWidth: 180 }, placeholder: "模板标题（必填）", value: form.title, onChange: (e) => setForm((f) => ({ ...f, title: e.target.value })) }),
          h("select", { style: input, value: form.type, onChange: (e) => setForm((f) => ({ ...f, type: e.target.value })) },
            AP_TEMPLATE_TYPES.map((t) => h("option", { key: t, value: t }, t))),
        ),
        h("textarea", { style: { ...input, height: 44, resize: "vertical" }, placeholder: "任务描述（会写进 goal.md）", value: form.description, onChange: (e) => setForm((f) => ({ ...f, description: e.target.value })) }),
        h("textarea", { style: { ...input, height: 44, resize: "vertical" }, placeholder: "验收判据，一行一条（建目标时自动写入并确认）", value: form.criteriaText, onChange: (e) => setForm((f) => ({ ...f, criteriaText: e.target.value })) }),
        h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
          h("button", { style: btnPrimary, disabled: !!busy, onClick: save }, busy ? "…" : "保存模板"),
          h("button", { style: btn, disabled: !!busy, onClick: () => { setForm(null); setMsg(""); } }, "取消"),
          msg && h("span", { style: { color: "#e05a5a", fontSize: 11 } }, msg),
        ),
      ),
      // [v0.29] 颜色按成败区分（成功=绿）：新增的「已由任务生成模板」提示需要绿色回显
      !form && msg && h("div", { key: "msg", style: { fontSize: 11, color: msg.indexOf("❌") === 0 ? "#e05a5a" : "#3ecf8e" } }, msg),
      cards,
    ],
  });
}

// ---------------------------------------------------------------------------
// Recycle bin: removed goals and versions share one API and one row.
// Storage directory names do not determine a second UI collection.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// [v0.30] 界面开关持久化：用户**显式选择**的状态（折叠/展开、开关、下拉选择）跨刷新/重启保留。
// 起因：用户要求「所有的按键都要有记忆性，不能每次重启都不保留功能的启用状态」——
// 这些开关原来都是临时 React.useState，刷新即回默认值。
//
// ⚠️ 持久化边界（以后加状态前先读这里，别乱加）：
//   只有「用户显式选择的界面状态」才用 apUsePersistedState。
//   以下三类**一律不要持久化**（否则会出现「重启后显示过期/错误内容」）：
//     ① 服务端数据（真源在服务端）：st / versions / mgr / lanePrompts / collab / items / data；
//     ② 瞬时运行时状态：busy / msg / refreshing / purgePending / hoverArch / goalHover /
//        form / pointer / hoverCard / hoverLink / tick，以及 LinksLayer 的
//        mode / pending（连线是一次性交互：重启后停在线连模式会拦住卡片点击）；
//     ③ 正在编辑的输入草稿：goalText / promptText / laneText / collabText / recHint /
//        mgrPrompt / runVersion / picked（会话内选择，依赖服务端当下的数据）。
//   特例：mgrPrompt 以服务端 managerPrompt 为真源，草稿不落盘（重启读到服务端最新值）。
// ---------------------------------------------------------------------------
const AP_PERSIST_PREFIX = "dsh-graph.ap.";
/** 状态名 → localStorage 键（统一命名空间，便于排查/一次性清理） */
function apPersistKey(name) { return AP_PERSIST_PREFIX + String(name ?? ""); }
/** 读布尔开关：容错——无 localStorage / 值损坏 / 任何异常 → 回落 dflt，绝不抛 */
function apReadFlag(name, dflt) {
  const d = !!dflt;
  try {
    const raw = localStorage.getItem(apPersistKey(name));
    if (raw == null || raw === "") return d;
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
    const v = JSON.parse(raw);
    return typeof v === "boolean" ? v : !!v;
  } catch { return d; }
}
/** 写布尔开关（按 JSON 布尔存；同 apWriteJson 的容错） */
function apWriteFlag(name, v) { apWriteJson(name, !!v); }
/** 读 JSON 值（对象/数组/字符串/数字/布尔）：容错同上，损坏时回落 dflt */
function apReadJson(name, dflt) {
  try {
    const raw = localStorage.getItem(apPersistKey(name));
    if (raw == null || raw === "") return dflt;
    const v = JSON.parse(raw);
    return v === undefined || v === null ? dflt : v;
  } catch { return dflt; }
}
/** 写 JSON 值：v === undefined → 删键；循环引用/超配额/无 localStorage → 静默忽略 */
function apWriteJson(name, v) {
  try {
    const key = apPersistKey(name);
    if (v === undefined) { localStorage.removeItem(key); return; }
    localStorage.setItem(key, JSON.stringify(v));
  } catch { /* 忽略：持久化失败不影响内存态 */ }
}
/**
 * [v0.30] 带持久化的 useState：用法与 useState 完全一致（含函数式更新 set(v => ...)），
 * 差异只有两条：① 初值先读 localStorage，读到了就用、读不到（或损坏）用 dflt；
 *             ② 每次 set 同步写回 localStorage。
 * 只给「用户显式选择的状态」用；服务端数据 / 运行时数据 / 输入草稿一律不要用（见上方边界说明）。
 */
function apUsePersistedState(name, dflt) {
  const [v, setV] = React.useState(() => apReadJson(name, dflt));
  // ref 跟住最新值：同一 tick 内连续函数式更新也不会读到过期闭包
  const vRef = React.useRef(v);
  vRef.current = v;
  const set = (x) => {
    const next = typeof x === "function" ? x(vRef.current) : x;
    vRef.current = next;
    setV(next);
    apWriteJson(name, next);
  };
  return [v, set];
}

// ---------------------------------------------------------------------------
// [v0.25] 无提示模式：一键隐藏所有帮助性说明（.dg-hint 段落）
// ---------------------------------------------------------------------------
const AP_NO_HINTS_KEY = "dsh-graph.no-hints";
function apNoHintsOn() {
  try { return localStorage.getItem(AP_NO_HINTS_KEY) === "1"; } catch { return false; }
}
function apApplyNoHints(on) {
  try {
    if (on) document.documentElement.setAttribute("data-dsh-no-hints", "1");
    else document.documentElement.removeAttribute("data-dsh-no-hints");
    localStorage.setItem(AP_NO_HINTS_KEY, on ? "1" : "0");
  } catch { /* 无 localStorage 时忽略 */ }
  const id = "dsh-graph-no-hints-style";
  if (!document.getElementById(id)) {
    const st = document.createElement("style");
    st.id = id;
    st.textContent = "html[data-dsh-no-hints] .dg-hint{display:none !important}";
    document.head.appendChild(st);
  }
  window.dispatchEvent(new CustomEvent("dsh-graph.no-hints-changed", { detail: { on } }));
}
// 插件加载即生效（无需等看板打开）
try { apApplyNoHints(apNoHintsOn()); } catch { /* 极早期环境忽略 */ }

/** 统一渲染提示文案：无提示模式下自动不渲染 */
function apHint(children, style) {
  if (apNoHintsOn()) return null;
  return h("div", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7, ...(style ?? {}) } }, children);
}

// ---------------------------------------------------------------------------
// [v0.25] 回收站堆叠：把多条回收站条目手动堆成一格（省地方、便于管理），可散开
// ---------------------------------------------------------------------------
let apTrashDragKey = null;
function apTrashDragStart(kind, key, collection = "trash", workspace = null, items = null) { apTrashDragKey = { kind, key, collection, workspace, items: Array.isArray(items) ? items.map((it) => ({ kind: it.kind, key: String(it.key) })) : null }; }
function apTrashDragEnd() { apTrashDragKey = null; }
// [v0.51] 泳道落点的恢复统一走 apAdoptIntoLane 的 trash 分支（回收站卡片 onDragStart 时
// 同时设置 apDragPick("trash", key) 与 apTrashDragKey：前者供泳道落点还原、后者供堆叠判定）。

function TrashLane(props) {
  const workspace = props?.workspace ?? null;
  const archiveView = props?.collection === "archive";
  const requestScope = apUseRequestScope(workspace, archiveView);
  const collectionData = (d) => ({ goals: archiveView ? (d.archiveGoals ?? []) : (d.goals ?? []), versions: archiveView ? [] : (d.versions ?? []), stacks: d.stacks ?? [] });
  const [data, setData] = apUseWorkspaceState(requestScope, { goals: [], versions: [] });
  // The endpoint returns independent recycle-bin and archive collections.
  const [collapsed, setCollapsed] = apUsePersistedState(archiveView ? "archive-collapsed" : "trash-collapsed-v2", false);
  const [refreshing, setRefreshing] = apUseWorkspaceState(requestScope, false);
  const [busy, setBusyValue] = apUseWorkspaceState(requestScope, "");
  const busyRef = React.useRef(false);
  busyRef.current = !!busy;
  const setBusy = (value) => {
    if (!requestScope.isCurrent()) return;
    busyRef.current = !!value;
    if (value) requestScope.invalidate();
    setBusyValue(value);
  };
  const [msg, setMsg] = apUseWorkspaceState(requestScope, "");
  const [purgePending, setPurgePending] = apUseWorkspaceState(requestScope, null); // 二次确认键
  const purgeTimer = React.useRef(null);
  const [hoverTrash, setHoverTrash] = apUseWorkspaceState(requestScope, false);

  /** 两步确认：第一次点变成「确认彻底删除？」，3 秒内再点才真删 */
  const purgeConfirm = (keyName, run) => {
    if (purgePending !== keyName) {
      setPurgePending(keyName);
      if (purgeTimer.current) clearTimeout(purgeTimer.current);
      purgeTimer.current = setTimeout(() => setPurgePending(null), 3000);
      return;
    }
    if (purgeTimer.current) clearTimeout(purgeTimer.current);
    setPurgePending(null);
    run();
  };

  const moveToTrash = (goal) => {
    setBusy("move-to-trash:" + goal); setMsg("");
    fetch("/api/dsh-graph-autopilot/trash", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "move-goal-to-trash", goal }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：归档删除是可恢复的回收站转移。
        if (!ok) { setMsg("❌ " + (d?.error ?? "移入回收站失败")); return; }
        setData(collectionData(d));
        setMsg("已移入回收站，可恢复");
        window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
      })
      // i18n-keep(category-a)：沿用网络错误提示。
      .catch((e) => setMsg("❌ 网络错误：" + (e?.message ?? e)))
      .finally(() => setBusy(""));
  };
  const archiveDragToTrash = () => !archiveView && apTrashDragKey?.kind === "goal" && apTrashDragKey.collection === "archive" && apTrashDragKey.workspace === workspace;

  const purge = (body) => {
    setBusy(JSON.stringify(body)); setMsg("");
    fetch("/api/dsh-graph-autopilot/trash", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, ...body }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!ok) { setMsg("❌ " + (d?.error ?? "彻底删除失败")); return; }
        setData(collectionData(d));
        setMsg("🗑 已彻底删除（不可恢复）");
        // [v0.34] 问题 5：彻底删除同样改变看板可见数据（目标/版本不再出现）→ 广播让看板强制刷新。
        window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
        window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: { purged: true } }));
      })
      .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
      .finally(() => setBusy(""));
  };

  const [loadError, setLoadError] = apUseWorkspaceState(requestScope, "");
  const load = React.useCallback((silent) => {
    if (busyRef.current) return;
    return apLoadLaneData(workspace, "/api/dsh-graph-autopilot/trash", requestScope,
      collectionData, setData, setRefreshing, setLoadError, silent);
  }, [workspace, archiveView]);

  React.useEffect(() => {
    const clearHover = () => setHoverTrash(false);
    window.addEventListener("dragend", clearHover, true);
    window.addEventListener("drop", clearHover, true);
    return () => { window.removeEventListener("dragend", clearHover, true); window.removeEventListener("drop", clearHover, true); };
  }, [requestScope]);
  React.useEffect(() => { load(true); }, [load]);
  React.useEffect(() => {
    const h = () => load(true);
    window.addEventListener("autopilot:trash-changed", h);
    return () => window.removeEventListener("autopilot:trash-changed", h);
  }, [load]);
  // Refresh only while the recycle bin is expanded and visible.
  React.useEffect(() => {
    if (collapsed) return undefined;
    const t = setInterval(() => {
      // [v0.34] 问题 5：隐藏时零请求；可见时照常 10s 同步
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      load(true);
    }, 10000);
    const onVis = () => { if (typeof document !== "undefined" && document.visibilityState === "visible") load(true); };
    try { document.addEventListener("visibilitychange", onVis); } catch { /* 无 document */ }
    return () => { clearInterval(t); try { document.removeEventListener("visibilitychange", onVis); } catch { /* ignore */ } };
  }, [collapsed, load]);

  const restore = (body) => {
    setBusy(JSON.stringify(body)); setMsg("");
    fetch("/api/dsh-graph-autopilot/trash", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, ...body }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!ok) { setMsg("❌ " + (d?.error ?? "恢复失败")); return; }
        setData(collectionData(d));
        setMsg("✅ 已恢复：" + (d.restored ?? ""));
        // 让看板立即重绘（恢复的目标/版本要马上出现）
        window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: { restored: d.restored } }));
        window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
      })
      .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
      .finally(() => setBusy(""));
  };

  // [v0.29] 问题 5：一键把「已归档的目标」全部撤回草稿（后端 action:"restore-all-draft"）
  const restoreAllDraft = () => {
    setBusy("restore-all-draft"); setMsg("");
    fetch("/api/dsh-graph-autopilot/trash", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "restore-all-draft", goals: data.goals.map((g) => g.id) }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!ok) { setMsg("❌ " + (d?.error ?? "全部撤回失败")); return; }
        setData(collectionData(d));
        // 返回条数防御式读取：可能是数字、数组或计数别名
        const countOf = (v) => (Array.isArray(v) ? v.length : typeof v === "number" ? v : v == null ? 0 : 1);
        const doneN = countOf(d?.restored ?? d?.restoredGoals ?? d?.restoredCount ?? d?.count);
        const failN = countOf(d?.failed ?? d?.failedGoals ?? d?.failedCount);
        setMsg("✅ 已撤回草稿 " + doneN + " 项" + (failN ? "，失败 " + failN + " 项" : ""));
        window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: { restored: d?.restored } }));
        window.dispatchEvent(new CustomEvent("autopilot:trash-changed"));
      })
      .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
      .finally(() => setBusy(""));
  };

  // [v0.29] 问题 1（P1）：堆叠只对「回收站里真实存在」的条目才有意义。
  // 服务器可能把已恢复/已彻底删除的条目继续留在 stack.items 里 → 出现空堆叠、或只剩裸 id 的堆叠。
  // 这里按当前回收站数据过滤：剔掉不存在的成员；过滤后不足 2 项的堆叠当作不存在（不渲染）。
  const goalIds = new Set((data.goals ?? []).map((g) => String(g.id)));
  const versionKeys = new Set();
  for (const v of (data.versions ?? [])) for (const k of [v.dir, v.slug, v.name]) if (k) versionKeys.add(String(k));
  const memberAlive = (it) => !!it && (it.kind === "version" ? versionKeys.has(String(it.key)) : goalIds.has(String(it.key)));
  const goalTitleOf = (key) => { const g = (data.goals ?? []).find((x) => String(x.id) === String(key)); return g ? g.title : null; };
  const versionNameOf = (key) => { const v = (data.versions ?? []).find((x) => [x.dir, x.slug, x.name].some((k) => k != null && String(k) === String(key))); return v ? v.name : null; };
  // 成员显示「标题（id）」；查不到标题再退化为裸 id。把 id 合入同一标签，
  // 避免成员行右侧再渲染一枚重复的 id chip，也让无障碍名称和视觉文本一致。
  const memberLabel = (it) => {
    const key = String(it?.key ?? "");
    const title = it?.kind === "version" ? versionNameOf(key) : goalTitleOf(key);
    const label = title == null ? "" : String(title).trim();
    return label && label !== key ? `${label}（${key}）` : label || key;
  };
  /** 过滤掉已不在回收站的成员；不足 2 项 → null（该堆叠视作不存在） */
  const liveMembers = (s) => { const kept = (s.items ?? []).filter(memberAlive); return kept.length >= 2 ? kept : null; };
  /** 展示名：历史数据有三种形态——① 卡片标题（v0.29 前）② "堆叠 N 项 · label"（v0.29–0.50，与右侧
   *  计数 chip 重复，即用户截图里的「堆叠 2 项·X 2 项」）③ "堆叠 · label"（v0.51 起）。
   *  这里统一归一成**纯标签**：计数只由右侧 chip 展示，标题里不再出现。 */
  const stackTitle = (s, members) => {
    const stored = String(s.name ?? "").trim();
    // i18n-keep(category-a)：前缀剥离正则针对本插件自己写入的中文堆叠名（不新增 i18n 词条）。
    const stripped = stored.replace(/^堆叠\s*(?:\d+\s*项\s*·\s*|·\s*)/, "");
    if (stripped) return stripped;
    const label = members.length > 0 ? String(memberLabel(members[0])) : "";
    return label ? String(label).slice(0, 12) : "堆叠";
  };
  // Keep each row's members homogeneous, including stacks saved before the rows were split.
  // A singleton remains an ordinary card; this projection never rewrites stored stacks.
  const liveStacks = (data.stacks ?? []).flatMap((s) => {
    const members = liveMembers(s) ?? [];
    return ["version", "goal"].map((kind) => ({ s, members: members.filter((it) => it.kind === kind) }))
      .filter((x) => x.members.length >= 2);
  });
  // [v0.34] 问题 9：**堆叠后外部不再占位** —— 已被任何 liveStacks 覆盖的条目从普通列表里排除，
  // 否则同一目标会出现两次（堆叠格内一次 + 普通列表里各占一张卡，即用户截图里的重复卡片）。
  // 口径与上方 liveMembers 完全一致：goal 按 id、version 按 dir/slug/name 任一命中即算「已被堆叠覆盖」；
  // 已被覆盖但堆叠本身被判死（成员不足 2 项）的条目**仍留在普通列表**，不会凭空消失。
  const stackedGoalKeys = new Set();
  const stackedVersionKeys = new Set();
  for (const { members } of liveStacks) {
    for (const it of members) {
      if (!it) continue;
      if (it.kind === "version") stackedVersionKeys.add(String(it.key));
      else stackedGoalKeys.add(String(it.key));
    }
  }
  /** 该目标是否已被某个「仍存在」的堆叠收录（goal 按 id 匹配） */
  const goalStacked = (g) => stackedGoalKeys.has(String(g?.id));
  /** 该版本是否已被某个「仍存在」的堆叠收录（version 按 dir/slug/name 任一匹配，与 memberAlive 同口径） */
  const versionStacked = (v) => [v?.dir, v?.slug, v?.name].some((k) => k != null && stackedVersionKeys.has(String(k)));
  /** 普通列表里实际要渲染的条目（排除已被堆叠覆盖的） */
  const looseGoals = (data.goals ?? []).filter((g) => !goalStacked(g));
  const looseVersions = (data.versions ?? []).filter((v) => !versionStacked(v));

  // [v0.51] 堆叠动作收敛为单一函数：目标卡与版本卡共用（此前只有目标卡能当堆叠落点）。
  // 调用方先自行判「拖拽键与落点相同则忽略」，本函数负责合并既有堆叠交集并 POST。
  const stackOnto = (tgt, targetItems = null) => {
    if (!apTrashDragKey) return;
    const src = apTrashDragKey;
    const seed = (Array.isArray(src.items) && src.items.length ? src.items : [{ kind: src.kind, key: src.key }])
      .filter((it) => it && (it.kind === "goal" || it.kind === "version"));
    const target = (Array.isArray(targetItems) && targetItems.length ? targetItems : [tgt])
      .filter((it) => it && (it.kind === "goal" || it.kind === "version"));
    if (!seed.length || !target.length || seed.some((it) => it.kind !== target[0].kind) || target.some((it) => it.kind !== target[0].kind)) return;
    if (seed.every((it) => target.some((x) => x.kind === it.kind && String(x.key) === String(it.key)))) return;
    if (seed.some((it) => !memberAlive(it)) || target.some((it) => !memberAlive(it))) return;
    apTrashDragKey = null;
    const keyOf = (it) => it.kind + ":" + String(it.key);
    const initial = [...seed, ...target];
    const merged = [];
    for (const s of (data.stacks ?? [])) {
      const its = (Array.isArray(s.items) ? s.items : []).filter((it) => it.kind === target[0].kind && memberAlive(it));
      if (its.some((it) => initial.some((x) => keyOf(x) === keyOf(it)))) merged.push(...its);
    }
    merged.push(...initial);
    const seen = new Set();
    const items = merged.filter((it) => { const k = keyOf(it); if (seen.has(k)) return false; seen.add(k); return true; });
    const first = items.find((it) => it.kind === "goal") ?? items[0];
    const firstTitle = first ? String(memberLabel(first)) : "";
    // i18n-keep(category-a)：本处新增的用户可见堆叠名按要求直接使用中文（不新增 i18n 词条）。
    const name = "堆叠 · " + (firstTitle ? firstTitle.slice(0, 8) : "未命名");
    setBusy("stack"); setMsg("");
    fetch("/api/dsh-graph-autopilot/trash", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace, action: "stack", name, items }) })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => { if (!ok) { setMsg("❌ " + (d?.error ?? "堆叠失败")); return; } setData(collectionData(d)); setMsg("🧱 已堆成一格（可继续拖入更多任务）"); })
      .catch((e2) => setMsg("❌ " + (e2?.message ?? "网络错误")))
      .finally(() => setBusy(""));
  };
  const trashDragItems = () => {
    const src = apTrashDragKey;
    const expectedCollection = archiveView ? "archive" : "trash";
    if (!src || (src.collection && src.collection !== expectedCollection) || (src.workspace && src.workspace !== workspace)) return [];
    return src.items?.length ? src.items : (src.kind === "goal" || src.kind === "version" ? [src] : []);
  };
  const trashDragOverFor = (kind, key) => (e) => {
    const items = trashDragItems();
    if (items.length && items.every((it) => it.kind === kind) && !items.some((it) => String(it.key) === String(key))) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; }
  };
  const trashDropFor = (kind, key) => (e) => {
    const items = trashDragItems();
    if (!items.length || items.some((it) => it.kind !== kind) || items.some((it) => String(it.key) === String(key))) return;
    e.preventDefault(); e.stopPropagation(); stackOnto({ kind, key });
  };
  const trashStackDropFor = (stack) => (e) => {
    const targetItems = (stack?.items ?? []).filter(memberAlive);
    const items = trashDragItems();
    if (!targetItems.length || !items.length || items.some((it) => it.kind !== targetItems[0].kind) || targetItems.some((it) => it.kind !== items[0].kind)) return;
    e.preventDefault(); e.stopPropagation(); stackOnto(targetItems[0], targetItems);
  };
  const versionStacks = liveStacks.filter(({ members }) => members.some((it) => it.kind === "version"));
  const goalStacks = liveStacks.filter(({ members }) => members.some((it) => it.kind === "goal"));
  const uncategorizedStacks = liveStacks.filter(({ members }) => !members.some((it) => it.kind === "version" || it.kind === "goal"));
  const trashStacks = [...versionStacks, ...uncategorizedStacks];

  const renderStack = ({ s, members }) => h("details", {
    key: s.id,
    draggable: true,
    onDragStart: (e) => {
      try { e.dataTransfer.setData("text/plain", "autopilot-trash:stack:" + s.id); e.dataTransfer.effectAllowed = "copy"; } catch { /* 旧引擎 */ }
      apTrashDragStart("stack", s.id, archiveView ? "archive" : "trash", workspace, members);
    },
    onDragEnd: () => apTrashDragEnd(),
    onDragOver: trashStackDropFor(s),
    onDrop: trashStackDropFor(s),
    // i18n-keep(category-a)：堆叠无障碍名称是本插件中文界面文案。
    ariaLabel: `堆叠 ${stackTitle(s, members)}，共 ${members.length} 项，可继续拖入同类任务`,
    "aria-label": `堆叠 ${stackTitle(s, members)}，共 ${members.length} 项，可继续拖入同类任务`,
    style: { background: "linear-gradient(135deg, rgba(42,48,62,.92), rgba(24,26,32,.86))", borderRadius: 10, padding: "12px", border: "1px solid rgba(140,160,190,.42)", borderLeft: "4px solid #7aa2d8", fontSize: 12, minWidth: 0, maxWidth: "100%", boxSizing: "border-box", overflowWrap: "anywhere", cursor: "grab", boxShadow: "0 5px 18px rgba(0,0,0,.16)" },
  },
    h("summary", { style: { cursor: "pointer", display: "list-item", lineHeight: 1.5 } },
      h("span", { style: { display: "inline-flex", flexDirection: "column", gap: 7, verticalAlign: "top", width: "calc(100% - 20px)", minWidth: 0 } },
        h("span", { style: { display: "flex", gap: 8, alignItems: "flex-start", minWidth: 0 } },
      // i18n-keep(category-a)：堆叠标题与成员数提示为本插件既有中文 UI（不新增 i18n 词条）。
      // [v0.29] 问题 1：不再用卡片标题当堆叠名；成员数按过滤后的真实条目计
      h("b", { title: stackTitle(s, members), style: { flex: 1, minWidth: 0, fontSize: 13, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" } }, stackTitle(s, members)),
          h("span", { style: { ...AP_ROW_CHIP, flexShrink: 0, background: "rgba(122,162,216,.22)", borderColor: "rgba(122,162,216,.45)" } }, members.length + " 层堆叠"),
          h("span", { title: "继续拖入同类任务或其他堆叠", style: { fontSize: 10, opacity: 0.68, flexShrink: 0 } }, "可继续合并"),
        ),
        h("span", { title: members.map(memberLabel).join(" · "), style: { fontSize: 11, opacity: 0.65, minHeight: 33, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", lineHeight: 1.5 } }, members.map(memberLabel).join(" · ")),
      ),
    ),
    h("div", { style: { display: "flex", flexDirection: "column", gap: 8, margin: "12px 0", paddingTop: 10, borderTop: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))", maxHeight: 260, overflowY: "auto", paddingRight: 3 } },
      // [v0.29] 问题 1：成员行显示「标题（id）」，查不到标题再退化为 id
       members.map((it) => h("div", { key: it.kind + ":" + it.key, style: { display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12 } },
         h("span", { style: { flex: 1, minWidth: 0 } }, memberLabel(it)))),
    ),
    h("div", { style: { display: "flex", gap: 6, justifyContent: "flex-end" } },
      h("button", {
        style: AP_ROW_BTN, disabled: !!busy,
        onClick: () => {
          setBusy("unstack"); setMsg("");
          fetch("/api/dsh-graph-autopilot/trash", {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspace, action: "unstack", id: s.id }),
          })
            .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
            .then(({ ok, d }) => {
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              if (!ok) { setMsg("❌ " + (d?.error ?? "取消堆叠失败")); return; }
              setData(collectionData(d));
              setMsg("已取消该堆叠");
            })
            .catch((e2) => setMsg("❌ " + (e2?.message ?? "网络错误")))
            .finally(() => setBusy(""));
        },
      }, "取消堆叠"),
    ),
  );

  const versionChildren = [
    // [v0.34] 问题 9：整节以 **loose** 条目为准——全被堆叠覆盖时小节不渲染（不留空标题）。
    // i18n-keep(category-a)：本处小节标题沿用既有中文（未新增 i18n 词条）。
    looseVersions.length > 0 && h("div", { key: "v", style: { display: "flex", flexDirection: "column", gap: 4 } },
      h("div", { style: { fontSize: 11, opacity: 0.7 } }, "已移除的版本泳道（恢复后回到看板，数据完整）"),
      h("div", { style: { display: "flex", flexWrap: "wrap", overflowX: "auto", gap: 8, paddingBottom: 4 } },
        looseVersions.map((v) => h("div", {
          key: v.dir,
          // [v0.51] 版本卡此前**完全没有拖拽处理器**（只有目标卡能拖/能当堆叠落点）——补齐同一套：
          // 拖到泳道 = 整体还原该版本泳道；拖到另一条回收站条目上 = 堆成一格。
          draggable: true,
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          title: "拖到泳道 = 整体还原该版本泳道；拖到另一条回收站条目上 = 堆成一格",
          onDragStart: (e) => {
            try { e.dataTransfer.setData("text/plain", "autopilot-trash:v:" + v.dir); e.dataTransfer.effectAllowed = "copy"; } catch { /* 旧引擎 */ }
            apDragStart("trash", "v:" + v.dir, workspace); // 泳道落点经 apAdoptIntoLane 的 trash 分支还原（v0.51 起支持版本）
            apTrashDragStart("version", v.dir);
          },
          onDragEnd: () => { apDragEnd(); apTrashDragEnd(); },
          onDragOver: trashDragOverFor("version", v.dir),
          onDrop: trashDropFor("version", v.dir),
          style: { background: "var(--dsw-alias-bg-card, rgba(24,26,32,.85))", borderRadius: 8, padding: "8px 10px", border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))", borderLeft: "3px solid #8a8f98", display: "flex", flexDirection: "column", gap: 4, fontSize: 12, cursor: "grab", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", overflowWrap: "anywhere" },
        },
          h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
            h("b", null, "🏷️ " + v.name),
            h("span", { style: AP_ROW_CHIP }, v.slug),
          ),
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          h("div", { style: { opacity: 0.6, fontSize: 11 } }, "移入时间：" + (v.moved_at || "—")),
          h("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "flex-end" } },
            h("button", { style: AP_ROW_BTN, disabled: !!busy, onClick: () => restore({ action: "restore-version", dir: v.dir }) }, busy.indexOf(v.dir) >= 0 ? "…" : "↩ 恢复版本泳道"),
            h("button", {
              style: { ...AP_ROW_BTN, color: "#e05a5a" }, disabled: !!busy,
              title: "彻底删除该版本（不可恢复，需点两次确认）",
              onClick: () => purgeConfirm(`version:${v.dir}`, () => purge({ action: "purge-version", dir: v.dir, confirm: true })),
            }, purgePending === `version:${v.dir}` ? "确认彻底删除？" : "🗑 彻底删除版本"),
          ),
        )))),
    // [v0.25] 堆叠：拖条目到另一条上即成一堆；用原生 details 展开（无需额外状态），可「散开」
    // 多成员堆叠可继续拖拽合并，成员数量不限；少于两项的历史残留不渲染。
    trashStacks.length > 0 && h("div", { key: "version-stacks", style: { display: "flex", flexDirection: "column", gap: 4 } },
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("div", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7 } }, "版本堆叠（点标题展开，点「取消堆叠」拆开）"),
      h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", alignItems: "start", gap: 8 } },
        trashStacks.map(renderStack)
      )),
  ];

  const goalChildren = [
    looseGoals.length > 0 && h("div", { key: "g", style: { display: "flex", flexDirection: "column", gap: 4 } },
      // [v0.55] 这里不再放第二枚「↩ 全部撤回草稿」——同一动作在行头 actions 里已有一枚，
      // 同屏两枚完全相同的按钮属于重复显示（用户：「重复的归档就不要显示了」）。
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("div", { style: { fontSize: 11, opacity: 0.7 } }, archiveView ? "已归档的任务（恢复后回到原泳道）" : "已移入回收站的任务（恢复后回到原泳道）"),
      h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", gap: 8 } },
        looseGoals.map((g) => h("div", {
          key: g.id,
          draggable: true,
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          title: archiveView ? "拖到回收站 = 删除并保留恢复；拖到泳道 = 恢复；拖到另一条归档任务上 = 堆成一格" : "拖到泳道 = 恢复并落到该泳道；拖到另一条回收站任务上 = 堆成一格",
          onDragStart: (e) => {
            try { e.dataTransfer.setData("text/plain", "autopilot-trash:" + g.id); e.dataTransfer.effectAllowed = archiveView ? "move" : "copy"; } catch { /* 旧引擎 */ }
            apDragStart("trash", g.id, workspace);
            apTrashDragStart("goal", g.id, archiveView ? "archive" : "trash", workspace);
          },
          onDragEnd: () => { apDragEnd(); apTrashDragEnd(); },
          // [v0.25] 拖到另一条上 = 堆成一格（自动堆叠，省地方便于管理）；[v0.51] 与版本卡共用同一套判定
          onDragOver: trashDragOverFor("goal", g.id),
          onDrop: trashDropFor("goal", g.id),
          style: { background: "var(--dsw-alias-bg-card, rgba(24,26,32,.85))", borderRadius: 8, padding: "8px 10px", border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))", borderLeft: "3px solid #8a8f98", cursor: "grab", display: "flex", flexDirection: "column", gap: 4, fontSize: 12, minWidth: 0, maxWidth: "100%", boxSizing: "border-box", overflowWrap: "anywhere" },
        },
          h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
            h("b", { style: { fontSize: 12 } }, g.title),
            g.type ? h("span", { style: AP_ROW_CHIP }, g.type) : null,
            h("span", { style: AP_ROW_CHIP }, g.id),
          ),
          g.desc && h("div", { style: { opacity: 0.72, fontSize: 11 } }, g.desc),
          // i18n-keep(category-a)：卡片信息行与恢复按钮文案为本插件既有中文 UI（不新增 i18n 词条）。
          h("div", { className: "dg-hint", style: { opacity: 0.55, fontSize: 11 } }, "来源：" + g.from),
          h("div", { style: { display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6, alignItems: "center", marginTop: 2 } },
            h("span", { style: { flex: 1 } }),
            h("button", { style: AP_ROW_BTN, disabled: !!busy, onClick: () => restore({ action: "restore-goal", goal: g.id }) }, busy.indexOf(g.id) >= 0 ? "…" : "↩ 恢复到原泳道"),
            // [v0.19] 一键回草稿
            h("button", {
              style: AP_ROW_BTN, disabled: !!busy,
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              title: "取消归档并直接回到「草稿」泳道",
              onClick: () => restore({ action: "to-draft", goal: g.id }),
            }, "→ 移回草稿"),
            h("button", {
              style: { ...AP_ROW_BTN, color: "#e05a5a" }, disabled: !!busy,
              title: archiveView ? "移入回收站，可恢复" : "彻底删除该目标（不可恢复，需点两次确认）",
              onClick: () => archiveView ? moveToTrash(g.id) : purgeConfirm(`goal:${g.id}`, () => purge({ action: "purge-goal", goal: g.id, confirm: true })),
            }, archiveView ? "🗑 删除" : (purgePending === `goal:${g.id}` ? "确认彻底删除？" : "🗑 彻底删除目标")),
          ),
        )))),
    goalStacks.length > 0 && h("div", { key: "goal-stacks", style: { display: "flex", flexDirection: "column", gap: 4 } },
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("div", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7 } }, "目标堆叠（点标题展开，点「取消堆叠」拆开）"),
      h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", alignItems: "start", gap: 8 } },
        goalStacks.map(renderStack)
      )),
  ];

  return apLaneShell({
      key: archiveView ? "archive-lane" : "trash-lane",
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      title: archiveView ? "📥 归档" : "🗑 回收站",
      count: data.goals.length,
      countUnit: archiveView ? "个任务" : "个任务 · " + data.versions.length + " 个版本",
      collapsed,
      onToggle: () => setCollapsed((c) => !c),
      onRefresh: () => load(false),
      refreshing,
      fullWidth: !!props?.fullWidth,
      actions: [
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        data.goals.length > 0 && h("button", {
          key: "restore-all",
          style: AP_ROW_BTN, disabled: !!busy,
          title: archiveView ? "把归档中的所有任务一次性移回「草稿」泳道" : "把回收站中的所有任务一次性移回「草稿」泳道",
          onClick: (e) => { e.stopPropagation(); restoreAllDraft(); },
        }, busy === "restore-all-draft" ? "…" : "↩ 全部移回草稿"),
      ],
      // i18n-keep(category-a)：本处新增的用户可见提示文案按要求直接使用中文（不新增 i18n 词条）。
      hint: archiveView ? "这里保存主动归档的任务；点击删除或拖到回收站可移入回收站，仍可恢复；将看板任务拖到本行即可归档" : "这里保存移出的任务与版本：可恢复到原泳道；任务也可移回草稿。将看板任务或归档任务拖到本行即可移入回收站，每 10 秒自动刷新",
      dropProps: {
        _active: hoverTrash,
        onDragOver: (e) => {
          if (!props?.anyDrag && !archiveDragToTrash()) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "move";
          if (collapsed) setCollapsed(false);
          if (!hoverTrash) setHoverTrash(true);
        },
        onDrop: (e) => {
          if (!props?.anyDrag && !archiveDragToTrash()) return;
          e.preventDefault();
          e.stopPropagation();
          setHoverTrash(false);
          if (archiveDragToTrash()) {
            const goal = apTrashDragKey.key;
            apDragEnd(); apTrashDragEnd();
            moveToTrash(goal);
            return;
          }
          const gid = props?.dragGoalId;
          if (gid && typeof props?.onDropCard === "function") props.onDropCard(gid);
        },
      },
      children: [
      loadError && h("div", { key: "load-error", role: "alert", style: { fontSize: 12, color: "#e05a5a" } }, loadError),
        ...goalChildren, ...versionChildren,
        // i18n-keep(category-a)：回收站空态明确覆盖任务与版本。
        data.goals.length === 0 && data.versions.length === 0 && !loadError && h("div", { key: "empty", style: { opacity: 0.6, fontSize: 12, padding: "6px 0" } }, archiveView ? "归档是空的。主动归档的任务会显示在这里，可随时恢复。" : "回收站是空的。移出的任务与版本会显示在这里，可随时恢复。"),
        msg && h("div", { key: "msg", style: { fontSize: 11, color: msg.indexOf("❌") === 0 ? "#e05a5a" : "#3ecf8e" } }, msg),
      ],
    });
}

function ArchiveLane(props) {
  return h(TrashLane, { ...props, collection: "archive" });
}

// ---------------------------------------------------------------------------
// [v0.20] 泳道职责编辑器：嵌进「版本详情」弹窗——每条泳道在自己的详情里说明它是干什么的
// ---------------------------------------------------------------------------
function LanePromptEditor(props) {
  const workspace = props?.workspace ?? null;
  const lane = String(props?.lane ?? "").trim();
  const [text, setText] = React.useState("");
  const [saved, setSaved] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");

  React.useEffect(() => {
    if (!workspace || !lane) return;
    let alive = true;
    fetch("/api/dsh-graph-autopilot/manager", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "lane-prompt-get", lane }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d?.ok) { setText(d.text ?? ""); setSaved(d.text ?? ""); } })
      .catch(() => {});
    return () => { alive = false; };
  }, [workspace, lane]);

  if (!workspace || !lane) return null;
  const dirty = text !== saved;
  return h("div", { style: { marginTop: 10, borderTop: "1px solid rgba(128,128,128,.25)", paddingTop: 8 } },
    h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginBottom: 4 } },
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      h("span", { style: { fontWeight: 700, fontSize: 12 } }, "职责提示词"),
      h("span", { style: { ...AP_ROW_CHIP, fontSize: 10 } }, lane),
      dirty ? h("span", { style: { fontSize: 10, color: "#e0a53a" } }, "未保存") : null,
    ),
    h("textarea", {
      style: { ...AP_ROW_INPUT, width: "100%", minHeight: 56, resize: "vertical", boxSizing: "border-box" },
      value: text,
      placeholder: "这条泳道是干什么的？（如：后端=服务端接口与数据；部署测试=发版与冒烟验证）派发该泳道任务时会注入给执行子代理；留空保存=清除",
      onChange: (e) => setText(e.target.value),
    }),
    h("div", { style: { display: "flex", gap: 6, alignItems: "center", marginTop: 4 } },
      h("button", {
        style: AP_ROW_PRIMARY, disabled: busy,
        onClick: () => {
          setBusy(true); setMsg("");
          fetch("/api/dsh-graph-autopilot/manager", {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspace, action: "lane-prompt-set", lane, text }),
          })
            .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
            .then(({ ok, d }) => {
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              if (!ok) { setMsg("❌ " + (d?.error ?? "保存失败")); return; }
              setSaved(text); setMsg("✅ 已保存");
            })
            .catch((e) => setMsg("❌ " + (e?.message ?? "网络错误")))
            .finally(() => setBusy(false));
        },
      }, busy ? "…" : "保存泳道职责"),
      msg && h("span", { style: { fontSize: 11 } }, msg),
    ),
  );
}

// ---------------------------------------------------------------------------
// [v0.22] 任务连线画布：任务块分首尾——点卡片**上部**=开始连接、**下部**=结束连接、**中部**=实时协作连接
// 覆盖层用 fixed 定位 SVG（视口坐标），因此不依赖祖先定位；橡皮擦模式点线即删。
// ---------------------------------------------------------------------------
const AP_LINK_KINDS = {
  // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
  start: { label: "结束→开始（兼容）", color: "#4c8dff", hint: "兼容旧数据：前者交付后后者才开始" },
  end: { label: "结束→开始", color: "#e0a53a", hint: "前者交付并通过验收后，后者才开始" },
  start_to_start: { label: "开始→开始", color: "#54b5ff", hint: "前者开始执行后，后者即可同时开始" },
  mid: { label: "实时协作", color: "#3ecf8e", hint: "协作组并发启动，建立独立小队" },
};

function resolveLinkPorts(first, second) {
  if (!first?.id || !second?.id || first.id === second.id) return null;
  if (first.kind === "mid" && second.kind === "mid") return { from: first.id, to: second.id, kind: "mid" };
  if (first.kind === "start" && second.kind === "start") return { from: first.id, to: second.id, kind: "start_to_start" };
  if (first.kind === "end" && second.kind === "start") return { from: first.id, to: second.id, kind: "end" };
  if (first.kind === "start" && second.kind === "end") return { from: second.id, to: first.id, kind: "end" };
  return null;
}

function LinksLayer(props) {
  const workspace = props?.workspace ?? null;
  if (workspace) apPanelWorkspace = workspace;
  const [links, setLinks] = React.useState([]);
  // [v0.30] mode/pending **刻意不持久化**（不是「用户显式选择的状态」，而是瞬时交互态）：
  // 连线类型由「点卡片上/中/下部」实时推导，没有「最近一次用的连线类型」这类选择态（故无 link-kind 键）；
  // mode 若持久化，重启后会停在连线模式并拦住卡片点击 —— 属功能故障，不是记忆性。
  const [mode, setMode] = React.useState("idle"); // idle | link | erase
  const [pending, setPending] = React.useState(null); // { id, kind }
  const [tick, setTick] = React.useState(0);
  const [msg, setMsg] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const ownerRef = React.useRef(null);
  if (!ownerRef.current || ownerRef.current.workspace !== workspace) ownerRef.current = { workspace, active: true, sequence: 0, busy: false };
  const owner = ownerRef.current;
  const current = () => owner.active && ownerRef.current === owner;
  // [v0.27] 连线体验（问题 14）：光标位置（预览线）、悬停卡片（高亮 + 锚点提示）、悬停连线（擦除提示）
  const [pointer, setPointer] = React.useState(null);       // { x, y } 视口坐标
  const [hoverCard, setHoverCard] = React.useState(null);   // { id, kind }
  const [hoverLink, setHoverLink] = React.useState(null);   // 被悬停的连线 id
  const [connectionListOpen, setConnectionListOpen] = React.useState(false);
  const hoverElRef = React.useRef(null);                    // 被临时高亮的卡片元素 + 其原始样式（还原用）
  const rafRef = React.useRef(0);                           // 挂起的 rAF（节流光标）
  const ptrRef = React.useRef(null);                        // rAF 内读取的最新光标

  const load = React.useCallback(() => {
    if (!workspace) return;
    const sequence = ++owner.sequence;
    fetch("/api/dsh-graph-autopilot/links", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "list" }),
    })
      .then((r) => r.ok ? r.json() : r.json().catch(() => ({})).then((d) => ({ ...d, ok: false, httpStatus: r.status })))
      // i18n-keep(category-a)：连线请求失败和连接清单为本插件既有中文界面文案。
      .then((d) => {
        if (!current() || sequence !== owner.sequence) return;
        if (!d?.ok) { setMsg("❌ 连线读取失败" + (d?.error ? `：${d.error}` : "，请刷新重试")); return; }
        setLinks(Array.isArray(d.links) ? d.links : []);
        setMsg((previous) => previous.startsWith("❌ 连线读取失败") ? "" : previous);
      })
      .catch(() => { if (current() && sequence === owner.sequence) setMsg("❌ 连线读取失败，请刷新重试"); });
  }, [workspace]);

  React.useEffect(() => {
    owner.active = true; setLinks([]); setPending(null); setMode("idle"); setMsg(""); setBusy(false); setConnectionListOpen(false);
    return () => { owner.active = false; };
  }, [workspace]);
  React.useEffect(() => {
    if (mode === "idle") return;
    const cancel = e => { if (e.key === "Escape") { setPending(null); setMode("idle"); } };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [mode]);
  React.useEffect(() => { load(); }, [load]);
  React.useEffect(() => {
    const h = () => load();
    window.addEventListener("autopilot:adopted", h);
    window.addEventListener("autopilot:links-changed", h);
    return () => { window.removeEventListener("autopilot:adopted", h); window.removeEventListener("autopilot:links-changed", h); };
  }, [load]);
  // 位置随滚动/尺寸变化重算（每 800ms + 滚动/缩放事件）
  React.useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    const t = setInterval(bump, 800);
    window.addEventListener("scroll", bump, true);
    window.addEventListener("resize", bump);
    return () => { clearInterval(t); window.removeEventListener("scroll", bump, true); window.removeEventListener("resize", bump); };
  }, []);
  React.useEffect(() => {
    if (mode !== "link") setPending(null);
    // [v0.27] 退出连线/擦除模式时清掉悬停反馈，并把卡片样式还原（绝不留存高亮污染）
    if (mode !== "link") { restoreHover(); setHoverCard(null); setPointer(null); }
    if (mode !== "erase") setHoverLink(null);
  }, [mode]);

  const cardRect = (id) => {
    const el = document.querySelector(`[data-goal-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return r;
  };
  const anchor = (rect, kind, side) => {
    if (!rect) return null;
    if (kind === "start") return { x: rect.left + rect.width / 2, y: rect.top };
    if (kind === "end") return { x: rect.left + rect.width / 2, y: rect.bottom };
    return side === "from" ? { x: rect.right, y: rect.top + rect.height / 2 } : { x: rect.left, y: rect.top + rect.height / 2 };
  };

  // [v0.27] 悬停高亮：只临时改卡片的 outline/boxShadow，退出/移开/卸载立即按原值还原
  // （函数声明而非 const 箭头：下面的 mode 副作用会引用它，避免任何前向引用/求值顺序问题）
  function restoreHover() {
    const cur = hoverElRef.current;
    if (!cur) return;
    try {
      cur.el.style.boxShadow = cur.boxShadow;
      cur.el.style.outline = cur.outline;
      cur.el.style.outlineOffset = cur.outlineOffset;
    } catch { /* 元素已卸载 */ }
    hoverElRef.current = null;
  }
  function paintHover(el, kind) {
    if (hoverElRef.current && hoverElRef.current.el !== el) restoreHover();
    if (!el) { restoreHover(); return; }
    if (!hoverElRef.current) {
      hoverElRef.current = { el, boxShadow: el.style.boxShadow, outline: el.style.outline, outlineOffset: el.style.outlineOffset };
    }
    const color = (AP_LINK_KINDS[kind] ?? AP_LINK_KINDS.start).color;
    try {
      el.style.outline = "2px solid " + color;
      el.style.outlineOffset = "2px";
      el.style.boxShadow = "0 0 0 2px " + color + "aa, 0 0 18px " + color + "99";
    } catch { /* 元素已卸载 */ }
  }
  // i18n-keep(category-a)：连线清单的「定位任务」提示沿用本插件既有中文界面文案，不新增 i18n 词条。
  const focusGoal = (id) => {
    if (!id || typeof document === "undefined") return;
    const selector = `[data-goal-id="${String(id).replace(/"/g, '\\"')}"]`;
    const highlight = (el) => {
      if (!current()) return;
      try { el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" }); } catch { try { el.scrollIntoView(); } catch {} }
      const old = { outline: el.style.outline, outlineOffset: el.style.outlineOffset, boxShadow: el.style.boxShadow };
      const color = "#54b5ff";
      el.style.outline = `2px solid ${color}`;
      el.style.outlineOffset = "3px";
      el.style.boxShadow = `0 0 0 3px ${color}66, 0 0 20px ${color}88`;
      setMsg(`已定位任务 ${id}`);
      setTimeout(() => { try { el.style.outline = old.outline; el.style.outlineOffset = old.outlineOffset; el.style.boxShadow = old.boxShadow; } catch {} }, 1400);
    };
    const el = document.querySelector(selector);
    if (el) { highlight(el); return; }
    // i18n-keep(category-a)：沿用连接清单已有的中文定位失败提示。
    if (typeof props.onFocusGoal !== "function") { setMsg(`⚠️ 看板中暂时找不到任务 ${id}`); return; }
    // Use the board's search navigation to reveal another narrow-screen lane
    // or a temporarily hidden/collapsed goal without changing saved filters.
    props.onFocusGoal(String(id));
    let attempts = 0;
    const locate = () => {
      if (!current()) return;
      const target = document.querySelector(selector);
      if (target) { highlight(target); return; }
      if (++attempts < 20) { setTimeout(locate, 100); return; }
      // i18n-keep(category-a)：沿用连接清单已有的中文定位失败提示。
      setMsg(`⚠️ 看板中暂时找不到任务 ${id}`);
    };
    setTimeout(locate, 100);
  };
  // rAF 节流（无 requestAnimationFrame 的极早期环境退化为 ~16ms 定时器）
  const raf = (cb) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : setTimeout(cb, 16));
  const caf = (id) => { try { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id); } catch { /* ignore */ } try { clearTimeout(id); } catch { /* ignore */ } };
  /** [v0.28] 坐标命中：连线交互走 document 捕获阶段监听（无捕获层，e.target 可能是任意元素）→ 统一用 elementsFromPoint 找卡片 */
  const cardAt = (x, y) => {
    try {
      const stack = document.elementsFromPoint(x, y) || [];
      return stack.find((n) => n?.getAttribute?.("data-goal-id")) ?? null;
    } catch { return null; }
  };
  /** [v0.27] 连线模式：记录光标（rAF 节流）→ 命中卡片即高亮 + 锚点提示 + 预览线 */
  const onLayerMove = (e) => {
    ptrRef.current = { x: e.clientX, y: e.clientY };
    if (rafRef.current) return;
    rafRef.current = raf(() => {
      rafRef.current = 0;
      const p = ptrRef.current;
      if (!p) return;
      setPointer(p);
      const el = cardAt(p.x, p.y);
      if (!el) { setHoverCard(null); restoreHover(); return; }
      const rect = el.getBoundingClientRect();
      const rel = (p.y - rect.top) / Math.max(1, rect.height);
      const kind = rel < 0.33 ? "start" : rel > 0.66 ? "end" : "mid";
      setHoverCard({ id: el.getAttribute("data-goal-id"), kind });
      paintHover(el, kind);
    });
  };
  const onLayerLeave = () => {
    setPointer(null);
    setHoverCard(null);
    restoreHover();
  };
  // [v0.27] 连线几何只在 links/tick 变化时重算（光标移动不再反复重测 DOM）
  const paths = React.useMemo(() => {
    const out = [];
    const route = (l, ra, rb) => {
      if (!ra || !rb) return null;
      const targetBelow = rb.top >= ra.top + Math.max(8, ra.height * 0.42);
      const targetAbove = ra.top >= rb.top + Math.max(8, rb.height * 0.42);
      if (l.kind === "start_to_start") {
        const a = { x: ra.left + ra.width / 2, y: ra.top }, b = { x: rb.left + rb.width / 2, y: rb.top };
        const archY = Math.min(ra.top, rb.top) - Math.max(18, Math.min(48, Math.abs(b.x - a.x) * 0.15));
        return { a, b, d: `M ${a.x} ${a.y} C ${a.x} ${archY}, ${b.x} ${archY}, ${b.x} ${b.y}` };
      }
      if (l.kind === "mid") {
        if (!targetBelow && !targetAbove) {
          const right = { x: ra.right, y: ra.top + ra.height / 2 }, left = { x: rb.left, y: rb.top + rb.height / 2 };
          const dx = Math.max(28, Math.abs(left.x - right.x) * 0.42);
          return { a: right, b: left, d: `M ${right.x} ${right.y} C ${right.x + dx} ${right.y}, ${left.x - dx} ${left.y}, ${left.x} ${left.y}` };
        }
        const side = Math.max(ra.right, rb.right) + 24;
        const a = { x: ra.right, y: ra.top + ra.height / 2 }, b = { x: rb.right, y: rb.top + rb.height / 2 };
        return { a, b, d: `M ${a.x} ${a.y} L ${side} ${a.y} L ${side} ${b.y} L ${b.x} ${b.y}` };
      }
      if (targetBelow) {
        const a = { x: ra.left + ra.width / 2, y: ra.bottom }, b = { x: rb.left + rb.width / 2, y: rb.top };
        const gap = Math.max(10, Math.min(28, (b.y - a.y) * 0.42));
        const y = a.y + gap;
        return { a, b, d: `M ${a.x} ${a.y} L ${a.x} ${y} L ${b.x} ${y} L ${b.x} ${b.y}` };
      }
      // 回折和同行均保持结束→开始端口，绕过目标侧边再从顶部进入。
      const a = { x: ra.left + ra.width / 2, y: ra.bottom }, b = { x: rb.left + rb.width / 2, y: rb.top };
      const side = ra.right < rb.left ? (ra.right + rb.left) / 2 : rb.right < ra.left ? (rb.right + ra.left) / 2 : Math.max(ra.right, rb.right) + 18;
      const y = a.y + 14, top = b.y - 14;
      return { a, b, d: `M ${a.x} ${a.y} L ${a.x} ${y} L ${side} ${y} L ${side} ${top} L ${b.x} ${top} L ${b.x} ${b.y}` };
    };
    for (const l of links) {
      const geometry = route(l, cardRect(l.from), cardRect(l.to));
      if (!geometry) continue;
      out.push({ ...l, ...geometry, color: AP_LINK_KINDS[l.kind]?.color ?? AP_LINK_KINDS.start.color });
    }
    return out;
  }, [links, tick]);
  // [v0.27] 卸载兜底：取消挂起的 rAF + 还原被高亮的卡片（不留样式污染）
  React.useEffect(() => () => {
    if (rafRef.current) caf(rafRef.current);
    restoreHover();
  }, []);

  // [v0.28] 新问题修复：连线模式退不出来（鼠标一直画笔、按钮点不到）。
  // 根因：原全屏点击捕获层（pointerEvents:auto, zIndex 6）盖住了包括头部工具条在内的所有东西，
  // portal 到 .dg-head 的「✖ 退出连线」按钮被压在下面点不到。
  // 改法：删掉全屏捕获层，改用 document 级捕获阶段监听（随连线模式挂/卸）：
  //   click：elementsFromPoint 命中 [data-goal-id] → preventDefault+stopPropagation 拦住卡片原有 onClick，
  //          走选起点/完成连线；未命中且有 pending → 取消 pending（不吞事件）；未命中且无 pending → 不动作。
  //   mousemove：悬停高亮/锚点提示/预览线（复用 onLayerMove，事件源换成 document）。
  // 光标：不再全屏 crosshair；挂模式时给 documentElement 设 data-ap-linking="1" 并注入一次性样式
  //   [data-ap-linking] [data-goal-id]{cursor:crosshair}（只对卡片生效，其它地方正常光标）。
  // 擦除模式不挂监听：「点线删除」由连线 SVG 自身的 onClick 完成，卡片/工具条保持正常交互。
  React.useEffect(() => {
    if (mode !== "link" || typeof document === "undefined") return undefined;
    try {
      if (!document.getElementById("dsh-graph-ap-linking-style")) {
        const s = document.createElement("style");
        s.id = "dsh-graph-ap-linking-style";
        s.textContent = "[data-ap-linking] [data-goal-id]{cursor:crosshair}";
        document.head.appendChild(s);
      }
      document.documentElement.setAttribute("data-ap-linking", "1");
    } catch { /* 极早期环境忽略 */ }
    const onClickDoc = (e) => {
      const el = cardAt(e.clientX, e.clientY);
      if (!el) {           // 空白处点击 = 取消已选起点；不吞事件（「✖ 退出连线」等按钮照常工作）
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (pending) { setPending(null); setMsg("已取消起点选择"); }
        return;
      }
      e.preventDefault(); // 拦住卡片原有 onClick（仅当点在目标卡片上）
      e.stopPropagation();
      if (owner.busy || !current()) return;
      const id = el.getAttribute("data-goal-id");
      const rect = el.getBoundingClientRect();
      const rel = (e.clientY - rect.top) / Math.max(1, rect.height);
      const kind = rel < 0.33 ? "start" : rel > 0.66 ? "end" : "mid";
      if (!pending) { setPending({ id, kind }); setMsg(`起点 ${id}（${AP_LINK_KINDS[kind].label}）→ 再点终点`); return; }
      if (pending.id === id) { setPending(null); setMsg("已取消起点选择"); return; }
      const resolved = resolveLinkPorts(pending, { id, kind });
      // i18n-keep(category-a)：明确兼容端口，避免中部误点形成实时连接。
      if (!resolved) { setMsg("请选择结束→开始，或中部→中部实时协作；Esc 退出"); return; }
      const body = { workspace, action: "add", ...resolved };
      owner.busy = true; ++owner.sequence; setBusy(true);
      fetch("/api/dsh-graph-autopilot/links", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
        .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
        .then(({ ok, d }) => {
          if (!current()) return;
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          if (!ok || d?.ok === false) { setMsg("❌ " + (d?.error ?? "连线失败")); return; }
          setLinks(Array.isArray(d.links) ? d.links : []);
          setMsg(`✅ 已建立 ${AP_LINK_KINDS[resolved.kind].label}：${resolved.from} → ${resolved.to}`);
          window.dispatchEvent(new CustomEvent("autopilot:links-changed"));
        })
        .catch((e2) => { if (current()) setMsg("❌ " + (e2?.message ?? "网络错误")); })
        .finally(() => { if (current()) { owner.busy = false; setBusy(false); setPending(null); } });
    };
    document.addEventListener("click", onClickDoc, true);
    document.addEventListener("mousemove", onLayerMove, true);
    document.addEventListener("mouseleave", onLayerLeave);
    return () => {
      document.removeEventListener("click", onClickDoc, true);
      document.removeEventListener("mousemove", onLayerMove, true);
      document.removeEventListener("mouseleave", onLayerLeave);
      // 退出连线模式/卸载：移除光标属性（被高亮卡片的原样式由上方 mode 副作用与卸载兜底还原）
      try { document.documentElement.removeAttribute("data-ap-linking"); } catch { /* ignore */ }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, pending, workspace]);

  const erase = (id, e) => {
    e.stopPropagation();
    if (!current() || owner.busy) return;
    owner.busy = true; ++owner.sequence; setBusy(true);
    fetch("/api/dsh-graph-autopilot/links", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace, action: "remove", id }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!current()) return;
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!ok || d?.ok === false) { setMsg("❌ " + (d?.error ?? "删除失败")); return; }
        setLinks(Array.isArray(d.links) ? d.links : []);
        setHoverLink((cur) => (cur === id ? null : cur)); // [v0.27] 被删的线不能继续悬停
        setMsg("🧽 已擦除一条连线");
        window.dispatchEvent(new CustomEvent("autopilot:links-changed"));
      })
      // i18n-keep(category-a)：擦除失败可见且解除忙状态。
      .catch(() => { if (current()) setMsg("❌ 擦除失败，请重试"); })
      .finally(() => { if (current()) { owner.busy = false; setBusy(false); } });
  };

  if (!workspace) return null;

  // [v0.27] 悬停卡片的三个锚点提示（上=开始 / 中=协作 / 下=结束）
  const hoverRect = hoverCard ? cardRect(hoverCard.id) : null;
  // [v0.27] 预览线：已选起点 → 光标（悬停到卡片时吸附到该卡片对应锚点，明确「会连到哪个部位」）
  const preview = (() => {
    if (mode !== "link" || !pending || !pointer) return null;
    const from = anchor(cardRect(pending.id), pending.kind, "from");
    if (!from) return null;
    const kind = AP_LINK_KINDS[pending.kind] ?? AP_LINK_KINDS.start;
    let to = pointer;
    let toKind = pending.kind;
    if (hoverCard) {
      const t = anchor(hoverRect, hoverCard.kind, "to");
      if (t) { to = t; toKind = hoverCard.kind; }
    }
    const c1 = { x: from.x, y: from.y + (pending.kind === "start" ? -40 : pending.kind === "end" ? 40 : 0) };
    const c2 = { x: to.x, y: to.y + (toKind === "start" ? 40 : toKind === "end" ? -40 : 0) };
    if (pending.kind === "mid") { c1.x = from.x + 40; c2.x = to.x - 40; }
    return { d: `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`, color: kind.color };
  })();

  // [v0.26] 工具条：挂进看板头部工具行（.dg-head，与 刷新/标签筛选/记忆/项目知识库/已归档 同一行）
  const toolbarEl = h("div", {
    className: "dg-links-toolbar",
    style: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", padding: "6px 8px", borderRadius: 8, background: "rgba(20,22,27,.55)", border: "1px solid rgba(140,145,155,.4)", fontSize: 11, marginLeft: 8, flexShrink: 1, minWidth: 0, maxWidth: "100%", boxSizing: "border-box", overflowWrap: "anywhere" },
  },
    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
    // i18n-keep(category-a)：连接清单及其操作按钮保持中文产品术语。
    h("span", { style: { fontWeight: 700 } }, "🔗 连线"),
    h("span", { style: AP_ROW_CHIP }, links.length + " 条"),
    h("button", { style: mode === "link" ? AP_ROW_PRIMARY : AP_ROW_BTN, onClick: () => setMode(mode === "link" ? "idle" : "link") }, mode === "link" ? "✖ 退出连线" : "✏️ 连线"),
    h("button", { style: mode === "erase" ? { ...AP_ROW_PRIMARY, background: "#c0392b", borderColor: "#c0392b" } : AP_ROW_BTN, onClick: () => setMode(mode === "erase" ? "idle" : "erase") }, mode === "erase" ? "✖ 退出擦除" : "🧽 橡皮擦"),
    h("button", { style: AP_ROW_BTN, "aria-expanded": connectionListOpen, onClick: () => setConnectionListOpen((v) => !v) }, connectionListOpen ? "▴ 收起清单" : "▾ 连接清单"),
    ...Object.entries(AP_LINK_KINDS).map(([k, v]) => h("span", { key: k, title: v.hint, style: { display: "inline-flex", gap: 4, alignItems: "center", opacity: 0.9 } },
      h("span", { style: { width: 12, height: 3, borderRadius: 2, background: v.color, display: "inline-block" } }), v.label)),
    mode === "link" ? h("span", { style: { opacity: 0.75 } }, "结束→开始：等交付后推进；开始→开始：同时起跑；中部→中部：实时并发；Esc 退出") : null,
    // i18n-keep(category-a)：连接清单里的来源、目标、类型和删除/空态文本为中文界面文案。
    connectionListOpen ? h("div", { role: "region", "aria-label": "连接清单", style: { display: "flex", flexBasis: "100%", flexWrap: "wrap", gap: 4, maxHeight: "min(28vh, 240px)", overflowY: "auto", alignContent: "flex-start", boxSizing: "border-box", minWidth: 0, paddingTop: 4, borderTop: "1px solid rgba(255,255,255,.12)" } },
      links.length ? links.map((l) => h("span", { key: l.id, style: { display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 6px", borderRadius: 6, background: "rgba(0,0,0,.24)" } },
        h("button", { type: "button", style: { ...AP_ROW_BTN, padding: "2px 5px", minHeight: 24, color: AP_LINK_KINDS[l.kind]?.color ?? "#fff" }, title: `定位任务 ${l.from}`, onClick: () => focusGoal(l.from) }, l.from),
        h("span", { style: { opacity: .7 } }, "→"),
        h("button", { type: "button", style: { ...AP_ROW_BTN, padding: "2px 5px", minHeight: 24, color: AP_LINK_KINDS[l.kind]?.color ?? "#fff" }, title: `定位任务 ${l.to}`, onClick: () => focusGoal(l.to) }, l.to),
        h("span", { style: { opacity: .72 } }, AP_LINK_KINDS[l.kind]?.label ?? l.kind),
        h("button", { type: "button", "aria-label": `删除连接 ${l.from} 到 ${l.to}`, style: { ...AP_ROW_BTN, padding: "2px 6px", minHeight: 24 }, disabled: busy, onClick: (e) => erase(l.id, e) }, "删除")
      )) : h("span", { style: { opacity: .7 } }, "暂无连接")) : null,
    msg ? h("span", { role: "status", style: { opacity: 0.9 } }, msg) : null,
    // i18n-keep(category-a)：刷新和处理中状态沿用本插件中文操作文案。
    h("button", { style: AP_ROW_BTN, disabled: busy, onClick: () => load() }, busy ? "处理中…" : "⟳ 刷新"),
  );
  const headEl = (typeof document !== "undefined") ? document.querySelector(".dg-head") : null;
  const toolbarNode = (headEl && typeof ReactDOM !== "undefined" && ReactDOM && typeof ReactDOM.createPortal === "function")
    ? ReactDOM.createPortal(toolbarEl, headEl)
    : null;

  return h("div", {
    "data-ap-links-layer": "",
    style: { position: "fixed", inset: 0, zIndex: 0, pointerEvents: "none" },
  },
    h("svg", { width: "100%", height: "100%", style: { position: "absolute", inset: 0, pointerEvents: "none" } },
      h("defs", null,
        h("mask", { id: "ap-card-content-mask", maskUnits: "userSpaceOnUse", x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
          h("rect", { width: "100%", height: "100%", fill: "white" }),
          ...Array.from(document.querySelectorAll("[data-goal-id]")).map((el, index) => {
            const r = el.getBoundingClientRect();
            return h("rect", { key: index, x: r.left + 1, y: r.top + 1, width: Math.max(0, r.width - 2), height: Math.max(0, r.height - 2), rx: 8, fill: "black" });
          })),
        ...Object.keys(AP_LINK_KINDS).map((k) => h("marker", {
          key: k, id: "ap-arrow-" + k, viewBox: "0 0 10 10", refX: 9, refY: 5,
          markerWidth: 6, markerHeight: 6, orient: "auto-start-reverse",
        }, h("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: (AP_LINK_KINDS[k] || AP_LINK_KINDS.start).color })))),
      paths.map((p) => {
        const hovered = mode === "erase" && hoverLink === p.id; // [v0.27] 橡皮擦悬停：加粗 + 变红
        return h("path", {
          key: p.id,
          d: p.d,
          mask: "url(#ap-card-content-mask)",
          stroke: hovered ? "#ff6b6b" : p.color,
          strokeWidth: mode === "erase" ? (hovered ? 6 : 3) : 2,
          strokeDasharray: p.kind === "mid" ? "6 4" : undefined,
          strokeLinecap: "round",
          fill: "none",
          markerEnd: `url(#ap-arrow-${p.kind})`,
          style: {
            pointerEvents: mode === "erase" ? "stroke" : "none",
            cursor: mode === "erase" ? "pointer" : "default",
            filter: hovered ? "drop-shadow(0 0 4px #ff6b6b)" : undefined,
          },
          onClick: mode === "erase" ? (e) => erase(p.id, e) : undefined,
          onMouseEnter: mode === "erase" ? () => setHoverLink(p.id) : undefined,
          onMouseLeave: mode === "erase" ? () => setHoverLink((cur) => (cur === p.id ? null : cur)) : undefined,
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        }, h("title", null, `${AP_LINK_KINDS[p.kind].label}：${p.from} → ${p.to}${mode === "erase" ? "（点此擦除）" : ""}`));
      }),
      // [v0.27] 橡皮擦悬停时在中点给出「点我删除」提示
      mode === "erase" && hoverLink && (() => {
        const p = paths.find((x) => x.id === hoverLink);
        if (!p) return null;
        return h("text", {
          x: (p.a.x + p.b.x) / 2, y: (p.a.y + p.b.y) / 2 - 10, textAnchor: "middle", fontSize: 11,
          fill: "#ff6b6b", stroke: "rgba(0,0,0,.55)", strokeWidth: 3, paintOrder: "stroke",
          style: { pointerEvents: "none" },
        }, "点我删除");
      })(),
      // [v0.27] 预览线：已选起点 → 光标 / 吸附锚点（虚线，同色）
      preview && h("path", {
        d: preview.d, mask: "url(#ap-card-content-mask)", stroke: preview.color, strokeWidth: 2, strokeDasharray: "6 4", fill: "none",
        opacity: 0.9, style: { pointerEvents: "none" },
      }),
      // [v0.27] 悬停卡片的三个锚点小圆点，并高亮「当前鼠标所在部位会选中的类型」
      hoverCard && hoverRect && ["start", "mid", "end"].map((k) => {
        const pt = anchor(hoverRect, k, pending ? "to" : "from");
        if (!pt) return null;
        const active = hoverCard.kind === k;
        return h("circle", {
          key: "ap-dot-" + k, cx: pt.x, cy: pt.y, r: active ? 6.5 : 4,
          fill: active ? AP_LINK_KINDS[k].color : "rgba(20,22,27,.72)",
          stroke: AP_LINK_KINDS[k].color, strokeWidth: active ? 2.5 : 1.5, opacity: active ? 1 : 0.75,
          style: { pointerEvents: "none" },
        });
      }),
      // [v0.27] 跟随光标显示当前会建立的连接类型
      mode === "link" && hoverCard && pointer && h("text", {
        x: pointer.x + 12, y: pointer.y - 10, fontSize: 11, fill: AP_LINK_KINDS[hoverCard.kind].color,
        stroke: "rgba(0,0,0,.55)", strokeWidth: 3, paintOrder: "stroke",
        style: { pointerEvents: "none" },
      }, AP_LINK_KINDS[hoverCard.kind].label),
    ),
    // [v0.28] 原全屏点击捕获层已删除：它（pointerEvents:auto, zIndex 6）会盖住包括头部工具条在内的所有元素，
    // 导致 portal 到 .dg-head 的「✖ 退出连线 / ✖ 退出擦除」按钮点不到（连线模式退不出来）。
    // 连线交互改为 document 捕获阶段监听（见上方 useEffect）；本层只剩连线 SVG（pointerEvents:none，
    // 不遮挡任何点击），擦除模式的「点线删除」由每条连线自身的 onClick 承担，不受影响。
    // 工具条：**放进看板自身的头部工具行**（.dg-head，与 刷新/标签筛选/记忆/项目知识库/已归档 同一行），
    // 用 ReactDOM.createPortal 挂进去；极早期（头部还没渲染）时退化为层内展示。
    // 头部已存在 → portal 到工具行；否则退化为层内展示
    headEl ? toolbarNode : toolbarEl,
  );
}

>>>ESM-EXPORTS-START>>>
// 仅 node --test / 静态检查用；浏览器 bundle 由 build-client.sh 剥离本块。
export { AutopilotPanel, TemplateLane, TrashLane, LanePromptEditor, LinksLayer, apDragStart, apDragEnd, apAdoptIntoLane, apArchiveGoal };
<<<ESM-EXPORTS-END<<<
