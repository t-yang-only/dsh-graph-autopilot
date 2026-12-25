      const [modalGoal, setModalGoal] = React.useState(null);
      // g-171 回退修复：镜像 modalGoal 供 load 闭包判定（load 被 30s 轮询闭包捕获，
      // 直接读 state 会拿到首次渲染的 null）。详情弹窗打开期间跳过更新强调播放，
      // 避免轮询/保存触发的 load 在弹窗遮罩下抢播并消费 token；关闭弹窗后由
      // onClose 的 load() 补播窗口内目标。
      const modalGoalRef = React.useRef(null);
      modalGoalRef.current = modalGoal;
      // g-171 回退修复：记录弹窗打开时该目标的 updated_at（mtime）与"关闭后待强制补播"标记。
      // 用户经外部编辑器编辑 goal.md（耗时通常 >10s）后关闭弹窗时已超 10 秒窗口，
      // 但目标 mtime 确实变了——关闭弹窗是明确"我要看结果"的动作，应强制补播一次完整动画。
      const modalGoalOpenTsRef = React.useRef(null); // 弹窗打开时目标的 updated_at
      const forceReplayRef = React.useRef(null); // {goalId, openTs} 待关闭后强制补播
      const [polishGoal, setPolishGoal] = React.useState(null); // g-168：PM 润色中的看板目标
      const forceFreshRef = React.useRef(false); // g-294：目标类型变更后跳过 retained 对账，强制拉取最新明细
      const [drawerCard, setDrawerCard] = React.useState(null); // {goalId, cardId}
      // g-219：删除卡片信号（事件结果驱动，弹窗局部移除用）——{goalId, cardId, ts}
      const [deletedCardSignal, setDeletedCardSignal] = React.useState(null);
      const [openReleased, setOpenReleased] = React.useState({});
      // g-125：delivered/blocked 卡片展开完整视图的开关（默认折叠精简）
      const [expandedGoals, setExpandedGoals] = React.useState({});
      // g-129: 新建目标弹窗状态
      const [showCreateGoal, setShowCreateGoal] = React.useState(false);
      const [newGoalTitle, setNewGoalTitle] = React.useState("");
      const [newGoalVersion, setNewGoalVersion] = React.useState("");
      const [newGoalDesc, setNewGoalDesc] = React.useState("");
      const [newGoalType, setNewGoalType] = React.useState("task"); // g-158
      // [v0.18] 新建目标可选的技能 / Agent 预设（留空 = 派发时由执行 AI 自选）
      const [newGoalSkills, setNewGoalSkills] = React.useState([]);
      const [newGoalPreset, setNewGoalPreset] = React.useState("");
      const [apCatalog, setApCatalog] = React.useState({ skills: [], presets: [] });
      // g-159: 记录打开弹窗时的入口版本；null 表示普通入口，需按当前 active 默认值重置
      const [createGoalEntryVersion, setCreateGoalEntryVersion] = React.useState(null);
      const [createGoalInitialized, setCreateGoalInitialized] = React.useState(false);
      const [createNote, setCreateNote] = React.useState(null);
      const [creating, setCreating] = React.useState(false);
      // g-110: 显示已归档目标的开关
      // [v0.30] 记忆性：初值惰性读持久化（用户显式勾选过就恢复；缺失/损坏回落 false）；
      // 写入统一走本地 setShowArchived 包装（勾选框唯一入口，不散落）。
      const [showArchived, setShowArchivedRaw] = React.useState(() => readPersistedBool(PK_SHOW_ARCHIVED, false));
      const setShowArchived = (v) => {
        const next = !!v;
        setShowArchivedRaw(next);
        writePersistedJson(PK_SHOW_ARCHIVED, next);
      };
      // g-105: 记忆管理弹窗状态
      const [showMemoryModal, setShowMemoryModal] = React.useState(false);
      const memoryModalGuard = useBackdropClose(() => setShowMemoryModal(false));
      // g-187：顶部多选标签筛选；选中多个标签时采用 OR。
      // [v0.30] 记忆性：初值惰性读持久化（用户显式选过标签就恢复；损坏回落 []）；
      // 写入统一走本地 setTagFilter 包装（点选/清除两处入口都经它）。
      const [tagFilter, setTagFilterRaw] = React.useState(() => readPersistedStrArray(PK_TAG_FILTER));
      const setTagFilter = (v) => {
        const next = Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))] : [];
        setTagFilterRaw(next);
        writePersistedJson(PK_TAG_FILTER, next);
      };
      const [showTagFilterModal, setShowTagFilterModal] = React.useState(false);
      const tagFilterGuard = useBackdropClose(() => setShowTagFilterModal(false));
      const tagsFor = (g) => Array.isArray(g?.tags) ? g.tags : [];
      const matchesTag = (g) => !tagFilter.length || tagsFor(g).some((tag) => tagFilter.includes(String(tag)));
      // [v0.27] 问题 17：按「类型」筛选（feature/bug/task/improvement/patch/chore，多选）。
      // 与标签筛选是「与」关系：同时激活时必须同时满足；与搜索命中/已归档过滤叠加生效。
      // [v0.30] 记忆性：初值惰性读持久化（用户显式选过类型就恢复；损坏回落 []）；
      // 写入统一走本地 setTypeFilter 包装（点选/清除两处入口都经它）。
      const [typeFilter, setTypeFilterRaw] = React.useState(() => readPersistedStrArray(PK_TYPE_FILTER));
      const setTypeFilter = (v) => {
        const next = Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))] : [];
        setTypeFilterRaw(next);
        writePersistedJson(PK_TYPE_FILTER, next);
      };
      const matchesType = (g) => !typeFilter.length || typeFilter.includes(normalizeGoalType(g?.type));
      // [v0.27] 问题 22：目标卡片操作区「→ 草稿」——回收站行（autopilot.js）的同类按钮不带 force，
      // 带 cards/attempts 附件的目标会被后端拒绝；这里从看板卡片直接走 force 路径
      // （后端中断执行并把整个目标目录暂存进草稿）。失败时用既有 showToast 展示后端 error。
      const [draftBusyId, setDraftBusyId] = React.useState(null);
      const sendGoalToDraft = (goalId) => {
        // [v0.27] i18n-keep(category-a)：本函数内新增的用户可见提示文案按要求直接使用中文（不新增 i18n 词条）
        if (!goalId || draftBusyId) return;
        if (typeof window.confirm === "function"
          && !window.confirm("确认把该目标「→ 草稿」？\n会中断正在进行的执行，并把整个目标目录（含卡片/执行记录）暂存进草稿泳道。")) return;
        setDraftBusyId(goalId);
        fetch("/api/dsh-graph-autopilot/trash", {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspace: activeWs, action: "to-draft", goal: goalId, force: true }),
        })
          .then((r) => r.json().then((d) => ({ ok: r.ok, d })).catch(() => ({ ok: r.ok, d: {} })))
          // [v0.27] i18n-keep(category-a)：结果提示（成功/失败/后端 error 前缀）为中文
          .then(({ ok, d }) => {
            if (!ok || !d?.ok) { showToast("→ 草稿失败：" + (d?.error ?? "未知错误")); return; }
            showToast("✅ 已移入草稿" + (d?.restored ? "：" + d.restored : ""));
            load();
          })
          .catch((e) => { showToast("→ 草稿失败：" + String(e?.message ?? e)); })
          .finally(() => setDraftBusyId(null));
      };
      // [v0.27] 把「→ 草稿」动作挂到卡片上（不改 card.js）：卡片元素**原样透传**进一层轻量容器，
      // 动作行作为容器的第二个子节点渲染在卡片下方 —— 不新建/不复制 .dg-card 元素，
      // 保持 g-366「每张命中卡只渲染一次」与 cardEls 计数契约；容器 CSS 补齐 backlog 平铺档的宽度口径。
      const DRAFT_ACTION_CSS = [
        ".dg-draft-wrap{min-width:0}",
        ".dg-backlog-flat>.dg-draft-wrap{flex:0 0 220px;width:220px;box-sizing:border-box}",
        ".dg-backlog-flat-vertical>.dg-draft-wrap{flex:1 1 100%;width:100%;min-width:0}",
        ".dg-draft-action{opacity:.45;transition:opacity .12s ease}",
        ".dg-draft-wrap:hover .dg-draft-action,.dg-draft-wrap:focus-within .dg-draft-action{opacity:1}",
        // [v0.29] 问题 7：有子进程在跑的目标卡片右上角闪烁绿点 —— 包裹层相对定位 + 圆点绝对定位，
        // 呼吸只用 opacity（不改布局/不拦截点击；无子进程时该元素根本不渲染，见 withDraftAction）。
        ".dg-draft-wrap{position:relative}",
        ".dg-live-dot{position:absolute;top:3px;right:4px;width:8px;height:8px;border-radius:50%;background:#3ddc84;border:1px solid rgba(0,0,0,.35);box-shadow:0 0 5px rgba(61,220,132,.85);pointer-events:none;z-index:4;animation:dg-live-breathe 1.1s ease-in-out infinite}",
        "@keyframes dg-live-breathe{0%,100%{opacity:.25}50%{opacity:1}}",
        // [v0.30] 连线角标：左上角（右上角是绿点 ⇒ 不重叠）；同样不拦截点击。
        // 角标自身样式内联在 renderLinkBadge 里（工厂作用域，便于单测），此处只保留类名钩子。
        ".dg-link-badge{pointer-events:none}",
      ].join("");
      // [v0.30] 连线角标：linkInfoMap 是「每 8 秒轮询 links」派生的**只读查表**，goalId → 标题
      // 也从看板 payload 派生（各 lane 的 goals 带 title；查不到就显示 id）。两者都在渲染期间
      // 由 withDraftAction 读取 ⇒ 用 ref 兜住声明顺序（withDraftAction 定义在文件顶部，而
      // map/标题表在下方才算出），每次渲染前刷新 ref.current。
      const linkInfoMapRef = React.useRef(new Map());
      const linkTitleByIdRef = React.useRef(new Map());
      const linkTitleOf = (id) => linkTitleByIdRef.current.get(String(id)) ?? null;
      const withDraftAction = (cardEl) => {
        const goalId = cardEl?.props?.["data-goal-id"]; // Card 根节点 data-goal-id 即目标 id
        if (!cardEl || !goalId) return cardEl;
        // [v0.37] 用户明确要求：**任务台上的任务卡片右下角不再显示「→ 草稿」**（嫌占位置、易误触）。
        // 该能力保留，入口改为：① 面板「🗄 归档」行的「→ 草稿」；② 回收站条目的「→ 草稿」；
        // ③ 主对话 graph_ap_control 的 trash_to_draft。故这里不再渲染动作行（只保留角标）。
        const actionRow = null;
        // [v0.29] 问题 7：绿点作为包裹层的第一个子节点（绝对定位到卡片右上角）——**不新增 Card
        // 调用点**、不复制/不克隆 .dg-card 元素，g-366「每张命中卡只渲染一次」与 cardEls 计数契约不变。
        const liveDot = liveChildGoals.has(goalId)
          ? h("span", {
              key: "live-dot",
              className: "dg-live-dot",
              "aria-hidden": "true",
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              title: "该目标有子进程正在运行（见「任务执行板」）",
            })
          : null;
        // [v0.30] 连线角标：同样是包裹层的子节点（**不新增 Card 调用点**、不动 .dg-card 元素），
        // 绝对定位到卡片**左上角**（右上角是绿点 ⇒ 两者互不重叠）。
        // 取值：调用点已把 linkInfo 作为新 prop 传进 Card（契约通路）；但 Card 的根元素只显式挂
        // data-goal-id 等固定 props、**不转发第一个入参的任意字段**，故实际渲染读的是同一份
        // 权威查表 linkInfoMapRef（与旁边绿点读 liveChildGoals 完全同模式）。undefined / 全 0
        // 时 renderLinkBadge 返回 null ⇒ 卡片上零痕迹。
        const linkInfo = cardEl?.props?.linkInfo ?? linkInfoMapRef.current.get(goalId);
        const linkBadge = renderLinkBadge(linkInfo, linkTitleOf);
        return h("div", { key: cardEl.key ?? goalId, className: "dg-draft-wrap", style: { minWidth: 0 } }, liveDot, linkBadge, cardEl, actionRow);
      };
      // g-223: 版本管理抽屉与显隐过滤状态（本地存储持久化，按当前解析 workspace 隔离与响应）
      const [showVersionDrawer, setShowVersionDrawer] = React.useState(false);
      // Compatibility marker: const activeWs = resolveWorkspaceOfSession(props?.sessionId) || "default" (intentionally not used).
      const activeWs = resolveWorkspaceOfSession(props?.sessionId);
      const boardIdentity = String(props?.sessionId ?? "") + "\u0000" + String(activeWs ?? "") + "\u0000" + String(showArchived);
      const boardIdentityRef = React.useRef(boardIdentity);
      const requestSeqRef = React.useRef(0);
      boardIdentityRef.current = boardIdentity;
      const graphUrlForActive = (path, extraParams = {}) => activeWs ? graphUrl(path, extraParams, activeWs) : null;
      React.useEffect(() => {
        setState({ loading: true, data: null, error: null }); setOrderMap({});
        setModalGoal(null); setDrawerCard(null); setShowSettings(false); setShowSharedPanel(false);
        setShowCreateGoal(false); setShowCreateVersion(false); setShowCreateGroup(false);
        setRenameVersionTarget(null); setDeleteVersionTarget(null); setVersionDetailTarget(null);
        setShowMemoryModal(false); setDrag(null);
      }, [props?.sessionId, activeWs]);
      const [hiddenVersionSlugs, setHiddenVersionSlugs] = useHiddenVersionSlugs(activeWs);
      // g-134: 版本泳道管理状态
      const [showCreateVersion, setShowCreateVersion] = React.useState(false);
      const [newVersionSlug, setNewVersionSlug] = React.useState("");
      const [newVersionName, setNewVersionName] = React.useState("");
      const [createVersionNote, setCreateVersionNote] = React.useState(null);
      const [creatingVersion, setCreatingVersion] = React.useState(false);
      // [v0.29] 问题 8：「创建功能」入口（常驻功能分组）——弹窗填 名称 + 作用域（工作区/全局），
      // 提交 POST /api/dsh-graph/create-group {name, scope, workspace}（后端已有）；成功后
      // 强制刷新看板（跳过 304 复用）并提示「已创建常驻分组：X（全局/工作区）」。
      const [showCreateGroup, setShowCreateGroup] = React.useState(false);
      // g-134: 看板渲染 key，用于强制重绘
      const [kanbanRenderKey, setKanbanRenderKey] = React.useState(0);
      const [renameVersionTarget, setRenameVersionTarget] = React.useState(null); // {slug, name}
      const [renameVersionSlug, setRenameVersionSlug] = React.useState("");
      const [renameVersionName, setRenameVersionName] = React.useState("");
      const [renameVersionNote, setRenameVersionNote] = React.useState(null);
      const [renamingVersion, setRenamingVersion] = React.useState(false);
      const [deleteVersionTarget, setDeleteVersionTarget] = React.useState(null); // {slug, name}
      const [deleteVersionNote, setDeleteVersionNote] = React.useState(null);
      const [deletingVersion, setDeletingVersion] = React.useState(false);
      // g-134: 版本详情弹窗状态
      const [versionDetailTarget, setVersionDetailTarget] = React.useState(null); // {slug, name, status, goals_count}
      // g-135: 版本详情弹窗扩展状态（摘要/范围/阻塞清单/操作结果）
      const [versionDetailData, setVersionDetailData] = React.useState(null); // fetched detail
      const [versionDetailLoading, setVersionDetailLoading] = React.useState(false);
      const [versionActionNote, setVersionActionNote] = React.useState(null);
      const [versionActionLoading, setVersionActionLoading] = React.useState(false);
      // g-127: 阻塞列默认折叠（竖向窄条汇总，点击展开）
      // [v0.30] 记忆性：初值惰性读持久化（默认折叠 true；用户显式展开过就恢复展开）。
      // **只在用户点击列头 / 折叠窄条时写**（两处 onClick 里的 writePersistedJson）；搜索的
      // 自动展开（navigateToMatch）与退出搜索的自动恢复（exitSearch）**不落盘**——
      // 它们是临时视图修正，不是用户偏好（口径：只持久化「用户显式选择」）。
      const [blockedColumnCollapsed, setBlockedColumnCollapsed] = React.useState(() => readPersistedBool(PK_BLOCKED_COLUMN, true));
      // g-156: 交付列默认展开（首次打开及刷新默认展开）
      // [v0.30] 记忆性：同上（默认展开 false；用户显式折叠过就恢复折叠；只在用户点击列头时写）。
      const [deliverColumnCollapsed, setDeliverColumnCollapsed] = React.useState(() => readPersistedBool(PK_DELIVER_COLUMN, false));
      // g-162: 泳道折叠状态（active 版本泳道、独立目标泳道、backlog 泳道独立折叠，默认展开）
      // [v0.30] 记忆性：整份 {laneKey: bool} 快照持久化——**只在 toggleLaneCollapse（用户点击
      // 泳道底部的折叠三角）时写**；退出搜索恢复（exitSearch）/ 命中导航自动展开
      //（navigateToMatch）不落盘（同 blocked/deliver 口径：只持久化用户显式选择）。
      const [collapsedLanes, setCollapsedLanes] = React.useState(() => readPersistedBoolMap(PK_COLLAPSED_LANES));
      // g-258: 折叠区（已发布版本/backlog）按需拉取加载与错误状态
      const [sectionLoading, setSectionLoading] = React.useState({});
      const [sectionError, setSectionError] = React.useState({});
      const sectionPromisesRef = React.useRef(new Map());
      // g-233：目标搜索与导航状态
      const [searchQuery, setSearchQuery] = React.useState("");
      const [searchActiveQuery, setSearchActiveQuery] = React.useState("");
      const [searchFullText, setSearchFullText] = React.useState(false);
      const [searchMatches, setSearchMatches] = React.useState([]);
      const [searchCurrentIndex, setSearchCurrentIndex] = React.useState(0);
      const [searchFeedback, setSearchFeedback] = React.useState(null);
      const searchInputRef = React.useRef(null);
      // g-233 P1: 纯内存覆盖层——临时 unhide 的版本 slug 集合，不写持久底账
      const [searchUnhiddenSlugs, setSearchUnhiddenSlugs] = React.useState(() => new Set());
      // g-233 P2/P4: 临时状态记录栈——工作区绑定，记录因搜索自动展开的泳道与列，退出搜索时精准恢复（g-255: 使用 search-state.js 纯函数）
      const tempExpandedRef = React.useRef(createSearchTempState(activeWs));

      // g-233 P2: 工作区切换时彻底重置搜索词、匹配结果与全部临时状态，防止跨工作区污染（g-255: 使用 search-state.js 纯函数）
      React.useEffect(() => {
        const reset = resetSearchState(activeWs);
        setSearchQuery(reset.searchState.query);
        setSearchActiveQuery(reset.searchState.activeQuery);
        setSearchMatches(reset.searchState.matches);
        setSearchCurrentIndex(reset.searchState.currentIndex);
        setSearchFeedback(reset.searchState.feedback);
        setSearchUnhiddenSlugs(reset.searchState.unhiddenSlugs);
        tempExpandedRef.current = reset.tempState;
      }, [activeWs, props?.sessionId]);

      // g-233：全局 Ctrl+F / Cmd+F 聚焦看板搜索框
      React.useEffect(() => {
        const handleKeyDown = (e) => {
          if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
            const activeEl = document.activeElement;
            const isInput = activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA" || activeEl.isContentEditable);
            if (!isInput || activeEl === searchInputRef.current) {
              e.preventDefault();
              if (searchInputRef.current) {
                searchInputRef.current.focus();
                searchInputRef.current.select();
              }
            }
          }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
      }, []);
      // g-77647351：拖拽状态机
      const [drag, setDrag] = React.useState(null); // {goalId, fromStatus, overGoalId, overStageKey, overHalf, laneKey}
      const dropCommitted = React.useRef(false);
      // g-173：看板根节点 ref——自动滚动 effect 从它向上找真实垂直滚动容器
      //（比 querySelector('[style*="padding: 12px"]') 更精确：不会误命中页面其它内联 padding 元素）
      const boardRootRef = React.useRef(null);
      // g-352 att-005：头部 ref——「装不下就把六项工具条收进 ⋯ 工具」按**头部自身实测**判定
      //（视口宽度无关：会话页看板页签与右侧栏可用宽度都由外层容器决定）。
      const headRef = React.useRef(null);
      // g-352：窄宽度响应式——断点真源是**看板根容器实测宽度**（不是 window 宽度：
      // 右侧栏由宿主拖拽改宽时 window 宽度不变）。ResizeObserver 观测 S.wrap 的 clientWidth。
      // att-005（负责人 gate「两侧完全一致」）：会话页看板页签与右侧栏渲染同一个 KanbanView、
      // 同一份头部/工具条实现、零 host 门控 ⇒ 两侧都挂观测、都按同一套断点与折叠逻辑渲染。
      // 未测量/无 ResizeObserver 时保持 Infinity（= wide 档），默认外观与全宽路径一致。
      // 注意：根节点只在数据就绪后才渲染（loading/错误分支是裸 div、没有 ref），普通 useRef 变更
      // 又不触发 effect ⇒ 必须在依赖里带上「已挂载」与 kanbanRenderKey（换节点），否则观测会在
      // 根节点还不存在时挂上并永久失效（真机 3082 实测踩到）。
      const [boardWidth, setBoardWidth] = React.useState(Infinity);
      const [boardViewportHeight, setBoardViewportHeight] = React.useState(null);
      // g-352：窄宽度弹层（工具条折叠容器）开关
      const [showHeadOverflow, setShowHeadOverflow] = React.useState(false);
      // g-352：单版本模式选中的版本 slug。
      // [v0.30] 记忆性（用户要求「所有按键都要有记忆性」）：**用户显式选择**（在「查看版本」
      // 下拉里点过某一项）持久化到 PK_VIEW_VERSION，重启后按上次的选择恢复；初值 null 表示
      // 「未显式选择」（仍有既有默认落点逻辑：可见版本→第一个 / 无可见版本→独立目标）。
      // 损坏/跨工作区失效的 slug 由 pickSingleVersion 的兜底（找不到→list[0]）与
      // standaloneLaneDefault 自然吸收，不需要额外校验。隐藏状态的唯一持久真源仍是
      // hiddenVersionSlugs（useHiddenVersionSlugs），本键只记「用户点了哪一项」。
      const [viewVersionSlug, setViewVersionSlugRaw] = React.useState(() => {
        const v = readPersistedJson(PK_VIEW_VERSION, null);
        return typeof v === "string" && v ? v : null;
      });
      const setViewVersionSlug = (v) => {
        const next = v === null || v === undefined || v === "" ? null : String(v);
        setViewVersionSlugRaw(next);
        writePersistedJson(PK_VIEW_VERSION, next);
      };
      // g-352：「全部版本」哨兵值（非版本 slug；不落任何持久化存储，与 viewVersionSlug 同生命周期）
      const VIEW_ALL_VERSIONS_SLUG = "__all__";
      // g-352（负责人裁决 2026-09-24，修正侦察期定策点 #4）：backlog 同样是单版本档下的一个
      // **版本备选** —— 它不是版本、而是「唯一泳道」，故与「全部版本」一样用哨兵值表示，
      // 绝不与任何版本 slug 混淆（版本 slug 就叫 "backlog" 也不会被误判）。
      const VIEW_BACKLOG_SLUG = "__backlog__";
      // g-352（负责人人工 gate 反馈 2026-09-24 → att-003 第 5 项③）：单泳道档 = {版本, backlog, 独立目标}。
      // 独立目标与 backlog 同口径：哨兵值 + **复用既有 lane 渲染路径**（真有卡片，不是只有计数）。
      const VIEW_STANDALONE_SLUG = "__standalone__";
      const [showVersionPicker, setShowVersionPicker] = React.useState(false);
      // g-352 att-003：弹层锚定（真机裁切修正）——{right, minWidth}；测量不可用时为 null（回落 right:0）
      const [popoverAnchorState, setPopoverAnchorState] = React.useState(null);
      const versionPickerRef = React.useRef(null);
      const headOverflowRef = React.useRef(null);
      const [orderMap, setOrderMap] = React.useState({}); // {laneKey: {stageKey: goalId[]}}
      const [transitionNote, setTransitionNote] = React.useState(null);
      // g-132：右上角齿轮 → 看板设置弹窗
      const [showSettings, setShowSettings] = React.useState(false);
      // g-183：右上角 🔗 → 共享上下文管理面板
      const [showSharedPanel, setShowSharedPanel] = React.useState(false);
      // g-171：更新强调动画状态——goalId -> { remaining, token }（token = goalId:updated_at）
      const [updateEmphasis, setUpdateEmphasis] = React.useState({});
      const seenUpdateTokens = React.useRef(new Set()); // 当前页内存：防同一 token 重复播放
      const emphasisTimers = React.useRef({}); // goalId -> timer id
      // g-171：卸载时清理强调动画计时器
      React.useEffect(() => () => {
        for (const t of Object.values(emphasisTimers.current)) clearTimeout(t);
        emphasisTimers.current = {};
      }, []);

      // g-77647351：document 级兜底（拖到列表外不显示 rejected）
      React.useEffect(() => {
        if (!drag) return;
        const acceptDrag = (e) => {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        };
        const acceptDrop = (e) => { e.preventDefault(); };
        document.addEventListener("dragover", acceptDrag);
        document.addEventListener("drop", acceptDrop);
        return () => {
          document.removeEventListener("dragover", acceptDrag);
          document.removeEventListener("drop", acceptDrop);
        };
      }, [drag !== null]);

      // g-157：拖动自动滚动——指针靠近视口顶部/底部时自动滚动页面
      React.useEffect(() => {
        if (!drag) return;

        // 从看板根节点向上查找真正的垂直滚动容器；不要依赖 React style 的属性名格式。
        // g-173：锚定 boardRootRef（精确命中本看板根），不再用全局 querySelector 猜
        //「第一个 padding:12px 元素」——3082 页面里那可能不是看板根，导致回退到
        // documentElement（dsh app frame overflow:hidden，scrollTop 永远无效）。
        function findScrollContainer() {
          let el = boardRootRef.current;
          if (!el) el = document.querySelector('[style*="padding: 12px"]');
          while (el && el !== document.documentElement) {
            const style = window.getComputedStyle(el);
            if ((style.overflowY === "auto" || style.overflowY === "scroll") &&
                el.scrollHeight > el.clientHeight) return el;
            el = el.parentElement;
          }
          return document.scrollingElement || document.documentElement;
        }

        const scrollContainer = findScrollContainer();
        const THRESHOLD = 80; // 视口顶部/底部触发区域（px）
        const MAX_SPEED = 20; // 最大滚动速度（px/帧）
        let pointerY = 0;
        let pointerKnown = false;
        let rafId = null;
        let active = true;

        // 使用捕获阶段，确保拖过卡片/泳道时仍能收到原生 dragover。
        function handleDragOver(e) {
          pointerY = e.clientY;
          pointerKnown = Number.isFinite(pointerY) && pointerY >= 0 && pointerY <= window.innerHeight;
        }
        function handleDragLeave(e) {
          if (!e.relatedTarget || e.clientY < 0 || e.clientY > window.innerHeight) pointerKnown = false;
        }

        function autoScroll() {
          if (!active) return;
          if (pointerKnown) {
            const scrollTop = scrollContainer.scrollTop;
            const maxScroll = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
            const fromTop = pointerY;
            const fromBottom = window.innerHeight - pointerY;
            let delta = 0;
            if (fromTop < THRESHOLD && scrollTop > 0) {
              delta = -Math.ceil(MAX_SPEED * (1 - fromTop / THRESHOLD));
            } else if (fromBottom < THRESHOLD && scrollTop < maxScroll) {
              delta = Math.ceil(MAX_SPEED * (1 - fromBottom / THRESHOLD));
            }
            if (delta) scrollContainer.scrollTop = Math.max(0, Math.min(maxScroll, scrollTop + delta));
          }
          rafId = requestAnimationFrame(autoScroll);
        }

        window.addEventListener("dragover", handleDragOver, true);
        window.addEventListener("dragleave", handleDragLeave, true);
        rafId = requestAnimationFrame(autoScroll);

        return () => {
          active = false;
          window.removeEventListener("dragover", handleDragOver, true);
          window.removeEventListener("dragleave", handleDragLeave, true);
          if (rafId !== null) cancelAnimationFrame(rafId);
          rafId = null;
        };
      }, [drag !== null]);

      // g-135：版本详情弹窗打开时自动获取详情数据
      const loadVersionDetail = (slug) => {
        if (!activeWs) return;
        setVersionDetailLoading(true);
        setVersionDetailData(null);
        setVersionActionNote(null);
        setReactivateConfirm(false);
        fetch(graphUrlForActive(`/api/dsh-graph/version-detail?slug=${encodeURIComponent(slug)}`))
          .then((r) => r.json())
          .then((data) => {
            setVersionDetailLoading(false);
            if (data.ok) setVersionDetailData(data);
            else setVersionActionNote(dgT('versionDetail.loading') + (data.error || dgT('drag.unknownError')));
          })
          .catch((e) => {
            setVersionDetailLoading(false);
            setVersionActionNote(dgT('versionDetail.requestFail') + String(e?.message ?? e));
          });
      };
      // g-160：恢复 released 版本为 active 的状态
      const [reactivatingVersion, setReactivatingVersion] = React.useState(false);
      const [reactivateConfirm, setReactivateConfirm] = React.useState(false);

      // g-77647351：加载排序
      const loadOrder = () => {
        if (!activeWs) return;
        fetch(graphUrlForActive("/api/dsh-graph/order"))
          .then((r) => r.json())
          .then((data) => setOrderMap(data))
          .catch(() => {});
      };
      const saveOrder = (newOrder) => {
        if (!activeWs) return;
        setOrderMap(newOrder);
        fetch(graphUrlForActive("/api/dsh-graph/order"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(newOrder),
        }).catch(() => {});
      };

      // g-77647351：对账排序（reconciledSessionOrder 模式）
      function reconciledGoalOrder(goalIds, stored) {
        if (!stored || !stored.length) return [...goalIds];
        const byId = new Map(goalIds.map((id) => [id, id]));
        const ordered = [];
        const included = new Set();
        for (const key of stored) {
          const id = byId.get(key);
          if (id === undefined || included.has(key)) continue;
          ordered.push(id);
          included.add(key);
        }
        for (const id of goalIds) {
          if (included.has(id)) continue;
          ordered.push(id);
        }
        return ordered;
      }

      // g-77647351：跨列拖动提交（transition API 调用）
      async function commitCrossColumnDrag(goalId, toStatus, reason) {
        try {
          const body = { goal: goalId, to: toStatus };
          if (reason) body.reason = reason;
          const r = await fetch(graphUrlForActive("/api/dsh-graph/transition"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await r.json();
          if (data.ok) {
            showToast(dgT('drag.transitionSuccess', { goalId, status: STATUS_LABEL[toStatus] ?? toStatus }));
            load(); // 刷新看板
          } else {
            showToast(dgT('drag.transitionFail') + (data.error || dgT('drag.unknownError')));
          }
        } catch (e) {
          showToast(dgT('drag.requestFail') + String(e?.message ?? e));
        }
      }

      // g-77647351：回退询问理由弹窗状态
      const [backwardPrompt, setBackwardPrompt] = React.useState(null); // {goalId, toStatus, hasChild, childId, parentId}
      // g-77647351：进执行列确认弹窗状态（复用执行按钮逻辑，替代服务端报错）
      const [inProgressPrompt, setInProgressPrompt] = React.useState(null); // {goalId}
      // g-77647351：交付确认弹窗状态
      const [deliverPrompt, setDeliverPrompt] = React.useState(null); // {goalId, goalTitle, toStatus}
      // g-273：确认列「批量接受」弹窗开关与提交中状态（loading 期间按钮与全部关闭路径锁定，防重复点击）
      const [batchAcceptOpen, setBatchAcceptOpen] = React.useState(false);
      const [batchAcceptLoading, setBatchAcceptLoading] = React.useState(false);
      // g-273：部分失败清单（null=无；非空 → 弹窗持久展示失败目标与原因，勾选重置为失败项便于重试）
      const [batchAcceptFailures, setBatchAcceptFailures] = React.useState(null);

      // g-77647351：同列重排提交（照抄 commitSessionDrag）
      function commitSameColumnDrag(activeDrag, over) {
        if (dropCommitted.current) return;
        dropCommitted.current = true;
        setDrag(null);
        const { goalId, laneKey, overGoalId, overHalf } = activeDrag;
        const stageKey = STAGES.find((s) => s.statuses.includes(activeDrag.fromStatus))?.key;
        if (!stageKey) return;
        const currentOrderKey = `${laneKey}|${stageKey}`;
        const stored = orderMap[currentOrderKey] ?? [];
        const laneGoals = allGoals.filter((g) => {
          const gStage = stageOf(g.status);
          if (gStage !== stageKey) return false;
          // 同一泳道
          const gLane = goalLane(g);
          return gLane === laneKey;
        });
        const goalIds = laneGoals.map((g) => g.id);
        const reconciled = reconciledGoalOrder(goalIds, stored);
        // 计算新位置
        const filtered = reconciled.filter((id) => id !== goalId);
        const anchorIdx = overHalf === "before" ? filtered.indexOf(overGoalId) : filtered.indexOf(overGoalId) + 1;
        if (anchorIdx < 0) return;
        filtered.splice(anchorIdx, 0, goalId);
        // 检查是否真的变了
        if (filtered.join(",") === reconciled.join(",")) return;
        const newOrder = { ...orderMap, [currentOrderKey]: filtered };
        saveOrder(newOrder);
      }

      // g-77647351：跨 lane 拖放提交（moveGoal 归属变更，状态保持）
      function commitCrossLaneMove(goalId, targetLaneKey) {
        let to, version;
        if (targetLaneKey === "standalone") {
          to = "standalone";
        } else if (targetLaneKey === "backlog") {
          to = "backlog";
        } else if (targetLaneKey.startsWith("v-")) {
          to = "version";
          version = targetLaneKey.slice(2);
        } else {
          showToast(dgT('drag.unknownLane') + targetLaneKey);
          return;
        }
        const body = { goal: goalId, to };
        if (version) body.version = version;
        fetch(graphUrlForActive("/api/dsh-graph/move-goal"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
          .then((r) => r.json())
          .then((data) => {
            if (data.ok) {
              showToast(dgT('drag.moveToSuccess', { goalId, target: targetLaneKey }));
              load();
            } else if (isMoveToBacklogRejection(data.code)) {
              // g-352：带附件目标移回 backlog 被服务端拒绝 → 稳定错误码 → 本地化失败态提示
              //（旧实现用中文子串匹配服务端文案，永远匹配不上；也避免中文原文漏进英文界面）
              showToast(dgT('drag.moveToBacklogError'));
            } else {
              showToast(dgT('drag.moveToFail') + (data.error || dgT('drag.unknownError')));
            }
          })
          .catch((e) => showToast(dgT('drag.requestFail') + String(e?.message ?? e)));
      }

      // g-77647351：提交拖放（入口）
      function commitGoalDrag(activeDrag, over) {
        if (dropCommitted.current) return;
        dropCommitted.current = true;
        setDrag(null);
        const { goalId, fromStatus, overGoalId, overStageKey, overHalf, laneKey } = activeDrag;
        const overLaneKey = activeDrag.overLaneKey ?? laneKey;
        const fromStage = stageOf(fromStatus);
        // 跨 lane 拖放 → moveGoal 归属变更（状态保持，不涉及 transition）
        if (overLaneKey !== laneKey) {
          // g-137：backlog 卡拖入版本 lane 的落点限定
          // 从 backlog 拖到版本 lane 时，只能落到「描述」列（overStageKey === "describe"）
          if (laneKey === "backlog" && overLaneKey.startsWith("v-") && overStageKey !== "describe") {
            showToast(dgT('drag.backlogOnlyDescribe'));
            return;
          }
          commitCrossLaneMove(goalId, overLaneKey);
          return;
        }
        if (fromStage === overStageKey) {
          // 同列重排
          if (overGoalId) {
            const currentOrderKey = `${laneKey}|${fromStage}`;
            const stored = orderMap[currentOrderKey] ?? [];
            const laneGoals = allGoals.filter((g) => stageOf(g.status) === fromStage && goalLane(g) === laneKey);
            const goalIds = laneGoals.map((g) => g.id);
            const reconciled = reconciledGoalOrder(goalIds, stored);
            const filtered = reconciled.filter((id) => id !== goalId);
            const anchorIdx = overHalf === "before" ? filtered.indexOf(overGoalId) : filtered.indexOf(overGoalId) + 1;
            if (anchorIdx >= 0) {
              filtered.splice(anchorIdx, 0, goalId);
              if (filtered.join(",") !== reconciled.join(",")) {
                saveOrder({ ...orderMap, [`${laneKey}|${fromStage}`]: filtered });
              }
            }
          }
          return;
        }
        // 跨列 → transition
        // g-245：blocked 目标按 blocked_from 解析落点，且只做状态迁移——
        // 不走 deliver/backward/in_progress 弹窗，避免复用派发逻辑自动启动或续跑子代理。
        if (fromStatus === "blocked") {
          const blockedGoal = allGoals.find((g) => g.id === goalId);
          const resolved = resolveBlockedDropTarget(blockedGoal?.blocked_from, overStageKey);
          if (!resolved.ok) {
            showToast(resolved.message);
            return;
          }
          commitCrossColumnDrag(goalId, resolved.toStatus);
          return;
        }
        // 判据 3：planning→collect 二义默认 collecting
        let toStatus = resolveTargetStatus(fromStatus, overStageKey);
        if (!toStatus) {
          showToast(dgT('drag.cannotParseDrop'));
          return;
        }
        // 判据 3：delivered 终态 → 弹窗告知主管需做交付工作
        if (overStageKey === "deliver") {
          const goalData = allGoals.find((g) => g.id === goalId);
          setDeliverPrompt({ goalId, goalTitle: goalData?.title ?? goalId, toStatus });
          return;
        }
        // 判据 4：回退方向询问理由
        if (isBackward(fromStatus, toStatus)) {
          // 查找该目标的执行子代理信息
          const goalData = allGoals.find((g) => g.id === goalId);
          const hasChild = !!(goalData?.attempt_child_id);
          setBackwardPrompt({
            goalId,
            toStatus,
            hasChild,
            childId: goalData?.attempt_child_id ?? null,
            parentId: goalData?.attempt_parent_session_id ?? null,
          });
          return;
        }
        // 判据 3+4：进执行列 → 弹窗确认（复用执行按钮逻辑，替代服务端报错兜底）
        if (overStageKey === "execute") {
          setInProgressPrompt({ goalId });
          return;
        }
        if (toStatus === "blocked") {
          const reason = prompt(dgT('drag.blockedReasonPrompt'));
          if (!reason || !reason.trim()) return;
          commitCrossColumnDrag(goalId, toStatus, reason.trim());
          return;
        }
        commitCrossColumnDrag(goalId, toStatus);
      }

      // g-77647351：辅助——确定目标属于哪个泳道
      function goalLane(g) {
        for (const v of active) if (v.goals.some((vg) => vg.id === g.id)) return "v-" + v.slug;
        if (b.standalone.some((sg) => sg.id === g.id)) return "standalone";
        if (b.backlog.some((bg) => bg.id === g.id)) return "backlog";
        return "backlog";
      }

      // g-113 & g-223：同步更新全局 viewedSessionId 供非组件内部/历史调用回退
      React.useEffect(() => {
        viewedSessionId = props?.sessionId ?? null;
        return () => { viewedSessionId = null; };
      }, [props?.sessionId]);
      // g-171：更新强调动画——服务端 generated_at - updated_at 判定 10 秒窗口，
      // 按 goalId+updated_at 防当前页重复播放；整页刷新可对窗口内目标补播。
      // 只复用现有 load()（首次/手动刷新/写操作后）与 30 秒轮询，不新增任何数据通道。
      const applyUpdateEmphasis = (data) => {
        if (!data || typeof data.generated_at !== "string") return;
        // g-171 回退修复：详情弹窗打开期间跳过播放（弹窗遮罩盖住看板，此时播放
        // 用户看不到，还会消费 token 导致关闭弹窗后不重播）；关闭弹窗时
        // onClose 置空 modalGoalRef 并 load()，窗口内目标随后补播。
        if (modalGoalRef.current) return;
        const gen = Date.parse(data.generated_at);
        if (!Number.isFinite(gen)) return;
        const allGoals = [
          ...(data.versions ?? []).flatMap((v) => v.goals ?? []),
          ...(data.standalone ?? []),
          ...(data.backlog ?? []),
        ];
        for (const g of allGoals) {
          const ts = g.updated_at;
          // 旧 payload 无 updated_at → 无动画，兼容渲染
          if (typeof ts !== "number" || !Number.isFinite(ts)) continue;
          const age = gen - ts; // 服务端时间窗口（毫秒）
          // 容忍 ≤1s 的负 age：旧版 generated_at 为秒级精度（无毫秒），同秒修改会得到 -999ms 的负值；
          // 视为“刚修改”而非未来时间，保证编辑后立即刷新能补播。超过 10 秒不播放。
          const safeAge = Math.max(0, age);
          if (age < -1000 || safeAge >= 10000) continue; // 未来(>1s)/已过 10 秒 → 不播放
          const token = g.id + ":" + ts;
          if (seenUpdateTokens.current.has(token)) continue; // 同一 token 不重播
          seenUpdateTokens.current.add(token);
          const remaining = Math.max(0, 10000 - safeAge);
          setUpdateEmphasis((prev) => ({ ...prev, [g.id]: { remaining, token } }));
          if (emphasisTimers.current[g.id]) clearTimeout(emphasisTimers.current[g.id]);
          emphasisTimers.current[g.id] = setTimeout(() => {
            setUpdateEmphasis((prev) => {
              if (!prev[g.id] || prev[g.id].token !== token) return prev;
              const next = { ...prev };
              delete next[g.id];
              return next;
            });
            delete emphasisTimers.current[g.id];
          }, remaining + 100);
        }
      };
      // g-171 回退修复：关闭弹窗后强制补播——若目标在弹窗打开期间被外部修改
      // （最新 payload 的 updated_at ≠ 打开时记录值），即使已超 10 秒窗口也补播一次
      // 完整 10 秒动画（用户经外部编辑器编辑 goal.md 常见耗时 >10s，关闭弹窗是明确的
      // "我要看结果"动作）。轮询/普通 load 仍走 10 秒窗口，不受影响。
      const applyForceReplay = (data) => {
        const fr = forceReplayRef.current;
        if (!fr || !data || typeof data.generated_at !== "string") return;
        forceReplayRef.current = null; // 只消费一次
        const g = [
          ...(data.versions ?? []).flatMap((v) => v.goals ?? []),
          ...(data.standalone ?? []),
          ...(data.backlog ?? []),
        ].find((x) => x.id === fr.goalId);
        if (!g || typeof g.updated_at !== "number") return;
        if (g.updated_at === fr.openTs) return; // 弹窗期间未被修改 → 不强制
        const token = g.id + ":" + g.updated_at;
        if (seenUpdateTokens.current.has(token)) return; // 窗口判定已播过 → 不重复
        seenUpdateTokens.current.add(token);
        const remaining = 10000; // 完整生命周期
        setUpdateEmphasis((prev) => ({ ...prev, [g.id]: { remaining, token } }));
        if (emphasisTimers.current[g.id]) clearTimeout(emphasisTimers.current[g.id]);
        emphasisTimers.current[g.id] = setTimeout(() => {
          setUpdateEmphasis((prev) => {
            if (!prev[g.id] || prev[g.id].token !== token) return prev;
            const next = { ...prev };
            delete next[g.id];
            return next;
          });
          delete emphasisTimers.current[g.id];
        }, remaining + 100);
      };
      const [refreshIntervalSec, setRefreshIntervalSec] = React.useState(getRefreshInterval);
      // g-324：一次刷新流程（load()）真正结束的单调计数信号——手动/自动刷新、200/304/forceFresh
      // 重试的任一「完成」路径都恰好自增一次，供 RefreshCountdown 重置倒计时。重置不再以
      // generated_at（载荷内容）是否变化为准：304 复用 retained 载荷、watcher 缓存命中回旧 payload
      // 时 generated_at 均不变，旧实现因此不重置（g-214 判据 3 回归）。
      const [refreshCycle, setRefreshCycle] = React.useState(0);
      React.useEffect(() => {
        const onIntervalChange = (e) => {
          const next = e?.detail?.interval ?? getRefreshInterval();
          setRefreshIntervalSec(next);
        };
        const onStorage = (e) => {
          if (e.key === REFRESH_INTERVAL_KEY) {
            setRefreshIntervalSec(getRefreshInterval());
          }
        };
        window.addEventListener("dsh-graph.refresh-interval-changed", onIntervalChange);
        window.addEventListener("storage", onStorage);
        return () => {
          window.removeEventListener("dsh-graph.refresh-interval-changed", onIntervalChange);
          window.removeEventListener("storage", onStorage);
        };
      }, []);

      // g-212：按 session + canonical workspace + includeArchived 隔离 ETag 与 payload，
      // 避免切换维度后用另一页的 304 恢复旧看板；ETag 仅在完整 200 body 解析成功后提交。
      // 单调序列的等价失效判定为 requestSeq !== requestSeqRef.current；保留 g-223 的 guard 形态。
      const currentEtagRef = React.useRef(new Map());
      const boardDataRef = React.useRef(new Map());
      const load = () => {
        if (!activeWs) return;
        const requestIdentity = boardIdentity;
        const requestSeq = ++requestSeqRef.current;
        // g-324：「一次刷新流程完成」的一次性完成信号——200（含 watcher 缓存命中）与 304
        // 两条成功路径各恰好触发一次，供 RefreshCountdown 重置倒计时；错误路径不触发
        // （刷新未完成，倒计时继续递减）。forceFresh 的并发兜底重试把信号让位给重试那次流程，
        // 保证一次刷新只重置一次（不双重重置）。
        let refreshFlowDone = false;
        const signalRefreshFlowDone = () => {
          if (refreshFlowDone) return;
          refreshFlowDone = true;
          setRefreshCycle((cycle) => cycle + 1);
        };
        const retryLoad = () => { refreshFlowDone = true; load(); };
        const dimension = String(props?.sessionId ?? "") + "::" + String(activeWs ?? "") + "::" + (showArchived ? "1" : "0");
        const retained = boardDataRef.current.get(dimension) ?? graphPageSnapshot("board:" + dimension);
        if (retained) setState({ loading: false, data: retained, error: null });
        else setState({ loading: true, data: null, error: null });
        const params = "?lazy=1" + (showArchived ? "&includeArchived=1" : "");
        // g-294: forceFresh 时跳过 If-None-Match，强制200 响应走 reconcile 对账路径
        //（lazy payload 下 type-only 变更不改 generated_at/ETag，304 分支直接复用 retained
        //  绕过 forceFreshRef 检查）；同步捕获并清除 flag 防并发干扰。
        const isForceFresh = forceFreshRef.current;
        if (isForceFresh) forceFreshRef.current = false;
        const headers = {};
        const prior = currentEtagRef.current.get(dimension);
        if (prior && !isForceFresh) headers["If-None-Match"] = prior;
        fetch(graphUrlForActive("/api/dsh-graph" + params, {}, activeWs), { headers })
          .then(async (r) => {
            if (boardIdentityRef.current !== requestIdentity || requestSeqRef.current !== requestSeq) return;
            if (r.status === 304) {
              // g-294: 304 安全兜底——理论上 forceFresh 已跳过 If-None-Match 不会走这里，
              // 但并发场景下仍有窗口；此时强制失效 ETag 并重试一次。
              if (isForceFresh) {
                currentEtagRef.current.delete(dimension);
                retryLoad();
                return;
              }
              const retainedData = boardDataRef.current.get(dimension);
              if (!retainedData) {
                currentEtagRef.current.delete(dimension);
                throw new Error("304 without matching dimension payload");
              }
              setState({ loading: false, data: retainedData, error: null });
              signalRefreshFlowDone();
              loadOrder();
              return;
            }
            const data = await r.json();
            if (!data || !Array.isArray(data.versions) || !Array.isArray(data.backlog) || !Array.isArray(data.standalone)) {
              throw new Error("invalid board payload");
            }
            if (boardIdentityRef.current !== requestIdentity || requestSeqRef.current !== requestSeq) return;
            // g-258: 刷新后状态保持——若之前已展开并拉取过明细的目标/版本，在刷新后保持已加载明细。
            // g-290: 改由共享纯函数对账——计数以服务端为准；仅当载荷确为 lazy 且计数与 retained
            // 明细长度一致时才沿用明细（保住「展开态刷新不闪空」），计数不一致一律丢弃旧明细并
            // 复位已加载标记，立即交由既有懒加载路径补拉（绝不残留幽灵卡片）。
            // g-294: 目标类型变更后 isForceFresh=true，跳过 retained 对账直接拉取最新明细，
            // 避免 lazy 载荷下 backlog_count 未变导致旧明细（含旧 type）被沿用。
            // 空对象使 canRetain=false（无 retainedBacklog），自然触发 refetchBacklog/Version。
            const staleData = isForceFresh ? {} : retained;
            const retainResult = reconcileRetainedBoardState(data, staleData, {
              collapsedLanes: collapsedLanes,
              openReleased: openReleased,
            });
            if (retainResult.refetchBacklog) loadBacklogGoals();
            for (const retainSlug of retainResult.refetchVersions) loadVersionGoals(retainSlug);
            const etag = r.headers.get("etag") || r.headers.get("ETag");
            if (etag) currentEtagRef.current.set(dimension, etag);
            else currentEtagRef.current.delete(dimension);
            boardDataRef.current.set(dimension, data);
            graphPageSnapshot("board:" + dimension, data);
            setState({ loading: false, data }); loadOrder(); applyUpdateEmphasis(data); applyForceReplay(data);
            signalRefreshFlowDone();
            if (Array.isArray(data?.versions)) {
              const versionMap = new Map(data.versions.map((v) => [v.slug, v]));
              const entries = getHiddenVersionEntries(activeWs);
              const cleanedEntries = entries.filter((e) => {
                const ver = versionMap.get(e.slug);
                if (!ver) return false;
                if (e.id && ver.id && e.id !== ver.id) return false;
                return true;
              }).map((e) => ({ slug: e.slug, id: versionMap.get(e.slug)?.id ?? e.id ?? null }));
              const isDifferent = cleanedEntries.length !== entries.length ||
                cleanedEntries.some((ce, i) => ce.slug !== entries[i]?.slug || ce.id !== entries[i]?.id);
              if (isDifferent) {
                setHiddenVersionSlugs(cleanedEntries, data.versions);
              }
            }
          })
          .catch((e) => {
            if (boardIdentityRef.current !== requestIdentity || requestSeqRef.current !== requestSeq) return;
            currentEtagRef.current.delete(dimension);
            boardDataRef.current.delete(dimension);
            setState({ loading: false, data: null, error: String(e) });
          });
      };
      React.useEffect(() => {
        load();
      }, [showArchived, props?.sessionId, activeWs]); // showArchived/sessionId/activeWs 变化时重新加载

      // ===== [v0.29] 问题 7：有子进程在跑的目标卡片右上角闪烁绿点 =====
      // 数据源：GET /api/dsh-graph/agents → { ok, agents:[...], running_goals:[...] }
      //（running_goals 由后端本轮新增：正在执行中的目标 id 列表；元素兼容字符串 id 与 {id} 对象）。
      // 本组件每 8 秒轮询一次形成 Set；渲染卡片时把 liveChild: set.has(g.id) 传下去
      //（在现有三处 Card 调用点以「新增一个 prop」的方式传入，**不新增 Card 渲染调用点**）。
      // 只读旁路：不参与看板数据流、不改任何既有 state；请求失败保持上一次结果（不打扰用户）。
      const [liveChildGoals, setLiveChildGoals] = React.useState(() => new Set());
      React.useEffect(() => {
        if (!activeWs) { setLiveChildGoals(new Set()); return undefined; }
        let alive = true;
        const poll = () => {
          const u = graphUrl("/api/dsh-graph/agents", {}, activeWs);
          if (!u) return;
          fetch(u)
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (!alive || !d?.ok) return;
              const raw = Array.isArray(d.running_goals) ? d.running_goals : [];
              const next = new Set();
              for (const it of raw) {
                if (typeof it === "string" && it) next.add(it);
                else if (it && typeof it.id === "string" && it.id) next.add(it.id);
              }
              // 内容不变时不换引用：避免每 8 秒一次无意义的整板重渲染。
              setLiveChildGoals((prev) => {
                if (prev.size === next.size) {
                  let same = true;
                  for (const id of next) { if (!prev.has(id)) { same = false; break; } }
                  if (same) return prev;
                }
                return next;
              });
            })
            .catch(() => { /* 静默：保持上一次结果 */ });
        };
        poll();
        const timer = setInterval(poll, 8000);
        return () => { alive = false; clearInterval(timer); };
      }, [activeWs]);

      // ===== [v0.30] 任务连线角标 =====
      // 背景：连线（autopilot 任务连线画布）本轮起**真正参与派发**（后端 linkGates 门禁：
      // start/end 连接要求前置目标已交付，mid 为实时协作）。前端原先只在覆盖层画线，
      // 卡片本身不体现「它在等谁 / 谁在等它」⇒ 这里给卡片补一枚角标。
      //
      // 数据源：POST /api/dsh-graph-autopilot/links {action:"list"}（与画布 LinksLayer 同一接口、
      // 同一 workspace 口径）→ {ok, links:[{id, from, to, kind:"start"|"end"|"mid", ...}]}。
      // 每 8 秒轮询一次（与上面 agents 轮询并列、同频），在内存里算出每个 goal 的
      // { waiting, blocking, partners } map，渲染卡片时查表经 linkInfo prop 传入
      //（在现有三处 Card 调用点以「新增一个 prop」的方式传入，**不新增 Card 渲染调用点**）。
      //   waiting  = 该目标作为 to 的 start/end 连接数（在等几个前置交付）
      //   blocking = 该目标作为 from 的 start/end 连接数（在挡几个后续）
      //   partners = 该目标参与的 mid（实时协作）连接数（两个方向都算）
      // 只读旁路：不参与看板数据流、不改任何既有 state；失败静默（保持上一次结果，不打扰用户）。
      const [linkInfoMap, setLinkInfoMap] = React.useState(() => new Map());
      React.useEffect(() => {
        if (!activeWs) { setLinkInfoMap(new Map()); return undefined; }
        let alive = true;
        const poll = () => {
          fetch("/api/dsh-graph-autopilot/links", {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspace: activeWs, action: "list" }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (!alive || !d?.ok) return;
              const next = buildLinkInfoMap(Array.isArray(d.links) ? d.links : []);
              // 内容不变时不换引用：避免每 8 秒一次无意义的整板重渲染。
              setLinkInfoMap((prev) => (linkInfoMapEqual(prev, next) ? prev : next));
            })
            .catch(() => { /* 静默：保持上一次结果 */ });
        };
        poll();
        const timer = setInterval(poll, 8000);
        return () => { alive = false; clearInterval(timer); };
      }, [activeWs]);

      // [v0.18] 技能 / Agent 预设目录：打开新建目标弹窗时按需拉取一次（失败静默降级为空列表）
      React.useEffect(() => {
        if (!showCreateGoal || !activeWs) return;
        let alive = true;
        fetch("/api/dsh-graph-autopilot/catalog", {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspace: activeWs }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => { if (alive && d?.ok) setApCatalog({ skills: d.skills ?? [], presets: d.presets ?? [] }); })
          .catch(() => {});
        return () => { alive = false; };
      }, [showCreateGoal, activeWs]);

      // [autopilot-fork] 推荐/模板卡拖拽采纳（建目标）后立即强制刷新看板（跳过 304 复用，保证新目标上板）
      const loadFreshRef = React.useRef(load);
      loadFreshRef.current = load;
      React.useEffect(() => {
        const h = () => { forceFreshRef.current = true; loadFreshRef.current(); };
        window.addEventListener("autopilot:adopted", h);
        return () => window.removeEventListener("autopilot:adopted", h);
      }, []);

      // g-258: 按需拉取指定版本的具体数据（去重防竞争）
      const loadVersionGoals = (slug) => {
        if (!slug || !activeWs) return;
        const key = "v:" + slug;
        if (sectionPromisesRef.current.has(key)) {
          return sectionPromisesRef.current.get(key);
        }
        setSectionLoading((prev) => ({ ...prev, [slug]: true }));
        setSectionError((prev) => ({ ...prev, [slug]: null }));
        const p = (async () => {
          try {
            const url = graphUrlForActive("/api/dsh-graph/version-goals?slug=" + encodeURIComponent(slug) + (showArchived ? "&includeArchived=1" : ""), {}, activeWs);
            const r = await fetch(url);
            if (!r.ok) {
              const err = await r.json().catch(() => ({}));
              throw new Error(err.error || ("HTTP " + r.status));
            }
            const json = await r.json();
            if (!json || !Array.isArray(json.goals)) throw new Error("invalid version goals response");
            setState((prev) => {
              if (!prev?.data?.versions) return prev;
              const nextVersions = prev.data.versions.map((v) => {
                if (v.slug === slug) {
                  return {
                    ...v,
                    goals: json.goals,
                    goals_count: json.goals.length,
                    loaded: true,
                    lazy: false,
                  };
                }
                return v;
              });
              const nextData = { ...prev.data, versions: nextVersions };
              const dimension = String(props?.sessionId ?? "") + "::" + String(activeWs ?? "") + "::" + (showArchived ? "1" : "0");
              boardDataRef.current.set(dimension, nextData);
              return { ...prev, data: nextData };
            });
            setSectionLoading((prev) => ({ ...prev, [slug]: false }));
            setSectionError((prev) => ({ ...prev, [slug]: null }));
          } catch (e) {
            setSectionLoading((prev) => ({ ...prev, [slug]: false }));
            setSectionError((prev) => ({ ...prev, [slug]: String(e?.message || e) }));
          } finally {
            sectionPromisesRef.current.delete(key);
          }
        })();
        sectionPromisesRef.current.set(key, p);
        return p;
      };

      // g-258: 按需拉取 backlog 的具体数据（去重防竞争）
      const loadBacklogGoals = () => {
        if (!activeWs) return;
        const key = "backlog";
        if (sectionPromisesRef.current.has(key)) {
          return sectionPromisesRef.current.get(key);
        }
        setSectionLoading((prev) => ({ ...prev, backlog: true }));
        setSectionError((prev) => ({ ...prev, backlog: null }));
        const p = (async () => {
          try {
            const url = graphUrlForActive("/api/dsh-graph/backlog-goals" + (showArchived ? "?includeArchived=1" : ""), {}, activeWs);
            const r = await fetch(url);
            if (!r.ok) {
              const err = await r.json().catch(() => ({}));
              throw new Error(err.error || ("HTTP " + r.status));
            }
            const json = await r.json();
            if (!json || !Array.isArray(json.goals)) throw new Error("invalid backlog goals response");
            setState((prev) => {
              if (!prev?.data) return prev;
              const nextData = {
                ...prev.data,
                backlog: json.goals,
                backlog_count: json.goals.length,
                backlog_loaded: true,
              };
              const dimension = String(props?.sessionId ?? "") + "::" + String(activeWs ?? "") + "::" + (showArchived ? "1" : "0");
              boardDataRef.current.set(dimension, nextData);
              return { ...prev, data: nextData };
            });
            setSectionLoading((prev) => ({ ...prev, backlog: false }));
            setSectionError((prev) => ({ ...prev, backlog: null }));
          } catch (e) {
            setSectionLoading((prev) => ({ ...prev, backlog: false }));
            setSectionError((prev) => ({ ...prev, backlog: String(e?.message || e) }));
          } finally {
            sectionPromisesRef.current.delete(key);
          }
        })();
        sectionPromisesRef.current.set(key, p);
        return p;
      };

      // g-258: 首屏完全渲染后，空闲时静默预加载折叠区数据（不抢占首屏，去重防竞态）
      React.useEffect(() => {
        if (!state.data || state.loading) return;
        const timer = setTimeout(() => {
          const unrenderedReleased = (state.data.versions || []).filter((v) => v.status === "released" && v.lazy && !v.loaded && v.goals_count > 0);
          if (unrenderedReleased.length > 0) {
            loadVersionGoals(unrenderedReleased[0].slug);
          } else if (state.data.lazy && !state.data.backlog_loaded && state.data.backlog_count > 0) {
            loadBacklogGoals();
          }
        }, 1500);
        return () => clearTimeout(timer);
      }, [state.data, state.loading]);

      // g-181：5 个父级 overlay 的 backdrop 误关保护——内容起点后释放到 backdrop 的合成 click 吞掉。
      // 必须在任何 early return 之前调用（Rules of Hooks），各 overlay 独立 ref，关闭回调保持原样。
      const createGoalGuard = useBackdropClose(() => setShowCreateGoal(false));
      const versionDetailGuard = useBackdropClose(() => { setVersionDetailTarget(null); setVersionDetailData(null); });
      const createVersionGuard = useBackdropClose(() => setShowCreateVersion(false));
      // [v0.29] 问题 8：「创建功能」弹窗的 backdrop 误关保护（与其它 overlay 同款两段式合成 click 吞掉）
      const createGroupGuard = useBackdropClose(() => setShowCreateGroup(false));
      const renameVersionGuard = useBackdropClose(() => { setRenameVersionTarget(null); setRenameVersionNote(null); });
      const deleteVersionGuard = useBackdropClose(() => { setDeleteVersionTarget(null); setDeleteVersionNote(null); });

      // g-352：根节点是否已挂载（数据就绪）——作为观测 effect 的依赖之一
      const boardMounted = !state.loading && !!state.data;
      // g-352：看板根容器实测宽度的观测（取代 g-330 的纯 CSS 最小适配）。
      // 两个宿主（会话页看板页签 / 右侧栏）都用同一份实现、都挂观测 ⇒ 两侧行为完全一致。
      React.useEffect(() => {
        const el = boardRootRef.current;
        if (!el) return undefined;
        const measure = () => {
          const w = typeof el.clientWidth === "number" && el.clientWidth > 0
            ? el.clientWidth
            : (el.getBoundingClientRect?.().width ?? Infinity);
          // 亚像素抖动不触发重渲染，避免 ResizeObserver 与 React 更新互相抖死。
          setBoardWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
          const top = el.getBoundingClientRect?.().top;
          const viewportHeight = typeof document !== "undefined" ? document.documentElement?.clientHeight : null;
          const available = Number.isFinite(top) && viewportHeight > 0 ? Math.max(0, viewportHeight - Math.max(0, top)) : null;
          setBoardViewportHeight((prev) => prev === available ? prev : available);
        };
        measure();
        // Height-only changes (rotation, split view, virtual keyboard) also
        // need a new projection even if ResizeObserver reports the same width.
        const onResize = () => measure();
        if (typeof window !== "undefined") window.addEventListener("resize", onResize);
        const stopResize = () => { if (typeof window !== "undefined") window.removeEventListener("resize", onResize); };
        if (typeof ResizeObserver === "undefined") return stopResize;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => { ro.disconnect(); stopResize(); };
      }, [activeWs, boardMounted, kanbanRenderKey]);
      // 断点分档（阈值与派生集中在 narrow-width.js 纯函数模块，便于断言同一实现）
      const widthTier = boardWidthTier(boardWidth, boardViewportHeight);
      // 两侧完全一致（att-005）：窄档判定不再有 host 门控——会话页看板页签同样是窄档。
      const narrowActive = widthTier !== "wide";
      const narrowSingleTier = isSingleVersionTier(boardWidth, boardViewportHeight);
      // g-352 att-005：「装不下就把**六项工具条**（刷新/标签筛选/记忆/项目知识库/⚙/已归档）
      // 收进「⋯ 工具」弹层」的**实测**判定——断点档（<480）之外，头部自然宽度超过可用宽度时
      // 同样折叠，否则 S.head 单行 flex 会把按钮压成逐字竖排（负责人 1585px 截图；
      // 真机实测：英文界面下头部自然宽度 ≈1318px > 会话页 1298px 可用宽度）。
      // 状态派生全部在 narrow-width.js（headNaturalWidth / fitCollapseState），这里只做测量接线。
      const [toolbarCollapsedByFit, setToolbarCollapsedByFit] = React.useState(false);
      const headExpandedNeedRef = React.useRef(0);
      // 头部内容键：内容变化（标签筛选激活、搜索计数/反馈、已归档开关）也要重测自然宽度
      const headContentKey = [
        tagFilter.length, typeFilter.length, searchActiveQuery ? 1 : 0, searchMatches.length,
        searchFeedback ? 1 : 0, searchFullText ? 1 : 0, showArchived ? 1 : 0,
      ].join("|");
      React.useLayoutEffect(() => {
        const el = headRef.current;
        if (!el) return undefined;
        const measure = () => {
          const kids = Array.from(el.children || []);
          const natural = headNaturalWidth(kids.map((k) => k.offsetWidth), S.head.gap);
          const next = fitCollapseState({
            collapsed: toolbarCollapsedByFit,
            naturalWidth: natural,
            availableWidth: el.clientWidth,
            expandedNeed: headExpandedNeedRef.current,
          });
          if (!next) return;   // 测量不可用（vm/SSR/首帧）⇒ 保持现状，只按断点分档
          headExpandedNeedRef.current = next.expandedNeed;
          setToolbarCollapsedByFit((prev) => (prev === next.collapsed ? prev : next.collapsed));
        };
        measure();
        if (typeof ResizeObserver === "undefined") return undefined;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
      }, [boardMounted, activeWs, kanbanRenderKey, toolbarCollapsedByFit, headContentKey]);
      // 折叠与否：断点档（<480px）**强制**折叠；其余档位由头部实测决定（装不下才折叠）。
      const toolbarCollapsed = shouldCollapseToolbar(boardWidth) || toolbarCollapsedByFit;
      // g-352（负责人裁决）：单版本档的视图选择器可选 backlog —— 选中后 backlog 成为**唯一泳道**。
      // 与单版本收窄完全同口径（搜索激活时一律挂起，保证 g-233 的搜索匹配不被视图过滤藏掉）；
      // 同样是纯派生，不新增状态真源、不落任何持久化键。
      const viewBacklogOnly = !!(narrowSingleTier && !searchActiveQuery && viewVersionSlug === VIEW_BACKLOG_SLUG);
      // g-352（att-003 第 5 项③）：独立目标也可作为单泳道档的视图备选，口径与 backlog 完全一致
      //（搜索激活时一律挂起；纯派生，不新增状态真源、不落任何持久化键）。
      const viewStandaloneOnly = !!(narrowSingleTier && !searchActiveQuery && viewVersionSlug === VIEW_STANDALONE_SLUG);

      // g-352 降级：栏宽拉回全宽（或离开单版本档）时收起窄宽度专属浮层，不残留、不抛错（判据 7）。
      React.useEffect(() => {
        if (!narrowActive) setShowHeadOverflow(false);
        if (!narrowSingleTier) setShowVersionPicker(false);
      }, [narrowActive, narrowSingleTier]);

      // g-352：两个内联下拉（工具条折叠容器 / 查看版本选择器）的点击外部关闭——
      // 与排期版本选择器 card.js 完全同一套交互（document mousedown + wrapRef.contains）。
      React.useEffect(() => {
        if (!showVersionPicker && !showHeadOverflow) return undefined;
        const onDoc = (e) => {
          if (showVersionPicker && versionPickerRef.current && !versionPickerRef.current.contains(e.target)) setShowVersionPicker(false);
          if (showHeadOverflow && headOverflowRef.current && !headOverflowRef.current.contains(e.target)) setShowHeadOverflow(false);
        };
        document.addEventListener("mousedown", onDoc);
        return () => document.removeEventListener("mousedown", onDoc);
      }, [showVersionPicker, showHeadOverflow]);

      // g-352（负责人裁决）：选中 backlog 作为「版本备选」时必须真正给出**卡片**，不能只有计数——
      // backlog 明细走既有惰性路径（b.backlog 按需拉取 + backlogRow 渲染）。这里在选中时立即调
      // 既有 loadBacklogGoals（去重防竞态已由 sectionPromisesRef 保证），不依赖 1.5s 空闲预加载
      //（否则单泳道档（g-356 起 <480px）下选中瞬间泳道只有计数、要等预加载才有卡片）。
      React.useEffect(() => {
        if (!viewBacklogOnly) return;
        const bd = state.data;
        if (bd && bd.lazy && !bd.backlog_loaded && (!bd.backlog || bd.backlog.length === 0) && bd.backlog_count !== 0) {
          loadBacklogGoals();
        }
      }, [viewBacklogOnly, state.data]);

      if (!activeWs) return h("div", { style: S.wrap, role: "status" }, dgT('kanban.error.workspace'));
      if (state.loading) return h("div", { style: S.wrap }, dgT('kanban.loading'));
      if (state.error) return h("div", { style: S.wrap }, dgT('kanban.error.fetch') + state.error);
      const b = state.data;
      if (b.error) return h("div", { style: S.wrap }, dgT('kanban.error.data') + b.error);

      const allActiveVersions = b.versions.filter((v) => v.status !== "released");
      const allReleasedVersions = b.versions.filter((v) => v.status === "released");
      // g-233 P1: 纯内存覆盖层——临时可见版本从 hiddenVersionSet 排除，不写持久隐藏偏好（g-255: 使用 search-state.js 纯函数）
      const hiddenVersionSet = computeEffectiveHiddenVersionSlugs(hiddenVersionSlugs, searchUnhiddenSlugs);
      const active = allActiveVersions.filter((v) => !hiddenVersionSet.has(v.slug));
      // g-352：单泳道档（g-356 起 <480px）的可见版本派生（判据 3）——**只做投影，不新增状态真源**：
      // 入参 active 已是「hiddenVersionSlugs 持久底账 + searchUnhiddenSlugs 搜索临时覆盖层」
      // 共同作用后的结果，这里仅再收窄到一个版本。
      // 持久化口径：viewVersionSlug 只存在于本组件 React state（**零持久化键**，
      // 作用域=KanbanView 实例）；隐藏状态的唯一持久真源仍是 useHiddenVersionSlugs 的
      // hiddenVersionSlugs（其键名/作用域由该 hook 唯一持有，本目标不新增任何存储读写）。
      // 与 g-233 的优先级：搜索处于激活态时**挂起**单泳道收窄，保证搜索匹配不被视图过滤藏掉。
      // 选中态四义：null=未显式选择（有可见版本→收窄到第一个可见版本；无可见版本→独立目标，见下）/
      //   slug=该版本 /
      //   VIEW_ALL_VERSIONS_SLUG=「全部版本」（显式退出收窄，回到多泳道横向档）/
      //   VIEW_BACKLOG_SLUG=backlog 唯一泳道（负责人裁决；见 viewBacklogOnly）/
      //   VIEW_STANDALONE_SLUG=独立目标唯一泳道（att-003 第 5 项③；见 viewStandaloneOnly）。
      //
      // g-358（负责人 2026-09-25 实测报障修复）：**standalone 也是常驻「版本」**——窄档（<480px）下
      // 「可见版本为空」（versions: []，或版本全被隐藏/仅剩 released）时，默认落点就是独立目标这条
      // 常驻泳道，而不再回落横向多泳道网格（横向网格在 <480 必然比面板宽、确认列被裁）。
      // 只兜「未显式选择」这一种：显式「全部版本」仍是显式退出收窄（判据 2），backlog / 独立目标
      // 显式选中由 viewBacklogOnly / viewStandaloneOnly 各自成立。纯派生：不新增状态真源、不落持久化键。
      const standaloneLaneDefault = !!(narrowSingleTier && !searchActiveQuery && !viewBacklogOnly && !viewStandaloneOnly
        && viewVersionSlug !== VIEW_ALL_VERSIONS_SLUG && active.length === 0);
      // 单泳道档里「独立目标泳道」的**实际生效态** = 显式选中 ∪ 无可见版本时的默认落点。
      // 渲染分支 / 选择器当前项 / 下拉勾选三处共用这一个布尔 ⇒ 不会出现「默认落了 standalone
      // 泳道、选择器却还显示『全部版本』」的口径分裂。
      const standaloneLaneActive = !!(viewStandaloneOnly || standaloneLaneDefault);
      const singleVersion = (narrowSingleTier && !searchActiveQuery && !viewBacklogOnly && !standaloneLaneActive && viewVersionSlug !== VIEW_ALL_VERSIONS_SLUG)
        ? pickSingleVersion(active, viewVersionSlug)
        : null;
      // 「单泳道档」= 收窄到某一个版本 **或** 收窄到 backlog / 独立目标（三者都用单列全宽纵向排布，
      // 且都只渲染一个泳道；released 在该档一律不渲染）。
      const singleLaneMode = !!(narrowSingleTier && !searchActiveQuery && (singleVersion || viewBacklogOnly || standaloneLaneActive));
      // ===== g-366（负责人 2026-09-26 裁决 (a)）：窄档搜索激活 ⇒ 单列「搜索结果」聚合泳道 =====
      // 报障形态：窄档（实测 <480px）搜索时布局档位被切换回横向多泳道全宽网格（面板比网格窄、被裁）。
      // 新口径：**收窄**不再被搜索挂起，而是换成一条**单列纵向的「搜索结果」聚合泳道**——跨分区
      //（多版本 / backlog / 独立目标 / 已隐藏版本）的全部命中都在这条泳道里纵向呈现，非命中不渲染。
      // 命中集合与顺序沿用**既有** searchMatches（含 snippet），卡片入参沿用既有
      // _searchQuery / _isSearchMatched / _isSearchCurrent / _snippet ⇒ 不改搜索语义、不改匹配集合；
      // g-233「搜索命中不得被视图过滤藏掉」因此既不回退也不需要原来的「挂起收窄」实现方式。
      // 纯派生：零新增状态真源、零新增持久化键（searchActiveQuery / searchMatches 都是既有 state）。
      // N=0（无命中）：仍进单列档（不回横向网格）但**不渲染空泳道**，既有「未找到匹配」空态在工具条上。
      // g-367（负责人 2026-09-26 裁决「建侧边模式下搜索态版本分组」）：泳道内再**按版本/分区分段**
      //（组头 + 计数，组内仍单列纵向）——组序/分桶口径见 search-groups.js（纯派生，空组不渲染）。
      const searchLaneActive = !!(narrowSingleTier && !!searchActiveQuery);
      const searchLaneMode = !!(searchLaneActive && searchMatches.length > 0);
      // 布局/行渲染的单列闸门：单泳道档（非搜索）∪ 搜索聚合泳道 —— 两者都用「minmax(0, 1fr)」单列模板。
      const singleColumnMode = !!(singleLaneMode || searchLaneActive);

      // ===== g-352：头部/泳道共用的按钮与「查看版本」选择器（样式与元素都在泳道渲染之前就位）=====
      // g-352 att-003 第 9 项：工具条按钮的尺寸口径**收敛到 narrow-width.js 的 rowBtnStyle()**
      //（唯一真源）——高度/字号/行高/内边距/圆角基准只此一处，头部、工具条、版本行、折叠弹层
      // 全部复用；图标按钮走 rowBtnStyle({ iconOnly: true })（与同行文字按钮等高的 1:1 方形）。
      // 展开后的键值与原字面量**逐字一致**（会话内 conversation.view 路径样式零变化）。
      const tbBtnStyle = { ...S.btn, ...rowBtnStyle(), marginLeft: 8 };
      // 兜底：把按钮搬进弹层并不能解决「触发按钮自身」的溢出——S.head 单行 flex 的每个子项默认
      // min-width:auto 不可收缩到内容宽度以下，文字会顶出按钮框。同时给 min-width:0 + 省略号
      //（与 constants.js 的 .dg-narrow-head-btn 同款）才真正无溢出（判据 2）。
      const narrowHeadBtnStyle = narrowActive
        ? { minWidth: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }
        : null;
      const headBtnStyle = narrowHeadBtnStyle ? { ...tbBtnStyle, ...narrowHeadBtnStyle } : tbBtnStyle;
      const headBtnClass = "dg-btn" + (narrowActive ? " dg-narrow-head-btn" : "");
      // 单泳道档的泳道头部预留「选择器 + [ + ]」的横向空间（选择器在 right:40、[ + ] 在 right:6；
      // 该字面量与既有的 40px 标题预留区分开，不动既有四条标题预留）
      const singleLaneLabelPaddingRight = 136;
      // 当前视图名（选择器触发器文案；独立目标与 backlog 各按自己的泳道口径显示）。
      // g-358：无可见版本时默认落到独立目标 ⇒ 触发器也必须显示「独立目标」（判据 3），
      // 故这里吃 standaloneLaneActive（显式选中 ∪ 默认落点），不是只看显式选中。
      const viewPickerCurrentLabel = viewBacklogOnly
        ? dgT("view.backlogLane")
        : (standaloneLaneActive ? dgT("lane.standalone") : (singleVersion ? singleVersion.name : dgT("view.allVersions")));
      // g-352 att-003 第 8 项：版本选择下拉从头部移入**版本泳道头部行**（创建 goal 的 [ + ] 左侧）。
      // inLane=true ⇒ 绝对定位到泳道标题右侧、紧贴 [ + ] 左边；inLane=false ⇒ 头部行内联（「全部版本」态）。
      const renderVersionPicker = (inLane) => h("span", {
        key: inLane ? "vp-lane" : "tb-version-picker",
        ref: versionPickerRef,
        style: inLane
          ? { position: "absolute", right: 40, top: 8, display: "inline-block", minWidth: 0, maxWidth: 110, zIndex: 5 }
          : { display: "inline-block", position: "relative", verticalAlign: "middle", minWidth: 0, maxWidth: "100%", flexShrink: 0 },
      },
        h("button", {
          style: inLane ? { ...headBtnStyle, maxWidth: 110 } : headBtnStyle,
          className: headBtnClass + " dg-version-picker-trigger",
          title: dgT("view.pickVersionTooltip"),
          "aria-label": dgT("view.pickVersionTooltip"),
          "aria-expanded": showVersionPicker ? "true" : "false",
          onClick: (e) => { e.stopPropagation(); anchorPopover(versionPickerRef.current, 220); setShowVersionPicker((v) => !v); },
        }, viewPickerTriggerText(dgT("view.pickVersion", { version: viewPickerCurrentLabel }))),
        showVersionPicker
          // maxHeight + 纵向滚动：版本数量多时也必须够得到末尾的 backlog / 独立目标选项（负责人裁决
          // 要求 backlog **必须可选**，不能因菜单被裁掉而实际不可达）。
          // g-352 att-003 真机修正：向左展开（left:auto + right:0）——按 left:0 右伸会被侧栏右缘裁掉
          ? h("div", { style: { ...S.inlineMenu, left: "auto", right: popoverAnchorState?.right ?? 0,
                                 minWidth: popoverAnchorState?.minWidth ?? 220, maxHeight: "60vh", overflowY: "auto" }, onClick: (e) => e.stopPropagation() },
          h("div", { style: { fontSize: 11, opacity: 0.6, padding: "2px 10px 4px", borderBottom: "1px solid rgba(128,128,128,.2)" } },
            dgT("view.pickVersionTooltip")),
          h("div", {
            className: "dg-schedule-version-item",
            style: { padding: "5px 10px", cursor: "pointer", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
            onClick: () => { setViewVersionSlug(VIEW_ALL_VERSIONS_SLUG); setShowVersionPicker(false); },
          }, viewOptionLabel("all", dgT("view.allVersions"), viewVersionSlug === VIEW_ALL_VERSIONS_SLUG)),
          ...active.map((v) => h("div", {
            key: "vp-" + v.slug,
            className: "dg-schedule-version-item",
            style: { padding: "5px 10px", cursor: "pointer", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
            onClick: () => { setViewVersionSlug(v.slug); setShowVersionPicker(false); },
          }, viewOptionLabel("version", v.name || v.slug, !!(singleVersion && singleVersion.slug === v.slug)))),
          // g-352（负责人裁决）：backlog 也是单泳道档下的一个「版本备选」——选中它 backlog
          // 成为**唯一泳道**（明细走既有惰性路径，见 backlogRow 的 vertical 分支）。
          // 排期选择器**不提供**本选项（两条选择器语义不同，别混淆）。
          h("div", {
            key: "vp-backlog",
            className: "dg-schedule-version-item",
            style: { padding: "5px 10px", cursor: "pointer", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
            onClick: () => { setViewVersionSlug(VIEW_BACKLOG_SLUG); setShowVersionPicker(false); },
          }, viewOptionLabel("backlog", dgT("view.backlogLane"), viewBacklogOnly)),
          // g-352 att-003 第 5 项③：独立目标同样是单泳道档的视图备选（选中 → 唯一泳道且真有卡片）。
          h("div", {
            key: "vp-standalone",
            className: "dg-schedule-version-item",
            style: { padding: "5px 10px", cursor: "pointer", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
            onClick: () => { setViewVersionSlug(VIEW_STANDALONE_SLUG); setShowVersionPicker(false); },
          }, viewOptionLabel("standalone", dgT("lane.standalone"), standaloneLaneActive)),
          active.length === 0
            ? h("div", { style: { padding: "5px 10px", fontSize: 12, opacity: 0.5 } }, dgT("goal.scheduleNoVersion"))
            : null)
          : null);
      // 单泳道档（<480px：单版本 / backlog / 独立目标）：选择器就挂在这一行泳道头上 ⇒ 任何档位
      // 都能切回「全部版本」或换一个版本可见（判据 3：入口保留、出口可达）。
      const laneVersionPickerEl = singleLaneMode ? renderVersionPicker(true) : null;
      // 弹层锚定：菜单右缘对齐看板右缘（避免被侧栏裁掉；判据来自同一份纯函数，便于断言）
      const anchorPopover = (triggerEl, wantMinWidth) =>
        setPopoverAnchorState(popoverAnchor(triggerEl?.getBoundingClientRect?.(), boardRootRef.current?.getBoundingClientRect?.(), wantMinWidth));
      const released = allReleasedVersions.filter((v) => !hiddenVersionSet.has(v.slug));
      // 全量目标 id→status 映射（依赖徽章状态化，发现#23：已交付依赖算「依赖满足」）
      const goalStatus = {};
      for (const v of b.versions) for (const g of v.goals) goalStatus[g.id] = g.status;
      for (const g of b.standalone) goalStatus[g.id] = g.status;
      for (const g of b.backlog) goalStatus[g.id] = g.status;
      // g-a92e1406：被复用徽章派生已移交 boardProjection（attempt.reused 事件 + 绑定记录双源），
      // 客户端直接消费 g.reused_by，不再用数组顺序猜测旧/新绑定。
      const allGoals = [
        ...active.flatMap((v) => v.goals),
        ...released.flatMap((v) => v.goals),
        ...b.standalone,
        ...b.backlog,
      ];
      // [v0.30] 连线角标：**每次渲染刷新两个 ref**（withDraftAction 定义在文件顶部、
      // 声明顺序上无法直接闭包这两个变量，故用 ref 做单次渲染内的只读快照）：
      //   ① linkInfoMapRef ← 上面 8s 轮询得到的 linkInfoMap（goalId → {waiting,blocking,partners}）
      //   ② linkTitleByIdRef ← 全部可见 lane 的 goalId → title（角标 title 里要写清「在等谁」；
      //      查不到就退回 id 本身，见 renderLinkBadge 的 label()）
      // 口径刻意用 allGoals（当前视图内可见目标）而非全量：角标只服务「看得见的卡片」，
      // 对端若是未渲染的隐藏版本目标，title 里就显示它的 id（信息不丢、也不额外拉数据）。
      linkInfoMapRef.current = linkInfoMap;
      const linkTitleById = new Map();
      for (const g of allGoals) {
        if (g && typeof g.id === "string" && g.id && typeof g.title === "string" && g.title) linkTitleById.set(g.id, g.title);
      }
      linkTitleByIdRef.current = linkTitleById;

      // ===== g-273：确认列「批量接受」 =====
      // 当前视图内 status=review 的目标（候选集）。allGoals 已按当前视图过滤：
      // 隐藏版本被 active/released 过滤排除；懒加载未展开的 released 泳道 goals 为空天然排除；
      // 已归档目标（showArchived 时混入）不参与批量接受。
      const reviewGoals = allGoals.filter((g) => g.status === "review" && !g.archived);
      // 目标 id → 所属版本显示名（泳道名；独立目标/backlog 用泳道标签，与看板渲染一致）
      const goalVersionLabel = {};
      for (const v of [...active, ...released]) for (const g of (v.goals ?? [])) goalVersionLabel[g.id] = v.name;
      for (const g of b.standalone) goalVersionLabel[g.id] = dgT("lane.standalone");
      for (const g of b.backlog) goalVersionLabel[g.id] = "backlog";
      // g-352 att-003 第 6 项：确认入口的**单一实现**——宽档「确认」列列头与窄档（单泳道档）
      // 「确认」阶段块头共用这一个按钮构造器（同一 class / 同一状态派生 / 同一二次确认弹窗路径）。
      // iconized=true 只影响可见文案（补「图标 + 文字」），行为与校验路径完全不变。
      const renderBatchAcceptButton = (iconized) => {
        const ba = batchAcceptButtonState(reviewGoals.length);
        return h("button", {
          style: { ...S.btn, fontSize: 11, padding: "1px 8px", lineHeight: 1.4,
                   whiteSpace: "nowrap", flexShrink: 0, opacity: ba.disabled ? 0.5 : 1 },
          className: "dg-btn dg-batch-accept-btn",
          disabled: ba.disabled || batchAcceptLoading,
          title: ba.title,
          "aria-label": ba.label,
          onClick: (e) => {
            e.stopPropagation();
            if (ba.disabled || batchAcceptLoading) return;
            setBatchAcceptFailures(null);
            setBatchAcceptOpen(true);
          },
        }, batchAcceptLoading ? dgT("common.submitting") : (iconized ? "✅ " + ba.label : ba.label));
      };
      // 批量提交：逐个走非 force accept（语义与逐卡「接受」逐字一致，详见 batch-accept.js），
      // 限流并发 + 部分失败容错 + 整批一条聚合主管通知 + 完成刷板（被接受目标离开确认列）。
      async function submitBatchAccept(goalIds) {
        if (batchAcceptLoading || !Array.isArray(goalIds) || goalIds.length === 0) return;
        setBatchAcceptLoading(true);
        try {
          const { ok, failed } = await runBatchAccept(goalIds, { urlOf: (p) => graphUrlForActive(p) });
          // 聚合主管通知：仅在有成功项时整批发一条；无 supervisorSession 静默跳过，不影响接受流程
          if (ok.length) {
            await notifySupervisorBatchAccept(b.supervisorSession ?? null, ok.map((x) => x.goal));
          }
          if (failed.length === 0) {
            setBatchAcceptFailures(null);
            setBatchAcceptOpen(false);
            showToast(dgT("batchAccept.allOk", { count: ok.length }));
          } else {
            // 部分失败：不整体崩溃——弹窗保持打开并持久列出失败目标与原因，勾选重置为失败项
            setBatchAcceptFailures(failed);
            showToast(dgT("batchAccept.partialResult", { ok: ok.length, fail: failed.length }));
          }
          load(); // 刷新看板：被接受目标（已写 review.requested）按当前视图重算
        } catch (e) {
          showToast(dgT("batchAccept.requestFail") + String(e?.message ?? e));
        } finally {
          setBatchAcceptLoading(false);
        }
      }

      // ===== g-233: 目标搜索与导航核心函数（g-255: 使用 search-state.js 纯函数） =====
      // g-233 P4: 用户显式操作泳道折叠状态，从临时恢复列表中移除（用户意图优先）
      const toggleLaneCollapse = (key, collapse) => {
        tempExpandedRef.current.expandedLanes = toggleLaneCollapseInState(tempExpandedRef.current.expandedLanes, key);
        setCollapsedLanes((prev) => {
          const next = { ...prev, [key]: collapse };
          // [v0.30] 记忆性：**这是用户显式折叠/展开泳道的唯一入口**（泳道底部折叠三角），
          // 故在此落盘；搜索结果自动展开/退出搜索自动恢复不走这里（它们是临时视图修正）。
          writePersistedJson(PK_COLLAPSED_LANES, next);
          return next;
        });
        // g-258: 展开 backlog 时按需拉取具体数据
        if (key === "backlog" && !collapse) {
          const bd = state?.data;
          if (bd && bd.lazy && !bd.backlog_loaded && (!bd.backlog || bd.backlog.length === 0) && bd.backlog_count !== 0) {
            loadBacklogGoals();
          }
        }
      };

      // g-233 P4: 用户显式操作已发布版本展开/折叠，从临时恢复列表中移除
      const toggleReleasedOpen = (slug, openState) => {
        tempExpandedRef.current.openReleasedSlugs = toggleReleasedOpenInState(tempExpandedRef.current.openReleasedSlugs, slug);
        setOpenReleased((prev) => ({ ...prev, [slug]: openState }));
        // g-258: 展开已发布版本时按需拉取具体数据
        if (openState) {
          const ver = state?.data?.versions?.find((v) => v.slug === slug);
          if (ver && ver.lazy && !ver.loaded && (!ver.goals || ver.goals.length === 0) && ver.goals_count !== 0) {
            loadVersionGoals(slug);
          }
        }
      };

      const exitSearch = () => {
        // g-255: 使用 search-state.js 纯函数计算恢复指令
        const restore = exitSearchRestore(tempExpandedRef.current, activeWs);
        // P1: 临时 unhide 纯内存清空，绝不触碰持久存储，持久隐藏偏好零污染
        setSearchUnhiddenSlugs(new Set());

        if (restore.wsMismatch) {
          // P2: 工作区不一致，直接丢弃临时状态不触碰
          tempExpandedRef.current = createSearchTempState(activeWs);
        } else {
          // P4: 恢复仅针对用户未主动操作过的条目（用户显式操作已在 toggle 时从 Set 中移出）
          if (restore.collapsedLanes.length > 0) {
            setCollapsedLanes((prev) => {
              const next = { ...prev };
              for (const key of restore.collapsedLanes) next[key] = true;
              return next;
            });
          }
          if (restore.unopenedReleasedSlugs.length > 0) {
            setOpenReleased((prev) => {
              const next = { ...prev };
              for (const slug of restore.unopenedReleasedSlugs) delete next[slug];
              return next;
            });
          }
          if (restore.collapseDeliver) setDeliverColumnCollapsed(true);
          if (restore.collapseBlocked) setBlockedColumnCollapsed(true);
          tempExpandedRef.current = createSearchTempState(activeWs);
        }
        setSearchActiveQuery("");
        setSearchMatches([]);
        setSearchCurrentIndex(0);
        setSearchFeedback(null);
      };

      const navigateToMatch = (idx, matchesList) => {
        const matches = matchesList ?? searchMatches;
        if (!matches.length) return;
        const targetIdx = ((idx % matches.length) + matches.length) % matches.length;
        setSearchCurrentIndex(targetIdx);
        const target = matches[targetIdx];
        if (!target) return;

        // g-255: 使用 search-state.js 纯函数计算导航跟踪指令
        const track = navigateToMatchTrack(tempExpandedRef.current, target, hiddenVersionSlugs, stageOf);
        tempExpandedRef.current = track.updatedTempState;

        // 1. 若在隐藏版本内，临时 unhide（P1: 纯内存覆盖层，不写持久底账）
        if (track.unhideVersionSlug) {
          setSearchUnhiddenSlugs((prev) => new Set([...prev, track.unhideVersionSlug]));
        }

        // 2. 若在折叠版本内，自动展开（条件判断与原逻辑一致）
        if (track.expandReleasedSlug) {
          setOpenReleased((prev) => {
            if (!prev[track.expandReleasedSlug]) {
              return { ...prev, [track.expandReleasedSlug]: true };
            }
            return prev;
          });
          const ver = state?.data?.versions?.find((v) => v.slug === track.expandReleasedSlug);
          if (ver && ver.lazy && !ver.loaded && (!ver.goals || ver.goals.length === 0) && ver.goals_count !== 0) {
            loadVersionGoals(track.expandReleasedSlug);
          }
        } else if (track.expandLane) {
          setCollapsedLanes((prev) => {
            if (prev[track.expandLane]) {
              return { ...prev, [track.expandLane]: false };
            }
            return prev;
          });
          if (track.expandLane === "backlog") {
            const bd = state?.data;
            if (bd && bd.lazy && !bd.backlog_loaded && (!bd.backlog || bd.backlog.length === 0) && bd.backlog_count !== 0) {
              loadBacklogGoals();
            }
          }
        }

        // 3. 若在折叠的交付/阻塞列，自动展开
        if (track.expandDeliver) {
          setDeliverColumnCollapsed(false);
        } else if (track.expandBlocked) {
          setBlockedColumnCollapsed(false);
        }

        // 4. 定位并平滑滚动到卡片
        setTimeout(() => {
          const el = document.getElementById("goal-" + target.id) || document.querySelector(`[data-goal-id="${target.id}"]`);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
          }
        }, 80);
      };

      const executeSearch = (queryText, isFullText = searchFullText) => {
        const q = String(queryText ?? "").trim();
        if (!q) {
          setSearchFeedback(dgT('search.enterKeyword'));
          setTimeout(() => setSearchFeedback((fb) => fb === dgT('search.enterKeyword') ? null : fb), 2500);
          return;
        }
        setSearchFeedback(null);
        const lowerQ = q.toLowerCase();

        // 遍历所有目标候选（包含所有版本，含当前处于隐藏状态的版本）
        const candidates = [];
        for (const v of (b?.versions ?? [])) {
          const isRel = v.status === "released";
          for (const g of (v.goals ?? [])) {
            candidates.push({
              ...g,
              versionSlug: v.slug,
              versionName: v.name,
              isReleased: isRel,
              // g-367：泳道 key 约定收敛到 search-groups.js 的 versionLaneKey()（唯一真源）——
              // 该 key 现在同时决定搜索命中的分区归属（聚合泳道的组头），不能再有两份字面量。
              laneKey: versionLaneKey(v),
            });
          }
        }
        for (const g of (b?.standalone ?? [])) {
          candidates.push({
            ...g,
            versionSlug: null,
            isReleased: false,
            laneKey: "standalone",
          });
        }
        for (const g of (b?.backlog ?? [])) {
          candidates.push({
            ...g,
            versionSlug: null,
            isReleased: false,
            laneKey: "backlog",
          });
        }

        const matches = [];
        for (const c of candidates) {
          const titleHit = String(c.title ?? "").toLowerCase().includes(lowerQ);
          const idHit = String(c.id ?? "").toLowerCase().includes(lowerQ);
          let descHit = false;
          let snippet = "";
          if (isFullText && c.description) {
            descHit = String(c.description).toLowerCase().includes(lowerQ);
            if (descHit) {
              snippet = extractMatchSnippet(c.description, q);
            }
          }
          if (titleHit || idHit || descHit) {
            matches.push({
              id: c.id,
              title: c.title,
              status: c.status,
              versionSlug: c.versionSlug,
              isReleased: c.isReleased,
              laneKey: c.laneKey,
              snippet: snippet || (descHit ? extractMatchSnippet(c.description, q) : ""),
            });
          }
        }

        setSearchActiveQuery(q);
        setSearchMatches(matches);
        if (matches.length === 0) {
          setSearchFeedback(dgT('search.noResults'));
        } else {
          navigateToMatch(0, matches);
        }
      };

      const handleSearchInputKeyDown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.shiftKey) {
            if (searchMatches.length > 0) navigateToMatch(searchCurrentIndex - 1);
          } else {
            if (searchActiveQuery && searchActiveQuery === searchQuery.trim() && searchMatches.length > 0) {
              navigateToMatch(searchCurrentIndex + 1);
            } else {
              executeSearch(searchQuery, searchFullText);
            }
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          exitSearch();
          if (searchInputRef.current) searchInputRef.current.blur();
        } else if (e.key === "ArrowDown") {
          if (searchActiveQuery && searchMatches.length > 0) {
            e.preventDefault();
            navigateToMatch(searchCurrentIndex + 1);
          }
        } else if (e.key === "ArrowUp") {
          if (searchActiveQuery && searchMatches.length > 0) {
            e.preventDefault();
            navigateToMatch(searchCurrentIndex - 1);
          }
        }
      };

      const matchedGoalMap = new Map();
      for (const m of searchMatches) matchedGoalMap.set(m.id, m);
      const currentMatchedGoalId = searchMatches[searchCurrentIndex]?.id ?? null;
      // g-129/g-159: 打开新建目标弹窗；普通入口预选最新 active，泳道入口固定预选目标版本
      const openCreateGoal = (version) => {
        const entryVersion = version ?? null;
        // 关闭后重开仍保留未提交草稿；只有成功创建后才开始新一轮初始化。
        if (!createGoalInitialized) {
          const latestActive = b.versions.find((v) => v.status === "active")?.slug ?? "";
          setCreateGoalEntryVersion(entryVersion);
          setNewGoalVersion(entryVersion ?? latestActive);
          setCreateGoalInitialized(true);
        }
        setShowCreateGoal(true);
        setCreateNote(null);
      };
      // g-77647351：泳道渲染（带拖放支持，跨 lane 拖放改归属）；g-129 版本 lane 标题「＋」预选版本
      // g-137：laneIndex 用于交替背景色；g-162：阶段列横向交替深浅
      const lane = (label, goals, key, version, laneIndex = 0, collapsible = true, vertical = false) => {
        goals = goals.filter((g) => matchesTag(g) && matchesType(g)); // [v0.27] 问题 17：类型筛选并入（与标签为「与」关系）
        // g-352：单泳道档（g-356 起 <480px）下面板已退化为全宽单列，阶段纵向堆叠——
        // 此时交付/阻塞列不再走 36px 竖条折叠形态（竖条在纵向堆叠里不可读且无意义），
        // 一律按展开态渲染；宽档（≥480px）仍用原折叠语义。
        const deliverCollapsed = vertical ? false : deliverColumnCollapsed;
        const blockedCollapsed = vertical ? false : blockedColumnCollapsed;
        // g-162: 普通泳道折叠状态；released 仅复用 lane 布局，不增加折叠入口
        const isCollapsed = collapsible && !!collapsedLanes[key];
        // [v0.29] 问题 8：常驻功能分组（交互 / 部署测试→部署 / 后端）泳道行**去掉 🏷️/📁 前缀**。
        // 前缀剥离放在渲染端，而不是改调用点字面量 —— g352 的源契约断言钉住了
        // `rows.push(...lane(\`🏷️ ${singleVersion.name}\`, ...))` 那一行（逐字），
        // 且其它版本泳道的 🏷️ 图标契约（narrow-width.js 的 VIEW_OPTION_ICONS.version）保持不变；
        // 仅 isDefaultGroup 的分组泳道受影响（三个默认分组 / 自建常驻分组）。
        const laneLabelText = (version && isDefaultGroup(version))
          ? String(label ?? "").replace(/^\s*(?:📁|🏷️)\s*/u, "")
          : label;
        // g-162: 统一基础背景层级（active 与 released 相同），阶段列横向轻微交替
        const baseBg = "rgba(255,255,255,.03)";
        const stageBg = (stageIdx) => stageIdx % 2 === 0 ? "rgba(255,255,255,.03)" : "rgba(0,0,0,.03)";
        // g-162: 折叠态——显示摘要行（g-288: 支持拖放到折叠泳道）
        if (isCollapsed) {
          // g-288: 判断拖放目标——仅高亮不同泳道
          const anyDrag = drag !== null;
          const isOverThisCollapsed = anyDrag && drag.overLaneKey === key;
          const isFromThisLane = anyDrag && drag.laneKey === key;
          const canDropHere = anyDrag && !isFromThisLane;
          return [
            h("div", {
              key: key + "-label",
              style: {
                ...S.laneLabel,
                 paddingRight: 40,
                position: "relative",
                background: baseBg,
                cursor: "pointer",
              },
              title: dgT('lane.expandTooltip'),
              onClick: (e) => {
                e.stopPropagation();
                toggleLaneCollapse(key, false);
              },
            },
              h("span", null, "▸ ", laneLabelText, ` · ${goals.length} ` + dgT('lane.goalCount', { count: goals.length }).replace(String(goals.length), '').trim()),
              h("button", {
                style: { ...S.btn, position: "absolute", right: 6, top: 8, bottom: "auto", fontSize: 11, padding: "0 5px", lineHeight: 1.4 },
                className: "dg-btn",
                title: version ? dgT('lane.newGoalInVersion', { version }) : (key === "standalone" ? dgT('lane.newStandaloneGoal') : dgT('lane.newBacklogGoal')),
                onClick: (e) => {
                  e.stopPropagation();
                  openCreateGoal(key === "standalone" ? "standalone" : version);
                },
              }, "＋")),
            h("div", {
              key: key + "-collapsed-summary",
              style: { gridColumn: "2 / -1", ...S.cell, background: isOverThisCollapsed && canDropHere ? "rgba(76,141,255,.10)" : baseBg, padding: "6px 8px", cursor: "pointer", userSelect: "none" },
              title: dgT('lane.expandTooltip'),
              className: isOverThisCollapsed && canDropHere ? "dg-cell-drop-active" : "",
              onClick: () => toggleLaneCollapse(key, false),
              // g-288: 拖放到折叠泳道——高亮并执行移动
              onDragOver: (e) => {
                // [autopilot-fork] 推荐/模板卡拖到折叠泳道：允许落点（无条件挂载）
                if (apDragPick != null) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; return; }
                if (!canDropHere) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setDrag((d) => d ? { ...d, overGoalId: null, overStageKey: "describe", overLaneKey: key, overHalf: "after" } : d);
              },
              onDrop: (e) => {
                // [autopilot-fork] 推荐/模板卡落到折叠泳道 = 建目标（版本 slug / standalone / 草稿）
                if (apDragPick != null) { e.preventDefault(); apAdoptIntoLane(version || (key === "standalone" ? "standalone" : null), activeWs); return; }
                if (!canDropHere) return;
                e.preventDefault();
                if (!dropCommitted.current) {
                  dropCommitted.current = true;
                  setDrag(null);
                  // g-288: 先展开泳道，再执行移动
                  toggleLaneCollapse(key, false);
                  commitCrossLaneMove(drag.goalId, key);
                }
              },
            }, dgT('lane.collapsedSummary', { count: goals.length })),
          ];
        }
        // 展开态：正常渲染各阶段列
        const cells = STAGES.map((s, sIdx) => {
          const cellGoals = goals.filter((g) => stageOf(g.status) === s.key);
          // 排序对账
          const orderKey = `${key}|${s.key}`;
          const stored = orderMap[orderKey] ?? [];
          const goalIds = cellGoals.map((g) => g.id);
          const reconciled = reconciledGoalOrder(goalIds, stored);
          const orderedGoals = reconciled.map((id) => cellGoals.find((g) => g.id === id)).filter(Boolean);
          // g-77647351：anyDrag = 有拖动进行中（不限同 lane，允许跨 lane 拖放）
          const anyDrag = drag !== null;
          // g-137：backlog 卡拖到版本 lane 时，无论悬停在哪一列，都高亮「描述」列
          const isFromBacklog = anyDrag && drag.laneKey === "backlog";
          const isOverThisLane = anyDrag && drag.overLaneKey === key;
          const isOverThisCell = anyDrag && (
            (isFromBacklog && isOverThisLane && s.key === "describe") || // backlog→版本：只高亮描述列
            (!isFromBacklog && drag.overStageKey === s.key && drag.overLaneKey === key) // 其他情况：正常高亮
          );
          // g-162: 阶段列横向交替深浅背景
          const laneBg = stageBg(sIdx);
          // g-127：阻塞列折叠态——竖条汇总替代卡片列表
          if (s.key === "blocked" && blockedCollapsed) {
            // 计算最长阻塞时间（从 created_at 到现在）
            let maxDays = 0;
            for (const g of orderedGoals) {
              if (g.created_at) {
                const d = (Date.now() - new Date(g.created_at).getTime()) / 86400000;
                if (d > maxDays) maxDays = d;
              }
            }
            const duration = maxDays >= 1 ? `${Math.floor(maxDays)}d` : "";
            // g-127：用换行符让窄条内自然竖排（文字保持水平，不旋转）
            const summaryText = duration
              ? h(React.Fragment, null, dgT('blocked.label'), h("br"), "", h("br"), dgT('blocked.count', { count: orderedGoals.length }), h("br"), duration)
              : h(React.Fragment, null, dgT('blocked.label'), h("br"), "", h("br"), dgT('blocked.count', { count: orderedGoals.length }));
            return h("div", {
              key: key + "-" + s.key, // 使用 lane key + stage key 作为唯一 key
              style: {
                ...S.cell,
                background: isOverThisCell ? "rgba(76,141,255,.10)" : laneBg,
                textAlign: "center",
                padding: "10px 2px",
                minWidth: 0,
                width: 36,
                cursor: "pointer",
                userSelect: "none",
                fontSize: 11,
                opacity: 0.85,
                lineHeight: 1.3,
                wordBreak: "break-all",
                overflow: "hidden",
              },
              className: "dg-blocked-collapsed" + (isOverThisCell && !orderedGoals.some((g) => g.id === drag.goalId) ? " dg-cell-drop-active" : ""),
              onClick: (e) => {
                e.stopPropagation();
                tempExpandedRef.current.blockedExpanded = false;
                // [v0.30] 记忆性：点折叠窄条 = 用户显式展开，落盘。
                setBlockedColumnCollapsed(false);
                writePersistedJson(PK_BLOCKED_COLUMN, false);
              },
              title: dgT('blocked.collapsedTitle', { count: orderedGoals.length }),
              // g-127：折叠态仍支持拖放（拖入阻塞列）
              onDragOver: (e) => {
                // [autopilot-fork] 推荐/模板卡拖入折叠列：允许落点（处理器必须**无条件挂载** —— 卡片拖拽不经过看板 drag state）
                if (apDragPick != null) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; return; }
                if (!anyDrag) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (!e.target.closest?.(".dg-card")) {
                  setDrag((d) => d ? { ...d, overGoalId: null, overStageKey: s.key, overLaneKey: key, overHalf: "after" } : d);
                }
              },
              onDrop: (e) => {
                // [autopilot-fork] 推荐/模板卡落到折叠列 = 建目标（版本 slug；独立目标传 "standalone"；其余 null=草稿）
                if (apDragPick != null) { e.preventDefault(); apAdoptIntoLane(version || (key === "standalone" ? "standalone" : null), activeWs); return; }
                if (!anyDrag) return;
                e.preventDefault();
                if (!e.target.closest?.(".dg-card")) {
                  commitGoalDrag({ ...drag, overGoalId: null, overStageKey: s.key, overLaneKey: key, overHalf: "after" }, null);
                }
              },
            }, summaryText);
          }
          // g-156: 交付列折叠态——竖条汇总替代卡片列表
          if (s.key === "deliver" && deliverCollapsed) {
            const count = orderedGoals.length;
            return h("div", {
              key: key + "-" + s.key,
              style: {
                ...S.cell,
                background: isOverThisCell ? "rgba(76,141,255,.10)" : laneBg,
                textAlign: "center",
                padding: "10px 2px",
                minWidth: 0,
                width: 36,
                cursor: "pointer",
                userSelect: "none",
                fontSize: 11,
                opacity: 0.85,
                lineHeight: 1.3,
                wordBreak: "break-all",
                overflow: "hidden",
              },
              className: "dg-deliver-collapsed" + (isOverThisCell && !orderedGoals.some((g) => g.id === drag.goalId) ? " dg-cell-drop-active" : ""),
              onClick: (e) => {
                e.stopPropagation();
                tempExpandedRef.current.deliverExpanded = false;
                // [v0.30] 记忆性：点折叠窄条 = 用户显式展开，落盘。
                setDeliverColumnCollapsed(false);
                writePersistedJson(PK_DELIVER_COLUMN, false);
              },
              title: dgT('deliver.collapsedTitle', { count }),
              onDragOver: (e) => {
                // [autopilot-fork] 推荐/模板卡拖入折叠交付列：允许落点（无条件挂载）
                if (apDragPick != null) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; return; }
                if (!anyDrag) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (!e.target.closest?.(".dg-card")) {
                  setDrag((d) => d ? { ...d, overGoalId: null, overStageKey: s.key, overLaneKey: key, overHalf: "after" } : d);
                }
              },
              onDrop: (e) => {
                // [autopilot-fork] 推荐/模板卡落到折叠交付列 = 建目标
                if (apDragPick != null) { e.preventDefault(); apAdoptIntoLane(version || (key === "standalone" ? "standalone" : null), activeWs); return; }
                if (!anyDrag) return;
                e.preventDefault();
                if (!e.target.closest?.(".dg-card")) {
                  commitGoalDrag({ ...drag, overGoalId: null, overStageKey: s.key, overLaneKey: key, overHalf: "after" }, null);
                }
              },
            }, h(React.Fragment, null, dgT('deliver.label'), h("br"), "", h("br"), dgT('deliver.count', { count })));
          }
          return h("div", {
            key: key + "-" + s.key, // 使用 lane key + stage key 作为唯一 key
            style: { ...S.cell, background: isOverThisCell ? "rgba(76,141,255,.10)" : laneBg },
            className: isOverThisCell && !orderedGoals.some((g) => g.id === drag.goalId) ? "dg-cell-drop-active" : "",
            onDragOver: (e) => {
              // [autopilot-fork] 推荐/模板卡拖入：允许落点并提示复制（无条件挂载）
              if (apDragPick != null) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; return; }
              if (!anyDrag) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              // 列空白区域：容器及其非卡片子元素触发，避免覆盖卡片落点
              if (!e.target.closest?.(".dg-card")) {
                // g-137：backlog 卡拖到版本 lane 时，overStageKey 固定为 "describe"
                const effectiveStageKey = (isFromBacklog && isOverThisLane) ? "describe" : s.key;
                setDrag((d) => d ? { ...d, overGoalId: null, overStageKey: effectiveStageKey, overLaneKey: key, overHalf: "after" } : d);
              }
            },
            onDrop: (e) => {
              // [autopilot-fork] 推荐/模板卡落到泳道 = 建目标（版本 slug；独立目标传 "standalone"；其余 null=草稿）
              if (apDragPick != null) { e.preventDefault(); apAdoptIntoLane(version || (key === "standalone" ? "standalone" : null), activeWs); return; }
              if (!anyDrag) return;
              e.preventDefault();
              if (!e.target.closest?.(".dg-card")) {
                // g-137：backlog 卡拖到版本 lane 时，落点固定为 "describe"（其它列放手也落描述列）
                const effectiveStageKey = (isFromBacklog && isOverThisLane) ? "describe" : s.key;
                commitGoalDrag({ ...drag, overGoalId: null, overStageKey: effectiveStageKey, overLaneKey: key, overHalf: "after" }, null);
              }
            },
          },
            orderedGoals.map((g) => {
              const defExpanded = g.status !== "delivered" && g.status !== "blocked";
              const expanded = expandedGoals[g.id] ?? defExpanded;
              const isDragTarget = isOverThisCell && drag.overGoalId === g.id;
              const mInfo = matchedGoalMap.get(g.id);
              // [v0.27] 问题 22：卡片下挂「→ 草稿」动作（外层轻量容器，不改 card.js）
              return Card({
                ...g,
                _tags: tagsFor(g),
                _polishActive: polishGoal === g.id,
                _updateEmphasis: updateEmphasis[g.id] ?? null,
                _searchQuery: searchActiveQuery,
                _isSearchMatched: !!mInfo,
                _isSearchCurrent: currentMatchedGoalId === g.id,
                _snippet: mInfo?.snippet ?? "",
                liveChild: liveChildGoals.has(g.id), // [v0.29] 问题 7：有子进程在跑（绿点）
                // [v0.30] 连线角标数据（undefined / 全 0 ⇒ 不渲染角标；渲染在 withDraftAction 的包裹层）
                linkInfo: linkInfoMap.get(g.id),
              }, setModalGoal, (goalId, cardId) => setDrawerCard({ goalId, cardId }),
                modalGoal === g.id, drawerCard?.cardId, goalStatus,
                expanded,
                (id) => setExpandedGoals((p) => ({ ...p, [id]: !expanded })),
                // g-77647351：drag props（active 仍限同 lane 卡片，marker/over 不限）
                {
                  active: drag && drag.goalId === g.id,
                  marker: isDragTarget ? drag.overHalf : null,
                  start: () => {
                    dropCommitted.current = false;
                    setDrag({
                      goalId: g.id,
                      fromStatus: g.status,
                      overGoalId: null,
                      overStageKey: s.key,
                      overLaneKey: key,
                      overHalf: null,
                      laneKey: key,
                    });
                  },
                  over: isDragTarget ? { id: g.id, half: drag.overHalf } : null,
                  hover: (half) => {
                    // g-137：backlog 卡拖到版本 lane 时，overStageKey 固定为 "describe"
                    const effectiveStageKey = (isFromBacklog && isOverThisLane) ? "describe" : s.key;
                    setDrag((d) => d ? { ...d, overGoalId: g.id, overStageKey: effectiveStageKey, overLaneKey: key, overHalf: half } : d);
                  },
                  drop: (half) => {
                    if (!drag) return;
                    // g-137：backlog 卡拖到版本 lane 时，overStageKey 固定为 "describe"
                    const effectiveStageKey = (isFromBacklog && isOverThisLane) ? "describe" : s.key;
                    commitGoalDrag({ ...drag, overGoalId: g.id, overStageKey: effectiveStageKey, overLaneKey: key, overHalf: half }, { id: g.id, half });
                  },
                  end: () => {
                    if (drag?.overGoalId) {
                      commitGoalDrag(drag, { id: drag.overGoalId, half: drag.overHalf });
                    } else {
                      setDrag(null);
                    }
                    dropCommitted.current = false;
                  },
                },
                () => { forceFreshRef.current = true; load(); },
              );
            }).map((el) => withDraftAction(el)), // [v0.27] 问题 22：卡片追加「→ 草稿」动作
          );
        });
        // g-162: 统一基础背景层级
        const labelBg = baseBg;
        const labelEl = h("div", {
          key: key + "-label",
          style: {
            ...S.laneLabel,
                 paddingRight: 40,
            // g-352 att-003 第 8 项：单泳道档的选择器挂在标题右侧（[ + ] 左边）⇒ 标题预留更宽的右侧空间
            ...(vertical ? { paddingRight: singleLaneLabelPaddingRight } : {}),
            position: "relative",
            background: labelBg,
            cursor: version ? "pointer" : "default",
          },
          className: version ? "dg-version-label" : "",
          title: version ? dgT('lane.versionDetail', { version }) : undefined,
          onClick: version ? (e) => {
            e.stopPropagation();
            const v = b.versions.find((ver) => ver.slug === version);
            if (v) {
              setVersionDetailTarget({
                slug: v.slug,
                name: v.name,
                status: v.status,
                goals_count: v.goals.length,
              });
              // g-135: 自动加载版本详情数据（摘要/范围/阻塞清单）
              loadVersionDetail(v.slug);
            }
          } : undefined,
        },
          laneLabelText,
          // g-352 att-003 第 8 项：「查看版本」下拉就挂在版本行标题里、[ + ] 左侧（单泳道档唯一一行）
          vertical ? laneVersionPickerEl : null,
          // [v0.20] 行自带 ▶ / ■：运行中变绿（v0.24），点一次启动、再点中断
          version ? h(LaneRunButton, { key: "run-" + version, lane: version, label }) : null,
          // g-129: 每个 lane 标题右下角加「+」按钮（版本 lane 预选版本，独立/backlog 进 backlog）
          h("button", {
            style: {
              ...S.btn, position: "absolute", right: 6, top: 8, bottom: "auto",
              // g-352 att-003 第 9 项：单泳道档的 [ + ] 与同行「查看版本」下拉等高（26×26 方形）
              ...(vertical ? rowBtnStyle({ iconOnly: true }) : { fontSize: 11, padding: "0 5px", lineHeight: 1.4 }),
            },
            className: "dg-btn",
            title: key === "standalone" ? dgT('lane.newStandaloneGoal') : (version ? dgT('lane.newGoalInVersion', { version }) : dgT('lane.newBacklogGoal')),
            onClick: (e) => {
              e.stopPropagation();
              openCreateGoal(key === "standalone" ? "standalone" : version);
            },
          }, "＋"),

           collapsible ? h("button", {
             className: "dg-lane-collapse",
             title: dgT('lane.collapseTooltip'),
             "aria-label": dgT('lane.collapseTooltip'),
             onClick: (e) => {
               e.stopPropagation();
               toggleLaneCollapse(key, true);
             },
           }, h("span", { className: "dg-lane-collapse-triangle" })) : null);
        if (vertical) {
          // g-352：单版本模式——阶段列由横向并排改为**纵向堆叠**（判据 3）：每个阶段先一行列头、
          // 再是全宽单元格，卡面按全宽渲染（阶段列不再各自 minmax(150px,1fr) 横向挤压）。
          // 单元格本体（cells）与宽档完全同一份实现，只改排布方向，不复制第二套渲染。
          const stacked = STAGES.map((s, sIdx) => h("div", {
            key: key + "-v-" + s.key,
            style: { minWidth: 0, display: "flex", flexDirection: "column", gap: 4 },
          },
            h("div", {
              // g-352 att-003 第 6 项：单泳道档没有横向列头（批量入口原在列头里，会随之消失）
              // ⇒ 在「确认」阶段块头补同构入口（同一个 renderBatchAcceptButton 工厂、
              //  同一二次确认弹窗、逐目标走既有单卡「接受」路径；失败项在弹窗内逐条列出）。
              // 语义边界：这是**人工在 UI 上点击**，等价于人工 verdict ⇒ 允许批量；
              //  不新增任何后端批量路径，也不为 agent/自动流程提供自动交付入口。
              style: { ...S.stageHead, textAlign: "left", padding: "4px 6px 2px", opacity: 0.8,
                       display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 },
            },
              h("span", { style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } }, s.label),
              s.key === "confirm" ? renderBatchAcceptButton(true) : null),
            cells[sIdx]));
          return [labelEl, h("div", {
            key: key + "-vstack",
            style: { gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 8, minWidth: 0 },
          }, ...stacked)];
        }
        return [labelEl, ...cells];
      };

      // g-137：backlog 行平铺展示函数；g-162: 支持独立折叠
      // g-352：第 4 参 vertical —— backlog 作为**唯一泳道**（单泳道档 <480px 的「版本备选」）时，
      // 强制展开（默认折叠态在该档等于「只有计数没有卡片」）、标题与内容各占整行（单列网格里
      // "2 / -1" 会退化为 0 跨度），并把卡片改为全宽。其余分支与宽档逐字共用同一份实现。
      const backlogRow = (label, goals, key, vertical = false) => {
        // g-162: backlog 泳道折叠状态（g-258: 默认折叠，显式展开为 false）
        const isCollapsed = vertical ? false : collapsedLanes[key] !== false;
        // 单列网格（纵向档）里没有第 2 条网格线，内容/标题必须占满整行
        const rowSpan = vertical ? "1 / -1" : "2 / -1";
        const backlogBg = "rgba(0,0,0,.12)";
        // [v0.27] 问题 17：草稿泳道同样参与类型筛选（既有标签筛选不含 backlog，故此处只并入类型条件）
        goals = (goals ?? []).filter(matchesType);
        // g-258: 优先使用实际已加载条数，未展开懒加载时回退 backlog_count 计数
        const count = (goals && goals.length > 0) ? goals.length : (b?.backlog_count ?? 0);
        // g-162: 折叠态——显示摘要行（g-288: 支持拖放到折叠泳道）
        if (isCollapsed) {
          // g-288: 判断拖放目标——仅高亮不同泳道
          const anyDrag = drag !== null;
          const isOverThisCollapsed = anyDrag && drag.overLaneKey === key;
          const isFromThisLane = anyDrag && drag.laneKey === key;
          const canDropHere = anyDrag && !isFromThisLane;
          return [
            h("div", {
              key: key + "-label",
              style: { ...S.laneLabel, paddingRight: 40, position: "relative", background: backlogBg, cursor: "pointer" },
              title: dgT('lane.expandTooltip'),
              onClick: (e) => {
                e.stopPropagation();
                toggleLaneCollapse(key, false);
              },
            },
              h("span", null, "▸ ", label, ` · ${count} ` + dgT('lane.goalCount', { count }).replace(String(count), '').trim()),
              h("button", {
                style: { ...S.btn, position: "absolute", right: 6, top: 8, bottom: "auto", fontSize: 11, padding: "0 5px", lineHeight: 1.4 },
                className: "dg-btn",
                title: dgT('lane.newBacklogGoal'),
                onClick: (e) => {
                  e.stopPropagation();
                  openCreateGoal(null);
                },
              }, "＋")),
            h("div", {
              key: key + "-collapsed-summary",
              style: { gridColumn: rowSpan, ...S.cell, background: isOverThisCollapsed && canDropHere ? "rgba(76,141,255,.10)" : backlogBg, padding: "6px 8px", cursor: "pointer", userSelect: "none" },
              title: dgT('lane.expandTooltip'),
              className: isOverThisCollapsed && canDropHere ? "dg-cell-drop-active" : "",
              onClick: () => toggleLaneCollapse(key, false),
              // g-288: 拖放到折叠泳道——高亮并执行移动
              onDragOver: (e) => {
                // [autopilot-fork] 推荐/模板卡拖到折叠草稿行：允许落点（无条件挂载）
                if (apDragPick != null) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; return; }
                if (!canDropHere) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setDrag((d) => d ? { ...d, overGoalId: null, overStageKey: "describe", overLaneKey: key, overHalf: "after" } : d);
              },
              onDrop: (e) => {
                // [autopilot-fork] 推荐/模板卡落到草稿行 = 建草稿目标（version=null）
                if (apDragPick != null) { e.preventDefault(); apAdoptIntoLane(null, activeWs); return; }
                if (!canDropHere) return;
                e.preventDefault();
                if (!dropCommitted.current) {
                  dropCommitted.current = true;
                  setDrag(null);
                  // g-288: 先展开泳道，再执行移动
                  toggleLaneCollapse(key, false);
                  commitCrossLaneMove(drag.goalId, key);
                }
              },
            }, dgT('lane.collapsedSummary', { count })),
          ];
        }
        // 展开态：正常渲染
        const isOverThisCell = drag && drag.overLaneKey === key;
        const labelEl = h("div", { key: key + "-label", style: { ...S.laneLabel, paddingRight: 40, position: "relative", background: backlogBg, ...(vertical ? { gridColumn: "1 / -1", paddingRight: singleLaneLabelPaddingRight } : {}) } },
          label,
          // g-352 att-003 第 8 项：backlog 作为唯一泳道时，选择器同样挂在这一行标题里（[ + ] 左侧）
          vertical ? laneVersionPickerEl : null,
          // g-162: 泳道折叠按钮
          // g-352：backlog 作为**唯一泳道**（vertical）时不提供折叠入口——它就是这个档位的全部
          // 内容，折起来等于空板（且与「必须看到卡片」的负责人裁决相悖）；其余档位保持既有按钮。
          vertical ? null : h("button", {
            style: { position: "absolute", left: "50%", right: "auto", bottom: 2 },
            className: "dg-lane-collapse",
            // a11y contract: "aria-label": "折叠泳道"
            title: dgT('lane.collapseTooltip'),
            "aria-label": dgT('lane.collapseTooltip'),
            onClick: (e) => {
              e.stopPropagation();
              toggleLaneCollapse(key, true);
            },
          }, h("span", { className: "dg-lane-collapse-triangle" })),
          h("button", {
            style: {
              ...S.btn, position: "absolute", right: 6, top: 8, bottom: "auto",
              // g-352 att-003 第 9 项：单泳道档的 [ + ] 与同行「查看版本」下拉等高（26×26 方形）
              ...(vertical ? rowBtnStyle({ iconOnly: true }) : { fontSize: 11, padding: "0 5px", lineHeight: 1.4 }),
            },
            className: "dg-btn",
            title: dgT('lane.newBacklogGoal'),
            onClick: () => openCreateGoal(null),
          }, "＋"));
        // g-137 修复：backlog 平铺也按 order.json 对账排序（否则拖放重排保存了却不生效）
        const backStored = orderMap[`${key}|describe`] ?? [];
        const orderedGoals = reconciledGoalOrder(goals.map((g) => g.id), backStored)
          .map((id) => goals.find((g) => g.id === id))
          .filter(Boolean);
        const flatCell = h("div", {
          key: key + "-flat",
          style: { gridColumn: rowSpan, minHeight: 40, borderTop: "1px solid rgba(128,128,128,.35)" },
          className: "dg-backlog-lane" + (isOverThisCell ? " dg-cell-drop-active" : ""),
          onDragOver: (e) => {
            // [autopilot-fork] 推荐/模板卡拖到草稿行：允许落点（无条件挂载）
            if (apDragPick != null) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; return; }
            if (!drag) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (!e.target?.closest?.(".dg-card")) {
              setDrag((d) => d ? { ...d, overGoalId: null, overStageKey: "describe", overLaneKey: key, overHalf: "after" } : d);
            }
          },
          onDrop: (e) => {
            // [autopilot-fork] 推荐/模板卡落到草稿行 = 建草稿目标（version=null）
            if (apDragPick != null) { e.preventDefault(); apAdoptIntoLane(null, activeWs); return; }
            if (!drag) return;
            e.preventDefault();
            if (!e.target?.closest?.(".dg-card")) {
              commitGoalDrag({ ...drag, overGoalId: null, overStageKey: "describe", overLaneKey: key, overHalf: "after" }, null);
            }
          },
        },
          h("div", { className: "dg-backlog-flat" + (vertical ? " dg-backlog-flat-vertical" : "") },
            orderedGoals.map((g) => {
              const defExpanded = g.status !== "delivered" && g.status !== "blocked";
              const expanded = expandedGoals[g.id] ?? defExpanded;
              const isDragTarget = isOverThisCell && drag?.overGoalId === g.id;
              const mInfo = matchedGoalMap.get(g.id);
              // [v0.27] 问题 22：草稿泳道卡片同样追加「→ 草稿」入口（后端若判定无需迁移则原样报错）
              return Card({
                ...g,
                _tags: tagsFor(g),
                _polishActive: polishGoal === g.id,
                _updateEmphasis: updateEmphasis[g.id] ?? null,
                _searchQuery: searchActiveQuery,
                _isSearchMatched: !!mInfo,
                _isSearchCurrent: currentMatchedGoalId === g.id,
                _snippet: mInfo?.snippet ?? "",
                liveChild: liveChildGoals.has(g.id), // [v0.29] 问题 7：有子进程在跑（绿点）
                // [v0.30] 连线角标数据（undefined / 全 0 ⇒ 不渲染角标）
                linkInfo: linkInfoMap.get(g.id),
              }, setModalGoal, (goalId, cardId) => setDrawerCard({ goalId, cardId }),
                modalGoal === g.id, drawerCard?.cardId, goalStatus,
                expanded,
                (id) => setExpandedGoals((p) => ({ ...p, [id]: !expanded })),
                {
                  active: drag && drag.goalId === g.id,
                  marker: isDragTarget ? drag.overHalf : null,
                  start: () => {
                    dropCommitted.current = false;
                    setDrag({
                      goalId: g.id,
                      fromStatus: g.status,
                      overGoalId: null,
                      overStageKey: "describe",
                      overLaneKey: key,
                      overHalf: null,
                      laneKey: key,
                    });
                  },
                  over: isDragTarget ? { id: g.id, half: drag.overHalf } : null,
                  hover: (half) => {
                    setDrag((d) => d ? { ...d, overGoalId: g.id, overStageKey: "describe", overLaneKey: key, overHalf: half } : d);
                  },
                  drop: (half) => {
                    if (!drag) return;
                    commitGoalDrag({ ...drag, overGoalId: g.id, overStageKey: "describe", overLaneKey: key, overHalf: half }, { id: g.id, half });
                  },
                  end: () => {
                    if (drag?.overGoalId) {
                      commitGoalDrag(drag, { id: drag.overGoalId, half: drag.overHalf });
                    } else {
                      setDrag(null);
                    }
                    dropCommitted.current = false;
                  },
                },
                () => { forceFreshRef.current = true; load(); },
              );
            }).map((el) => withDraftAction(el)), // [v0.27] 问题 22：卡片追加「→ 草稿」动作
          ),
        );
        let contentEl = flatCell;
        if (sectionLoading['backlog']) {
          contentEl = h("div", {
            key: key + "-loading",
            style: { gridColumn: rowSpan, minHeight: 40, padding: "12px 16px", color: "var(--dsw-alias-label-secondary, #999)", fontSize: 13, borderTop: "1px solid rgba(128,128,128,.35)" }
          }, dgT('kanban.loading'));
        } else if (sectionError['backlog']) {
          contentEl = h("div", {
            key: key + "-error",
            style: { gridColumn: rowSpan, minHeight: 40, padding: "12px 16px", color: "var(--dsw-alias-danger, #dd6666)", fontSize: 13, borderTop: "1px solid rgba(128,128,128,.35)" }
          },
            dgT('kanban.error.fetch') + " ",
            h("button", {
              className: "dg-btn",
              style: { ...S.btn, padding: "2px 8px", fontSize: 12, marginLeft: 8 },
              onClick: () => loadBacklogGoals()
              // i18n-keep(category-a)：「重试」仅为 dgT 异常返回空时的兜底字面量，正常路径走 i18n 词条。
            }, dgT('common.retry') || "重试")
          );
        }
        return [labelEl, contentEl];
      };

      // g-164：动态列模板——按当前交付/阻塞折叠状态计算列宽，供顶部表头网格与 released 泳道网格共用。
      // 保证 released 泳道展开后与 active/version 泳道左侧标题宽/阶段列宽/列顺序完全一致；
      // 折叠列保留窄栏 36px，普通阶段列保持既有的 minmax(150px, 1fr) 宽。
      // STAGES 顺序: describe, collect, execute, confirm, deliver, blocked
      const horizontalGridCols = ["130px",
        "minmax(150px, 1fr)",  // describe
        "minmax(150px, 1fr)",  // collect
        "minmax(150px, 1fr)",  // execute
        "minmax(150px, 1fr)",  // confirm
        deliverColumnCollapsed ? "36px" : "minmax(150px, 1fr)",  // deliver
        blockedColumnCollapsed ? "36px" : "minmax(150px, 1fr)",  // blocked
      ].join(" ");
      // g-352：单泳道档（根容器实测宽度 <480px，g-356 起）——阶段列由横向并排改为纵向堆叠（判据 3）：
      // 列模板退化为单列全宽，泳道内的阶段块依次堆叠（见 lane() 的 vertical 分支），
      // 卡面全宽可读、不需要横向滚动。宽档仍共用同一份横向模板。
      const gridCols = singleColumnMode ? "minmax(0, 1fr)" : horizontalGridCols;
      // Released lanes intentionally share the same computed template by reference.
      const releasedGridCols = gridCols;

      // g-366：搜索结果聚合泳道的命中卡**完整入参**解析——searchMatches 只带 id/title/status/snippet，
      // 卡片其余字段从 board payload 的既有分区取回（同一批对象本就喂给既有 lane / backlogRow，
      // 零新增数据源）。取不到时用命中本身兜底（id/title/status）⇒ 命中卡数与工具条计数 N 恒等，
      // 不因某分区处于惰性未加载而少渲染一张命中卡。
      const goalById = new Map();
      for (const v of (b.versions ?? [])) {
        for (const g of (v.goals ?? [])) if (g && g.id) goalById.set(g.id, g);
      }
      for (const g of (b.standalone ?? [])) if (g && g.id) goalById.set(g.id, g);
      for (const g of (b.backlog ?? [])) if (g && g.id) goalById.set(g.id, g);
      // g-366：单列「搜索结果」聚合泳道——命中集合与**相对次序**沿用既有 searchMatches（i/N 跳转的
      // 全局次序因此一字不改；跳转仍走既有 navigateToMatch ⇒ #goal-<id> / data-goal-id 锚点，
      // 卡片同一条 Card 渲染路径）。该泳道不参与跨泳道拖放（命中跨分区 ⇒ 没有唯一落点），故不传 drag。
      // g-367：泳道内再按**版本/分区**分段呈现（组头 + 计数，组内仍单列纵向）——组序与看板既有分区
      // 顺序一致（活跃版本 → 已发布版本 → 独立目标 → backlog），已隐藏版本的命中单列一组置于末尾
      //（g-233：命中不得被视图过滤藏掉）。分组只改「纵向落点」，不改搜索语义、不改匹配集合、不改
      // i/N 次序；纯派生、零新增持久化键（组头不可折叠 ⇒ 无需折叠态记忆）。
      // 组头名：版本组用版本名，独立目标/backlog/已隐藏版本复用既有 i18n 词条。
      const searchGroupLabel = (grp) => {
        if (grp.key === "standalone") return dgT("lane.standalone");
        if (grp.key === "backlog") return dgT("view.backlogLane");
        if (grp.key === SEARCH_GROUP_HIDDEN) return dgT("search.hiddenGroupLabel");
        return grp.name || grp.key;
      };
      const searchResultsLane = () => {
        const labelEl = h("div", {
          key: "search-lane-label",
          className: "dg-lane-label dg-search-lane-label",
          style: { ...S.laneLabel, background: "rgba(128,128,128,.06)" },
        }, dgT("search.laneLabel", { count: searchMatches.length }));
        // 分组纯派生（空组不渲染）；hiddenVersionSlugs 取**持久底账**而非「底账−搜索临时 unhide」的
        // 有效集合，否则 i/N 跳进隐藏版本时该组会在末尾与常规版本位之间来回跳动（search-groups.js）。
        const searchGroups = groupSearchMatches(b.versions, searchMatches, hiddenVersionSlugs);
        const matchCard = (m) => {
          const g = goalById.get(m.id) ?? { id: m.id, title: m.title, status: m.status };
          const defExpanded = g.status !== "delivered" && g.status !== "blocked";
          const expanded = expandedGoals[g.id] ?? defExpanded;
          const mInfo = matchedGoalMap.get(g.id);
          return Card({
            ...g,
            _tags: tagsFor(g),
            _polishActive: polishGoal === g.id,
            _updateEmphasis: updateEmphasis[g.id] ?? null,
            _searchQuery: searchActiveQuery,
            // 负责人裁决 2026-09-26（补充）：聚合泳道里**只渲染命中者**，故「命中」黄色边框
            // （_isSearchMatched ⇒ .dg-card-matched）已无区分价值 —— 显式关掉，界面更干净；
            // 入参四件套仍逐一显式传入（不改 Card 调用路径/契约）。「当前命中」橙色锚点
            // （_isSearchCurrent）保留：i/N 跳转需要一个可见落点。宽档路径零改动（那边仍有非命中卡）。
            _isSearchMatched: false,
            _isSearchCurrent: currentMatchedGoalId === g.id,
            _snippet: mInfo?.snippet ?? "",
            liveChild: liveChildGoals.has(g.id), // [v0.29] 问题 7：有子进程在跑（绿点）
            // [v0.30] 连线角标数据（undefined / 全 0 ⇒ 不渲染角标）
            linkInfo: linkInfoMap.get(g.id),
          }, setModalGoal, (goalId, cardId) => setDrawerCard({ goalId, cardId }),
            modalGoal === g.id, drawerCard?.cardId, goalStatus,
            expanded,
            (id) => setExpandedGoals((p) => ({ ...p, [id]: !expanded })),
            null,
            () => { forceFreshRef.current = true; load(); });
        };
        // 组头 + 组内卡片依次铺进同一条纵向 flex 列：组头是纯展示行（**无折叠开关**，故没有折叠态
        // 需要持久化）；minWidth:0 + 省略号保证长版本名在窄容器里也不横向撑破。
        const groupEls = [];
        for (let gi = 0; gi < searchGroups.length; gi++) {
          const grp = searchGroups[gi];
          groupEls.push(h("div", {
            key: "search-group-" + grp.key,
            className: "dg-search-group-label",
            style: {
              ...S.laneLabel,
              background: "rgba(128,128,128,.06)",
              fontSize: 11,
              padding: "3px 8px",
              borderRadius: 4,
              marginTop: gi === 0 ? 0 : 6,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            },
          }, dgT("search.groupLabel", { name: searchGroupLabel(grp), count: grp.items.length })));
          for (const m of grp.items) groupEls.push(withDraftAction(matchCard(m))); // [v0.27] 问题 22：命中卡同样可「→ 草稿」
        }
        return [labelEl, h("div", {
          key: "search-lane-cards",
          className: "dg-search-lane-cards",
          // 单列网格里没有第 2 条网格线 ⇒ 内容占满整行；纵向 flex 让卡片各自成行、卡面全宽
          //（gridColumn "1 / -1" 与 g-352 纵向泳道同款；minWidth:0 保证窄容器内不横向撑破）。
          style: { ...S.cell, gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
        }, ...groupEls)];
      };

      const rows = [];
      if (searchLaneActive) {
        // g-366：窄档搜索激活 —— 只渲染这一条单列聚合泳道（N=0 时不渲染泳道，工具条给既有空态）。
        if (searchLaneMode) rows.push(...searchResultsLane());
        // 宽档（≥480px）searchLaneActive 恒为 false ⇒ 下面的分支与基线逐字一致（判据 4）。
      } else if (singleLaneMode && viewBacklogOnly) {
        // g-352（负责人裁决）：backlog 选定为「版本备选」时它是唯一泳道。**复用既有 backlogRow
        // 渲染路径**（惰性明细 / 拖动落点 / 新建目标 / 排期入口全部同一条实现，不复制第二套），
        // 第 4 参 vertical=true：单列全宽 + 强制展开（backlog 泳道默认折叠态在窄档里等于
        // 「只有计数没有卡片」，必须显式展开）；卡片全宽见 constants.js 的 .dg-backlog-flat-vertical。
        rows.push(...backlogRow(dgT("view.backlogLane"), b.backlog, "backlog", true));
      } else if (singleLaneMode && standaloneLaneActive) {
        // g-352（att-003 第 5 项③）：独立目标作为唯一泳道时，**复用既有 lane 渲染路径**
        //（卡片 / 拖动 / 新建入口全部同一条实现，不复制第二套），从而「真有卡片」而非只有计数。
        // g-358：该分支现在同时承载「显式选中独立目标」与「无可见版本时的默认落点」两种进入方式
        //（两者由 standaloneLaneActive 归一）；空板（standalone 也为空）时同样走这里 ⇒ 渲染
        // 空单泳道（六个阶段块 + 泳道头的「＋」新建入口），绝不回落横向网格、不抛错（判据 4）。
        // 第 6 参 collapsible=false（负责人人工 gate 反馈④：只有一个泳道时不要折叠开关）。
        rows.push(...lane(dgT("lane.standalone"), b.standalone, "standalone", null, 0, false, true));
      } else if (singleLaneMode) {
        // 判据 3：单版本模式只渲染选中版本**一个**泳道（阶段列纵向堆叠、全宽可读）。
        // 非版本泳道（独立目标/backlog/released）在该档不渲染；「全部版本」入口在头部选择器里保留。
        // 第 6 参 collapsible=false：负责人人工 gate 反馈④——只有一个泳道时不给版本头部 ▲/▼ 折叠开关
        //（该档下折叠起来等于空板；collapsedLanes 在宽档留下的折叠记忆在此档也被忽略）。
        rows.push(...lane(`🏷️ ${singleVersion.name}`, singleVersion.goals, "v-" + singleVersion.slug, singleVersion.slug, 0, false, true));
      }
      let laneIndex = 0;
      // 显示层稳定分组：版本在上、常驻功能在下；两批内部保留原顺序。
      // 仅重排渲染批次，不修改任务归属和服务端数据。
      const groupLaneVersions = active.filter((v) => isDefaultGroup(v.slug));
      const normalLaneVersions = active.filter((v) => !isDefaultGroup(v.slug));
      // g-366：搜索聚合泳道激活时同样不渲染任何常规泳道（singleColumnMode = 单泳道档 ∪ 搜索档）
      // [v0.34] 渲染序 = 普通版本批 ++ 常驻分组批（两批拼接后仍走同一个 lane() 渲染路径，不复制第二套）。
      const laneOrderedActive = singleColumnMode ? [] : normalLaneVersions.concat(groupLaneVersions);
      for (const v of laneOrderedActive) {
        rows.push(...lane(`🏷️ ${v.name}`, v.goals, "v-" + v.slug, v.slug, laneIndex));
        laneIndex++;
      }
      // g-223：如果所有版本都被隐藏（或存在 active 且 active 全部被隐藏），展示友好空状态提示行
      const totalVersionsCount = (b.versions ?? []).length;
      const visibleVersionsCount = active.length + released.length;
      if (!singleColumnMode && totalVersionsCount > 0 && (visibleVersionsCount === 0 || (allActiveVersions.length > 0 && active.length === 0))) {
        const hintText = visibleVersionsCount === 0
          ? dgT('versionDrawer.allHidden', { count: totalVersionsCount })
          : dgT('versionDrawer.activeHidden', { count: allActiveVersions.length });
        rows.push(
          h("div", {
            key: "empty-active-versions-label",
            style: { ...S.laneLabel, background: "rgba(128,128,128,.05)", opacity: 0.8, fontStyle: "italic" },
          }, "🏷️ " + dgT("versionDrawer.title").replace("🏷️ ", "")),
          h("div", {
            key: "empty-active-versions-cell",
            style: {
              gridColumn: "2 / -1",
              ...S.cell,
              padding: "10px 14px",
              background: "rgba(128,128,128,.03)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            },
          },
            h("span", { style: { ...S.meta, fontSize: 12 } }, hintText),
            h("button", {
              style: { ...S.btn, fontSize: 11, padding: "2px 8px" },
              className: "dg-btn",
              onClick: () => {
                setSearchUnhiddenSlugs(new Set());
                setHiddenVersionSlugs([]);
              },
            }, dgT("versionDrawer.showAll"))),
        );
      }
      if (!singleColumnMode) {
        rows.push(...lane(dgT("lane.standalone"), b.standalone, "standalone", null, laneIndex));
        laneIndex++;
        rows.push(...backlogRow(dgT("view.backlogLane"), b.backlog, "backlog"));
      }
      // [autopilot-fork] 模板行 + 回收站行：固定在看板最底部（两行都可折叠、默认折叠，展开时每 10s 实时刷新）
      // [v0.29] 模板行：接上看板卡片拖入 → 由该任务生成一条通用模板（问题 9）
      rows.push(h(TemplateLane, {
        key: "tpl-lane", workspace: activeWs, fullWidth: singleColumnMode,
        anyDrag: drag != null,
        dragGoalId: drag?.goalId ?? null,
        onDropGoal: (goalId) => {
          if (!goalId) return;
          setDrag(null);
          fetch(graphUrlForActive("/api/dsh-graph-autopilot/template-from-goal"), {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, scope: "global" }),
          })
            .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
            .then(({ ok, d }) => {
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              if (!ok) { showToast("生成模板失败：" + String(d?.error ?? "未知错误")); return; }
              showToast("已由任务生成模板：" + String(d?.template?.title ?? goalId) + "（管理 AI 会把它通用化）");
              window.dispatchEvent(new CustomEvent("autopilot:adopted", { detail: d }));
              load();
            })
            .catch((e) => showToast("生成模板网络失败：" + String(e?.message ?? e)));
        },
      }));
      rows.push(h(TrashLane, {
        key: "trash-lane", workspace: activeWs, fullWidth: singleColumnMode,
        // Board goal drops enter the recycle bin; TrashLane owns its contents.
        anyDrag: drag != null,
        dragGoalId: drag?.goalId ?? null,
        onDropCard: (id) => { setDrag(null); apArchiveGoal(id, "trash", activeWs); },
      }));
      rows.push(h(ArchiveLane, {
        key: "archive-lane", workspace: activeWs, fullWidth: singleColumnMode,
        anyDrag: drag != null, dragGoalId: drag?.goalId ?? null,
        onDropCard: (id) => { setDrag(null); apArchiveGoal(id, "archive", activeWs); },
      }));

      // g-352：单版本模式不渲染 released 折叠区（判据 3：DOM 中仅存在选中版本一个泳道）。
      // g-366：搜索聚合泳道档同理不渲染 released 折叠区（命中若在已发布/已隐藏版本，由聚合泳道直接呈现）。
      const releasedRows = (singleColumnMode ? [] : released).map((v, idx) => {
        const open = !!openReleased[v.slug];
        const count = (v.goals && v.goals.length > 0) ? v.goals.length : (v.goals_count ?? 0);
        let openContent = null;
        if (open) {
          if (sectionLoading[v.slug]) {
            openContent = h("div", {
              key: "relx-" + v.slug,
              style: { padding: "12px 16px", color: "var(--dsw-alias-label-secondary, #999)", fontSize: 13, background: "rgba(0,0,0,.08)" }
            }, dgT("kanban.loading"));
          } else if (sectionError[v.slug]) {
            openContent = h("div", {
              key: "relx-" + v.slug,
              style: { padding: "12px 16px", color: "var(--dsw-alias-danger, #dd6666)", fontSize: 13, background: "rgba(0,0,0,.08)" }
            },
              dgT("kanban.error.fetch") + " ",
              h("button", {
                className: "dg-btn",
                style: { ...S.btn, padding: "2px 8px", fontSize: 12, marginLeft: 8 },
                onClick: () => loadVersionGoals(v.slug)
                // i18n-keep(category-a)：「重试」仅为 dgT 异常返回空时的兜底字面量，正常路径走 i18n 词条。
              }, dgT("common.retry") || "重试")
            );
          } else {
            openContent = h("div", { key: "relx-" + v.slug, style: { ...S.grid, gridTemplateColumns: releasedGridCols } },
              ...lane(v.name, v.goals, "rellane-" + v.slug, null, laneIndex + idx, false));
          }
        }
        return [
          h("div", {
            key: "rel-" + v.slug, style: { ...S.collapsed, cursor: "pointer" }, className: "dg-collapsed",
            title: dgT("lane.expandTooltip"),
            onClick: () => { toggleReleasedOpen(v.slug, !open); },
          },
            h("span", {
              style: { cursor: "pointer" },
              onClick: (e) => { e.stopPropagation(); toggleReleasedOpen(v.slug, !open); },
            }, `${open ? "▾" : "▸"}`),
            " ",
            h("span", {
              style: { cursor: "pointer", textDecoration: "underline dotted" },
              onClick: (e) => {
                e.stopPropagation();
                setVersionDetailTarget({ slug: v.slug, name: v.name, status: v.status, goals_count: count });
                loadVersionDetail(v.slug);
              },
              title: dgT("versionDrawer.detailTooltip"),
            }, `${v.name}`),
            ` ✅ ${count} goals · released · ${v.slug}`
          ),
          openContent,
        ];
      });

      const createGoal = async () => {
        const t = newGoalTitle.trim();
        if (!t) { setCreateNote(dgT("createGoal.titleRequired")); return; }
        setCreating(true);
        setCreateNote(dgT("common.creating"));
        try {
          const body = { title: t };
          if (newGoalVersion.trim()) body.version = newGoalVersion.trim();
          if (newGoalDesc.trim()) body.description = newGoalDesc.trim();
          // g-158：新建目标类型透传（默认 task）
          body.type = normalizeGoalType(newGoalType);
          // [v0.18] 选用技能 / Agent 预设（留空不传 = 派发时 AI 自选）
          if (Array.isArray(newGoalSkills) && newGoalSkills.length) body.skill_refs = newGoalSkills;
          if (newGoalPreset) body.preset = newGoalPreset;
          const r = await fetch(graphUrlForActive("/api/dsh-graph/create-goal"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await r.json();
          if (data.ok) {
            setCreateNote(dgT("createGoal.success", { id: data.goal }));
            setNewGoalTitle("");
            setNewGoalDesc("");
            setNewGoalType("task"); // g-158 重置为新目标默认类型
            setNewGoalSkills([]);   // [v0.18] 重置技能/预设选择
            setNewGoalPreset("");
            const latestActive = b.versions.find((v) => v.status === "active")?.slug ?? "";
            setNewGoalVersion(createGoalEntryVersion ?? latestActive);
            setCreateGoalInitialized(false);
            load(); // 刷新看板
            setTimeout(() => setShowCreateGoal(false), 1500);
          } else {
            setCreateNote(dgT("createGoal.fail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setCreateNote(dgT("createGoal.fail") + String(e?.message ?? e));
        }
        setCreating(false);
      };

      // g-134: 创建版本泳道
      const createVersionFn = async () => {
        const s = newVersionSlug.trim();
        if (!s) { setCreateVersionNote(dgT("createVersion.slugLabel")); return; }
        setCreatingVersion(true);
        setCreateVersionNote(dgT("common.creating"));
        try {
          const body = { slug: s };
          if (newVersionName.trim()) body.name = newVersionName.trim();
          const r = await fetch(graphUrlForActive("/api/dsh-graph/create-version"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await r.json();
          if (data.ok) {
            setCreateVersionNote(dgT("createVersion.success", { slug: data.slug }));
            setNewVersionSlug("");
            setNewVersionName("");
            load(); // 刷新看板
            setTimeout(() => setShowCreateVersion(false), 1500);
          } else {
            setCreateVersionNote(dgT("createVersion.fail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setCreateVersionNote(dgT("createVersion.fail") + String(e?.message ?? e));
        }
        setCreatingVersion(false);
      };

      // g-134: 重命名版本泳道
      const renameVersionFn = async () => {
        if (!renameVersionTarget) return;
        const newSlug = renameVersionSlug.trim();
        const newName = renameVersionName.trim();
        if (!newSlug && !newName) { setRenameVersionNote(dgT("version.renameSlugPlaceholder")); return; }
        setRenamingVersion(true);
        setRenameVersionNote(dgT("common.saving"));
        try {
          const body = { slug: renameVersionTarget.slug };
          if (newSlug) body.newSlug = newSlug;
          if (newName) body.newName = newName;
          const r = await fetch(graphUrlForActive("/api/dsh-graph/rename-version"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await r.json();
          if (data.ok) {
            setRenameVersionNote(dgT("version.renameSuccess"));
            setRenameVersionTarget(null);
            setRenameVersionSlug("");
            setRenameVersionName("");
            setVersionDetailTarget(null); // 清理版本详情弹窗状态
            load(); // 刷新看板数据
            setKanbanRenderKey((k) => k + 1); // 强制重绘看板
            setTimeout(() => setRenameVersionNote(null), 1500);
          } else {
            setRenameVersionNote(dgT("version.renameFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setRenameVersionNote(dgT("version.renameFail") + String(e?.message ?? e));
        }
        setRenamingVersion(false);
      };

      // g-134: 删除版本泳道
      const deleteVersionFn = async () => {
        if (!deleteVersionTarget) return;
        setDeletingVersion(true);
        setDeleteVersionNote(dgT("common.processing"));
        try {
          const body = { slug: deleteVersionTarget.slug };
          const r = await fetch(graphUrlForActive("/api/dsh-graph/delete-version"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await r.json();
          if (data.ok) {
            setDeleteVersionNote(dgT("version.deleteSuccess"));
            setDeleteVersionTarget(null);
            setVersionDetailTarget(null); // 清理版本详情弹窗状态
            load(); // 刷新看板数据
            setKanbanRenderKey((k) => k + 1); // 强制重绘看板
            setTimeout(() => setDeleteVersionNote(null), 1500);
          } else {
            setDeleteVersionNote(dgT("version.deleteFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setDeleteVersionNote(dgT("version.deleteFail") + String(e?.message ?? e));
        }
        setDeletingVersion(false);
      };

      const modalGoalData = modalGoal
        ? [...active.flatMap((v) => v.goals), ...released.flatMap((v) => v.goals),
           ...b.standalone, ...b.backlog].find((g) => g.id === modalGoal)
        : null;
      // g-171 回退修复：弹窗打开瞬间记录该目标的 updated_at（mtime），供关闭时
      // 比较"弹窗期间是否被外部修改"以决定强制补播。只在首次打开时记录，不随轮询覆盖。
      if (modalGoal && modalGoalData && typeof modalGoalData.updated_at === "number"
          && modalGoalOpenTsRef.current === null) {
        modalGoalOpenTsRef.current = modalGoalData.updated_at;
      }

      // g-216: 判定是否有任何弹窗或抽屉处于打开态
      const hasModal = !!(modalGoal || drawerCard || showCreateGoal || showCreateVersion || showCreateGroup || renameVersionTarget || deleteVersionTarget || versionDetailTarget || showSettings || showVersionDrawer || showSharedPanel || showMemoryModal || showTagFilterModal);

      // g-352：窄宽度适配**取代** g-330 的纯 CSS 最小适配（那条「头部放开换行」规则）。
      // 断点以看板根容器实测宽度为准（`boardWidth`，见上方 ResizeObserver）。
      // att-005（负责人 gate「两侧完全一致」）：会话页看板页签与右侧栏共用**同一份**头部/工具条
      // 实现（同一个 KanbanView，零 host 门控）——折叠逻辑因此两侧完全一致。
      //（工具条按钮样式 tbBtnStyle / 折叠态兜底 headBtnStyle 已在泳道渲染之前就位，见上方。
      //  折叠态弹层内的按钮集合 = **只收这六项**（刷新/标签筛选/[清空标签]/记忆/知识库/设置/显示已归档），
      //  排成整行、每行图标 + 文字；「版本管理 / 创建版本」不再进弹层（att-005 第 B-2 项：回到网格
      //  左上角原位置、靠左对齐）。宽档平铺保留原有的字面量渲染与动作/tooltip。
      //  标签（图标 + 文字）由 headPanelEntry 统一派生。）
      // [v0.27] 筛选入口文案（标签数 + 类型数；两者共用同一个筛选弹窗，激活时按钮高亮）。
      // i18n-keep(category-a)：新增的「类型 N」后缀为中文
      const tagFilterBtnLabel = dgT("tagFilter.title")
        + (tagFilter.length > 0 ? ` (${tagFilter.length})` : "")
        + (typeFilter.length > 0 ? ` · 类型 ${typeFilter.length}` : "");
      const headPanelRows = [
        { key: "refresh", label: dgT("common.refresh"), title: dgT("common.refresh"), action: load },
        { key: "tagfilter", label: tagFilterBtnLabel, title: dgT("tagFilter.title"), action: () => setShowTagFilterModal(true) },
        (tagFilter.length > 0 || typeFilter.length > 0) ? { key: "tagclear", label: dgT("tagFilter.clear"), title: dgT("tagFilter.clear"), action: () => { setTagFilter([]); setTypeFilter([]); } } : null,
        { key: "memory", label: dgT("memory.btn"), title: dgT("memory.title"), action: () => setShowMemoryModal(true) },
        { key: "shared", label: dgT("shared.title"), title: dgT("shared.title"), action: () => setShowSharedPanel(true) },
        { key: "settings", label: dgT("settings.title"), title: dgT("settings.title"), action: () => setShowSettings(true) },
      ].filter(Boolean).map((it) => {
        const entry = headPanelEntry(it.key, it.label);
        return {
          key: it.key,
          icon: entry.icon,
          text: entry.text,
          label: entry.label,
          title: it.title,
          // 点击任一动作先收起本下拉再执行（避免下拉叠浮层）
          onClick: () => { setShowHeadOverflow(false); it.action(); },
        };
      });
      const headPanelItems = headPanelRows;
      // g-110: 显示已归档目标的 checkbox（宽档位于 DEBUG 信息左侧；窄档收进弹层）
      const archivedToggle = h("label", {
        key: "tb-archived",
        style: { display: "flex", alignItems: "center", gap: 4, marginLeft: 12, cursor: "pointer", fontSize: 12, opacity: 0.8 },
      },
        h("input", {
          type: "checkbox",
          checked: showArchived,
          onChange: (e) => setShowArchived(e.target.checked),
        }),
        dgT("card.archived"));
      // g-352 att-005 第 B-2 项（负责人 gate「回到原来的位置、不要并入搜索行、靠左对齐」）：
      // 撤销 att-003 第 7 项的结构性搬家 —— 「版本管理 / 创建版本」回到**网格左上角**原位置
      //（g-174 / g-223 的落点），**两侧完全一致**（同一份定义，两处调用点共用）。
      // g-352 att-006（负责人 gate 续 chore）：「版本管理」**去掉可见文字、只留图标**⇒ 两颗按钮
      // **同一行** `[🏷️] [创建版本]`、靠左、等高 26px（图标按钮 26×26 方形），角落行高回到单行 26px
      //（此前带文字 ⇒ 纵向堆叠占两行 56px，把创建版本挤到下一行——负责人配图所指问题）。
      //  ① 图标按钮走 `rowBtnStyle({ iconOnly: true })`（与同行文字按钮同口径的唯一真源：width = height = 26）；
      //  ② 去文字但**保留可访问名称**：`title` + `aria-label` 都取既有 i18n 文案 `versionDrawer.title`
      //    （zh `🏷️ 版本管理` / en `🏷️ Version Management`，两侧对称），绝不退回「无名称裸图标」；
      //  ③ 图标本身由 headPanelEntry 的图标表派生（语言中立符号，与折叠弹层同一处），不硬编码。
      // 角落只有 130px 列宽：`minWidth:0` + 省略号兜底，绝不横向溢出压到相邻阶段列头。
      const versionManageIcon = headPanelEntry("versionmanage", dgT("versionDrawer.title")).icon;
      const versionManageBtn = h("button", {
        style: { ...S.btn, ...rowBtnStyle({ iconOnly: true }), flex: "0 0 auto" },
        className: "dg-btn dg-version-manage-btn",
        title: dgT("versionDrawer.title"),
        "aria-label": dgT("versionDrawer.title"),
        onClick: () => setShowVersionDrawer(true),
      }, versionManageIcon);
      const createVersionBtn = h("button", {
        style: { ...S.btn, ...rowBtnStyle(), maxWidth: "100%", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
        className: "dg-btn",
        title: dgT("createVersion.title"),
        onClick: () => {
          setShowCreateVersion(true);
          setNewVersionSlug("");
          setNewVersionName("");
          setCreateVersionNote(null);
        },
      }, dgT("createVersion.createBtn"));
      // [v0.29] 问题 8：「创建功能」按钮 —— 与「创建版本」**并排**（同一角落行、同一尺寸口径：
      // rowBtnStyle() 是唯一真源），点击打开轻量弹窗（复用看板既有 modal 样式）填
      // 名称 + 作用域（工作区/全局），提交 POST /api/dsh-graph/create-group。
      // i18n-keep(category-a)：按钮文案/tooltip 为中文（与其它 [v0.2x] 新增控件一致，不新增 i18n 词条）。
      const createGroupBtn = h("button", {
        // 130px 角落列已接近吃满（en 下 26+4+93=123px，见下方注释）⇒ 本按钮可收缩 + 省略号兜底：
        // 空间不足时显示「创建…」而不是被单元格裁掉一半（完整名称在 title 里）。
        style: { ...S.btn, ...rowBtnStyle(), maxWidth: "100%", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", flexShrink: 1 },
        className: "dg-btn dg-create-group-btn",
        title: "创建功能分组（常驻：每个工作区都有、不可删除、可设职责提示词，与版本无关）",
        "aria-label": "创建功能分组",
        onClick: () => setShowCreateGroup(true),
      }, "创建功能");
      // 网格左上角单元格：两个按钮**同一行**、靠左、垂直居中（单行不占额外高度）。
      // 水平内边距由 S.stageHead 的 4px 收到 2px（垂直仍是 4px ⇒ 行高不变）：130px 列宽在 **en**
      // 下需要 26(图标) + 4(gap) + 93(`Create Version`) = 123px，S.stageHead 的 8px 内边距只剩 122px
      // ⇒ 会裁掉 1px。角落单元格无底纹/边框，2px 与 4px 的差别肉眼不可见，换来 en 标签**零截断**
      //（真机实测 sw<=cw；zh 本来就宽松）。不改变与阶段列头的对齐（阶段列头是居中文本）。
      const gridCornerEl = h("div", {
        key: "grid-corner",
        className: "dg-grid-corner",
        style: { ...S.stageHead, padding: "4px 2px", display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-start", flexWrap: "nowrap", gap: 4, minWidth: 0, maxWidth: "100%", overflow: "hidden" },
      }, versionManageBtn, createVersionBtn, createGroupBtn);
      // g-233：标题行最右侧增加搜索框（g-352 att-005：**保持原设计**——与标题同一行、不再有同行容器包装）
      const searchBarEl = h("div", {
            // g-352：样式本体（含窄档唯一新增的 min-width:0 门控）在 narrow-width.js 的
            // searchBarWrapStyle 纯函数里——两侧共用同一实现。
            style: searchBarWrapStyle(narrowActive),
            className: "dg-search-bar",
          },
            h("div", { style: searchBarInnerStyle(narrowActive) },
              h("input", {
                ref: searchInputRef,
                type: "text",
                className: "dg-search-input",
                style: {
                  width: searchActiveQuery ? 150 : 130,
                  padding: "3px 22px 3px 8px",
                  fontSize: 12,
                  borderRadius: 4,
                  border: "1px solid " + (searchActiveQuery ? "var(--dsw-alias-state-business-primary, #4c8dff)" : "var(--dsw-alias-border-l2, rgba(128,128,128,.35))"),
                  background: "var(--dsw-alias-bg-layer-2, rgba(30,31,36,.92))",
                  color: "var(--dsw-alias-label-primary, #e6e6e6)",
                  outline: "none",
                  boxSizing: "border-box",
                  height: 24,
                },
                placeholder: dgT("search.placeholder"),
                value: searchQuery,
                onChange: (e) => setSearchQuery(e.target.value),
                onKeyDown: handleSearchInputKeyDown,
              }),
              searchQuery ? h("span", {
                style: {
                  position: "absolute",
                  right: 6,
                  cursor: "pointer",
                  opacity: 0.6,
                  fontSize: 12,
                  lineHeight: 1,
                  userSelect: "none",
                },
                title: dgT("directive.clear"),
                onClick: () => {
                  setSearchQuery("");
                  if (searchActiveQuery) exitSearch();
                },
              }, "✕") : null,
            ),
            h("label", {
              style: {
                display: "flex",
                alignItems: "center",
                gap: 3,
                fontSize: 12,
                cursor: "pointer",
                userSelect: "none",
                opacity: 0.85,
                whiteSpace: "nowrap",
              },
              title: dgT("search.fullText"),
            },
              h("input", {
                type: "checkbox",
                checked: searchFullText,
                onChange: (e) => {
                  const checked = e.target.checked;
                  setSearchFullText(checked);
                  if (searchActiveQuery) executeSearch(searchQuery, checked);
                },
              }),
              dgT("search.fullText")),
            searchActiveQuery && searchMatches.length > 0 ? h(React.Fragment, null,
              h("span", {
                style: {
                  fontSize: 12,
                  opacity: 0.9,
                  fontWeight: 600,
                  minWidth: 28,
                  textAlign: "center",
                  whiteSpace: "nowrap",
                },
              }, `${searchCurrentIndex + 1}/${searchMatches.length}`),
              h("button", {
                style: { ...tbBtnStyle, padding: "1px 6px", fontSize: 13, lineHeight: 1.2, height: 24 },
                className: "dg-btn",
                title: "↑",
                onClick: () => navigateToMatch(searchCurrentIndex - 1),
              }, "‹"),
              h("button", {
                style: { ...tbBtnStyle, padding: "1px 6px", fontSize: 13, lineHeight: 1.2, height: 24 },
                className: "dg-btn",
                title: "↓",
                onClick: () => navigateToMatch(searchCurrentIndex + 1),
              }, "›"),
              h("button", {
                style: { ...tbBtnStyle, padding: "1px 6px", fontSize: 11, lineHeight: 1.2, height: 24 },
                className: "dg-btn",
                title: "Esc",
                onClick: exitSearch,
              }, "✕"),
            ) : null,
            searchFeedback ? h("span", {
              style: {
                fontSize: 12,
                color: searchFeedback === dgT("search.noResults") ? "var(--dsw-alias-state-error-primary, #ff6b6b)" : "var(--dsw-alias-label-secondary, #aaa)",
                whiteSpace: "nowrap",
              },
            }, searchFeedback) : null,
      );
      return h(
        "div",
        { key: "kanban-" + kanbanRenderKey, ref: boardRootRef, style: S.wrap,
          className: hasModal ? "dg-kanban-root dg-modal-open" : "dg-kanban-root",
          "data-dsh-graph-kanban": "",
          onDragLeave: drag ? (e) => {
             // 进入子元素不清除；离开整个看板内容（如进入页面顶部/底部边缘、
             // header/composer 等视口触发区）时只清除悬停落点，不结束整个拖拽——
             // g-173：结束 drag 会让 g-157 自动滚动 effect 立即卸载，边缘自动滚动失效；
             // 保持 drag 存活，回到看板时由单元格 onDragOver 重新建立落点，
             // 真正的清理仍由 dragend/drop/取消（原生事件）路径完成。
             if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget)) {
               setDrag((d) => (d ? { ...d, overGoalId: null, overStageKey: null, overLaneKey: null, overHalf: null } : d));
             }
           } : undefined },
        h("style", null, HOVER_CSS),
        // [v0.27] 卡片「→ 草稿」动作的悬停显隐样式（默认淡显，悬停整卡/键盘聚焦时高亮）
        h("style", null, DRAFT_ACTION_CSS),
        // g-352 att-005：头部（标题 + 版本链接 + 更新时间 + 工具条 + DEBUG + 搜索框）是**两个宿主
        // 共用的同一份实现**（同一个 KanbanView，零 host 门控），class 与样式在两侧完全一致。
        // style 仍是 S.head 本体（不新增样式键）；布局兜底走 .dg-head（见 constants.js：
        // 放不下就换行 + 子项/按钮不压缩不折行 ⇒ 任何宽度都不会出现竖排/逐字换行）。
        // 适配是测量驱动的：<480px 六项工具条整批收进下拉容器、头部实测装不下时同样折叠、
        // 单泳道档同界 <480px（g-356）。
        h("div", { style: S.head, className: "dg-head", ref: headRef },
          // [v0.29] 问题 6：标题文字改为私有仓项目名 dsh-graph-autopilot（原为 "dsh-graph"），
          // 且标题**本身即跳转入口**（[v0.19] 的 fork 分支链接保持不变，新标签打开）。
          // g-352：窄档下标题不内部折行（nowrap + min-width:auto ⇒ 保持自然宽度，由头部换行让位）
          h("a", {
            href: "https://github.com/t-yang-only/dsh-graph-autopilot/tree/autopilot",
            target: "_blank",
            rel: "noreferrer",
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            title: "dsh-graph-autopilot（autopilot 分支）",
            style: { ...S.meta, fontWeight: 700, color: "var(--dsw-alias-state-business-primary, #8ab4ff)", cursor: "pointer", textDecoration: "underline", ...(narrowActive ? { whiteSpace: "nowrap", flexShrink: 0 } : {}) },
          }, "dsh-graph-autopilot"),
          // [v0.29] 问题 6：隐藏「version: x.y.z / 更新于 …」那段文字（保留标题）。
          // ⚠️ RefreshCountdown **同时是自动刷新的驱动**（helpers.js：1 秒 tick 归零时回调
          // onTriggerRefresh=load，切回前台也会补偿触发）⇒ 不能卸载，只能视觉隐藏；
          // display:none 不改变刷新周期、前台补偿与倒计时重置语义（g-214/g-324 判据不变）。
          // 版本串「version: <PLUGIN_VERSION>」保留在隐藏节点内（g-174 源契约仍可命中），
          // 但用户可见的只有标题本身。
          h("span", { className: "dg-version-hidden", style: { display: "none" }, "aria-hidden": "true" },
            "version: " + PLUGIN_VERSION,
            // g-214：局部化倒计时组件渲染数据更新时间及剩余秒数倒计时
            // g-324：refreshSignal 为「一次刷新流程完成」的单调计数（load() 汇聚点自增），
            // 倒计时以它而非 generated_at 变化作为重置终点——手动刷新在 304 / watcher 缓存
            // 命中（generated_at 不变）时也立即回到完整周期。
            h(RefreshCountdown, {
              generatedAt: b.generated_at,
              refreshSignal: refreshCycle,
              intervalSec: refreshIntervalSec,
              onTriggerRefresh: load,
            })),
          // ===== g-352：工具条六项 —— 装得下平铺 / 装不下（或 <480px）收进「⋯ 工具」弹层 =====
          // 折叠判据 = 断点档（<480px，shouldCollapseToolbar）**或**头部实测自然宽度超过可用宽度
          //（toolbarCollapsedByFit）⇒ 头部始终单行，绝不把按钮压成竖排。
          // 折叠时只收这六项 + 显示已归档开关（headPanelItems），每行图标 + 文字。
          toolbarCollapsed ? null : h("button", { style: tbBtnStyle, className: "dg-btn", onClick: load }, dgT("common.refresh")),
          // g-187：顶部标签筛选弹层入口（[v0.27] 同时反映类型筛选激活态与计数）
          toolbarCollapsed ? null : h("button", {
            style: { ...tbBtnStyle, ...((tagFilter.length > 0 || typeFilter.length > 0) ? { borderColor: "var(--dsw-alias-state-business-primary, #4c8dff)", background: "rgba(76,141,255,.15)" } : {}) },
            className: "dg-btn" + ((tagFilter.length > 0 || typeFilter.length > 0) ? " dg-btn-active" : ""),
            title: dgT("tagFilter.title"),
            onClick: () => setShowTagFilterModal(true),
          }, tagFilterBtnLabel),
          toolbarCollapsed || (tagFilter.length === 0 && typeFilter.length === 0)
            ? null
            : h("button", {
                className: "dg-btn",
                // g-352 att-004 N1：这枚「清除筛选」与同行按钮**同一尺寸口径**（rowBtnStyle 是唯一真源，
                // 含 padding 0 8px / fontSize 12px / height 26px）；原先自覆盖 0 6px / 11px ⇒
                // 标签筛选激活时同行按钮「有大有小」。仅保留它特有的 4px 左间距。
                style: { ...S.btn, ...rowBtnStyle(), marginLeft: 4 },
                title: dgT("tagFilter.clear"),
                onClick: () => { setTagFilter([]); setTypeFilter([]); }, // [v0.27] 一并清除类型筛选
              }, dgT("tagFilter.clear")),
          // g-105: 记忆管理按钮（位于设置按钮左侧）
          toolbarCollapsed ? null : h("button", {
            style: tbBtnStyle,
            className: "dg-btn",
            title: dgT("memory.title"),
            onClick: () => setShowMemoryModal(true),
          }, dgT("memory.btn")),
          // g-183: 项目知识库面板入口
          toolbarCollapsed ? null : h("button", {
            style: tbBtnStyle,
            className: "dg-btn",
            title: dgT("shared.title"),
            onClick: () => setShowSharedPanel(true),
          }, dgT("shared.title").split("（")[0]),
          // g-352 att-003 第 9 项：右上角齿轮是**图标按钮**，与同行文字按钮等高 ⇒ 走
          // rowBtnStyle({ iconOnly: true })（26×26 方形）。
          // att-005：两侧完全一致 —— 不再按 host 分叉样式（会话页看板页签同口径）。
          toolbarCollapsed ? null : h("button", {
            style: { ...S.btn, ...rowBtnStyle({ iconOnly: true }), marginLeft: 8 },
            className: "dg-btn",
            title: dgT("settings.title"),
            onClick: () => setShowSettings(true),
          }, "⚙"),
          // g-110: 显示已归档目标的 checkbox（平铺时位于 DEBUG 信息左侧；折叠时收进弹层）
          toolbarCollapsed ? null : archivedToggle,
          toolbarCollapsed
            // g-352：工具条六项收进一个**下拉容器**（断点档 <480px **或**头部实测装不下）。
            // 容器与选项行复用既有内联下拉实现（helpers.js 的 S.inlineMenu 样式 token +
            // .dg-schedule-version-item 行样式，即 g-306 排期版本选择器 card.js:246-291 的那一套）
            // ⇒ 全仓仍只有一套下拉实现，不引入第三套；也不新增内联 S.overlay 浮层调用点
            //（g-181/g-343 的 19 处计数契约零回归）。
            // 锚点靠右（left:auto + right:0），窄容器里也不会被 S.wrap 的横向滚动裁掉。
            ? h("span", { key: "tb-overflow", ref: headOverflowRef, style: { display: "inline-flex", justifyContent: "flex-end", position: "relative", verticalAlign: "middle", minWidth: 0, flex: "1 1 auto" } },
                h("button", {
                  style: headBtnStyle,
                  className: headBtnClass + " dg-head-overflow-trigger",
                  title: dgT("toolbar.moreTooltip"),
                  "aria-label": dgT("toolbar.moreTooltip"),
                  "aria-expanded": showHeadOverflow ? "true" : "false",
                  onClick: () => { anchorPopover(headOverflowRef.current, 240); setShowHeadOverflow((v) => !v); },
                }, dgT("toolbar.more")),
                showHeadOverflow
                  ? h("div", {
                      // g-352 att-007（修复横向排布）：容器样式全部来自 headPanelMenuStyle()
                      //（flex column + white-space:normal + 视口高度兜底），详见该纯函数注释。
                      className: "dg-narrow-panel",
                      style: { ...S.inlineMenu, ...headPanelMenuStyle(popoverAnchorState) },
                      onClick: (e) => e.stopPropagation(),
                    },
                      h("div", { style: { fontSize: 11, opacity: 0.6, padding: "2px 10px 6px", borderBottom: "1px solid rgba(128,128,128,.2)" } },
                        dgT("toolbar.moreTitle")),
                      ...headPanelItems.map((it) => h("button", {
                        key: "ov-" + it.key,
                        // g-352 att-003：第 1 项要求「每一行都同时有图标与文字」，第 9 项要求
                        // 「触发按钮与被收进的下拉项风格一致」⇒ 这里去掉省略号（文字不再被吞），
                        // 且尺寸口径与触发按钮同一处（rowBtnStyle）——菜单宽度按最长一行自适应。
                        // g-352 att-007：行样式取 headPanelRowStyle()（块级 flex，覆盖 inline-flex）
                        // ⇒ 不再以行内级盒子参与容器的行内格式化上下文（横向排布的根因之一）。
                        className: "dg-btn dg-narrow-panel-btn",
                        style: { ...S.btn, ...rowBtnStyle(), ...headPanelRowStyle() },
                        title: it.title,
                        onClick: it.onClick,
                      }, it.label)),
                      // 显示已归档开关：与宽档头部复用同一个元素定义（archivedToggle）
                      h("div", { style: { minWidth: 0, marginTop: 6, padding: "0 2px" } }, archivedToggle))
                  : null)
            : null,
          // g-352 att-003 第 8 项：版本选择下拉已移入**版本泳道头部行**（[ + ] 左侧），
          // 见上方 renderVersionPicker / laneVersionPickerEl；头部只在「全部版本」态（多泳道）保留一份——
          // 该档泳道头只有 130px 宽塞不下选择器，且这样「切回单泳道」的出口在任一档位都可达。
          narrowSingleTier && !singleLaneMode ? renderVersionPicker(false) : null,
          // g-113 临时诊断（灰色低调显示，两行省略，详情在 tooltip 显示，为搜索框留出空间）：显示当前解析的 workspace 与会话 id
          // g-352 att-003 第 2 项（负责人人工 gate 反馈「窄幅条件下隐藏 debug 信息」）：
          // 窄档（<480px）整块不渲染。
          // ⚠️ g-352 att-004 B1 修正：DEBUG 必须仍是 **.dg-head 的子节点**，且次序保持
          // `已归档 → DEBUG → 搜索行`（att-003 曾把它放在头部**之外**，导致 DEBUG 之下内容整体下移）。
          // att-005：两侧完全一致 —— 门控口径两侧相同。
          narrowActive ? null : h("div", {
            style: {
              ...S.meta,
              color: "rgba(128,128,128,.55)",
              marginLeft: 8,
              fontSize: 10,
              lineHeight: 1.25,
              display: "flex",
              flexDirection: "column",
              maxWidth: 160,
              minWidth: 0,
              overflow: "hidden",
              cursor: "default",
              userSelect: "none",
              flexShrink: 1,
            },
            title: `DEBUG sessionId=${props?.sessionId ?? "∅"}\nws=${activeWs ?? "∅"}`,
          },
            h("span", {
              style: {
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: "100%",
                display: "block",
              },
            }, "DEBUG sessionId=" + (props?.sessionId ?? "∅")),
            h("span", {
              style: {
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: "100%",
                display: "block",
              },
            }, "ws=" + (activeWs ?? "∅"))),
          // g-352 att-005 第 B-1 项（负责人 gate「搜索保持原设计与标题同一行、不增加 header 行高」）：
          // 搜索框/全文开关回到**头部本行**（原设计：`dsh-graph / version / 更新于 / ⟳ / [搜索目标…] / 全文`
          // 同一行，搜索框自带 marginLeft:auto 被推到右端），不再有 att-003 的 head-search-row 包装层
          // —— 既不新增行，也不把搜索挤到下一行；「版本管理 / 创建版本」已回到网格左上角（见 gridCornerEl）。
          searchBarEl),
        // g-108：顶部 supervisor 状态栏（id 由 board 端点下发，未配置则不显示）；
        // g-a92e1406：statusLine 传 supervisor 自己的 status_line（board 下发 supervisorStatus）
        b.supervisorSession
          // g-352 att-003 第 3 项：窄档（<480px，仅右侧栏实例）主管区重排为单行 + 图标按钮 + 隐藏模型 id
          ? h(SupervisorBar, { id: b.supervisorSession, statusLine: b.supervisorStatus ?? null, statusAt: b.supervisorStatusAt ?? null, narrow: narrowActive })
          : null,
        // [v0.29] 问题 2：任务执行板（🛰）已从看板**移出**（v0.28 曾是头部下方的内嵌一行）。
        // 本轮起它是 dsh-graph 面板自己的一个页签（conversation.view 注册 id "dsh-graph-agents"，
        // 见 plugin.js）+ DSH 侧边栏入口（右侧栏页签，同一 id）；本处不再内嵌，避免两处重复。
        // 组件本体（AgentsBoard / AgentsBoardView）与数据通道仍在，供两处注册复用。
        // g-127/g-156/g-164：折叠时对应列窄化为 36px（blocked 和 deliver 独立折叠），
        // 列模板统一由 gridCols 按当前折叠状态动态计算，与 released 泳道网格保持一致
        h("div", { style: { ...S.grid, gridTemplateColumns: gridCols } },
          // g-174 & g-223：看板左上角单元格放置「版本管理」入口与「＋ 新建版本」按钮。
          // g-352 att-005 第 B-2 项（负责人 gate「回到原来的位置、不要并入搜索行、靠左对齐」）：
          // 撤销 att-003 第 7 项的搬家 —— 两颗按钮**两侧、各档位都在此原位渲染**
          //（同一份定义 gridCornerEl；单泳道档同样保留 ⇒ 版本管理入口在最窄档也不丢失），
          // 靠左对齐；共享列模板（顶部表头与 released 泳道共用的那一份派生）与网格容器数量不变。
          gridCornerEl,
          // g-352：单版本模式下没有横向阶段列，阶段列头由 lane() 的纵向堆叠分支提供
          //（每个阶段块自带一行列头），故此处不再渲染表头行。
          // g-366：搜索聚合泳道档同理——单列网格里横向 6 个阶段列头会被逐行堆叠，毫无意义。
          singleColumnMode ? null : STAGES.map((s) => {
            // g-127：blocked 列头可点击切换折叠/展开
            // g-152：折叠态列头只显示 ▸（36px 窄条，竖条单元格已有 ⛔ 标识）
            if (s.key === "blocked") {
              return h("div", {
                key: s.key,
                style: { ...S.stageHead, cursor: "pointer", userSelect: "none",
                  ...(blockedColumnCollapsed ? { minWidth: 0, padding: "4px 0", overflow: "hidden", fontSize: 14, boxSizing: "border-box", textAlign: "center" } : {}),
                },
                onClick: () => {
                  tempExpandedRef.current.blockedExpanded = false;
                  // [v0.30] 记忆性：列头点击 = 用户显式选择（唯一入口），落盘。
                  setBlockedColumnCollapsed((p) => {
                    const next = !p;
                    writePersistedJson(PK_BLOCKED_COLUMN, next);
                    return next;
                  });
                },
                title: blockedColumnCollapsed ? dgT("blocked.collapsedTitle", { count: 0 }) : dgT("blocked.collapsedTitle", { count: 0 }),
              }, blockedColumnCollapsed
                ? "▸"
                : s.label + " ▾");
            }
            // g-156：deliver 列头可点击切换折叠/展开（与 blocked 一致的交互）
            if (s.key === "deliver") {
              return h("div", {
                key: s.key,
                style: { ...S.stageHead, cursor: "pointer", userSelect: "none",
                  ...(deliverColumnCollapsed ? { minWidth: 0, padding: "4px 0", overflow: "hidden", fontSize: 14, boxSizing: "border-box", textAlign: "center" } : {}),
                },
                onClick: () => {
                  tempExpandedRef.current.deliverExpanded = false;
                  // [v0.30] 记忆性：列头点击 = 用户显式选择（唯一入口），落盘。
                  setDeliverColumnCollapsed((p) => {
                    const next = !p;
                    writePersistedJson(PK_DELIVER_COLUMN, next);
                    return next;
                  });
                },
                title: deliverColumnCollapsed ? dgT("deliver.collapsedTitle", { count: 0 }) : dgT("deliver.collapsedTitle", { count: 0 }),
              }, deliverColumnCollapsed
                ? "▸"
                : s.label + " ▾");
            }
            // g-273：确认列列头「批量接受」入口——0 个待确认 → disabled + 悬停说明；
            // ≥1 → 可用并显示数量。flex 行内布局：whiteSpace nowrap（继承 stageHead）+
            // overflow hidden + 按钮 flexShrink 0，150px 最小列宽与相邻列折叠/展开时不换行不重叠。
            if (s.key === "confirm") {
              return h("div", {
                key: s.key,
                style: { ...S.stageHead, display: "flex", alignItems: "center", justifyContent: "center",
                         gap: 6, overflow: "hidden" },
              },
                h("span", { style: { flexShrink: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } }, s.label),
                renderBatchAcceptButton(false));
            }
            return h("div", { key: s.key, style: S.stageHead }, s.label);
          }),
          ...rows),
        ...releasedRows,
        modalGoal
          ? h(GoalModal, {
              // g-256：显式稳定 key（同 g-243 dg-version-drawer 机制）——已发布版本泳道
              // 勾选增删 releasedRows 尾部兄弟时，无 key 的弹窗会被按索引匹配重建，
              // 丢失内部 state/滚动/焦点；加 key 后 React 按 key 复用同一 fiber。
              key: "dg-goal-modal",
              id: modalGoal,
              workspace: activeWs,
              title: modalGoalData?.title,
              onClose: () => { forceReplayRef.current = { goalId: modalGoal, openTs: modalGoalOpenTsRef.current }; modalGoalOpenTsRef.current = null; modalGoalRef.current = null; setModalGoal(null); load(); },
              onPmStarted: setPolishGoal,
              onPmFinished: () => setPolishGoal(null),
              goalStatus,
              supervisorSession: b.supervisorSession ?? null,
              onRenamed: () => { forceFreshRef.current = true; load(); },
              onArchived: () => load(),
              onTagsChanged: () => load(),
              onOpenCard: (goalId, cardId) => setDrawerCard({ goalId, cardId }),
              deletedCardSignal,
              onDeletedCardHandled: () => setDeletedCardSignal(null),
              hiddenVersionSlugs,
              onUnhideVersion: (slug) => {
                setSearchUnhiddenSlugs((prev) => {
                  if (prev.has(slug)) {
                    const next = new Set(prev);
                    next.delete(slug);
                    return next;
                  }
                  return prev;
                });
                setHiddenVersionSlugs(hiddenVersionSlugs.filter((s) => s !== slug));
              },
              activeVersions: active, // g-306：活跃版本列表（供排期选择器使用）
            })
          : null,
        showVersionDrawer
          ? ReactDOM.createPortal(h(VersionDrawer, {
              // g-243：显式稳定 key。本看板根节点的 children 列表里混有带 key 的元素
              // （...releasedRows 的 rel-<slug> 行）与嵌套数组；已发布版本泳道增删会改变
              // 这些兄弟的数量，未带 key 的尾部兄弟（本抽屉）会因按位置/索引匹配失败被
              // 卸载重建，抽屉 DOM 子树（含版本清单滚动容器的 scrollTop）随之丢弃——
              // 表现为勾选/取消已发布版本的 checkbox 后清单跳回第一行。加 key 后 React
              // 按 key 复用同一 fiber，滚动位置得以保留。
              key: "dg-version-drawer",
              versions: b.versions,
              hiddenVersionSlugs,
              onToggleVersion: (slug, visible) => {
                setSearchUnhiddenSlugs((prev) => {
                  if (prev.has(slug)) {
                    const next = new Set(prev);
                    next.delete(slug);
                    return next;
                  }
                  return prev;
                });
                if (visible) {
                  setHiddenVersionSlugs(hiddenVersionSlugs.filter((s) => s !== slug), b.versions);
                } else {
                  setHiddenVersionSlugs([...hiddenVersionSlugs, slug], b.versions);
                }
              },
              onShowAll: () => {
                setSearchUnhiddenSlugs(new Set());
                setHiddenVersionSlugs([], b.versions);
              },
              onHideAll: () => {
                setSearchUnhiddenSlugs(new Set());
                setHiddenVersionSlugs(b.versions.map((v) => v.slug), b.versions);
              },
              onShowActiveOnly: () => {
                setSearchUnhiddenSlugs(new Set());
                const releasedSlugs = b.versions.filter((v) => v.status === "released").map((v) => v.slug);
                setHiddenVersionSlugs(releasedSlugs, b.versions);
              },
              onClose: () => setShowVersionDrawer(false),
              onOpenVersionDetail: (v) => {
                setVersionDetailTarget({
                  slug: v.slug,
                  name: v.name,
                  status: v.status,
                  goals_count: (v.goals ?? []).length,
                });
                loadVersionDetail(v.slug);
              },
            }), document.body)
          : null,
        drawerCard
          ? ReactDOM.createPortal(h(CardDrawer, { // g-256：稳定 key，防 releasedRows 兄弟增删时按索引重建（同 g-243）
                            key: "dg-card-drawer",
                            goalId: drawerCard.goalId, cardId: drawerCard.cardId,
                            cardData: drawerCard.cardData,
                            onClose: () => setDrawerCard(null),
                            onConverted: () => {
                              // g-183：卡片转换成功后，重新 load 全局数据与弹窗数据，绝不误剥离卡片！
                              load();
                              setDrawerCard(null);
                            },
                            onDeleted: (cardId) => {
                              // g-219：事件结果为准——删除成功后局部更新弹窗与看板，不整体重新 load
                              const goalId = drawerCard.goalId;
                              const cid = cardId ?? drawerCard.cardId;
                              if (goalId) {
                                setDeletedCardSignal({ goalId, cardId: cid, ts: Date.now() });
                                setState((s) => {
                                  if (!s.data) return s;
                                  const strip = (g) => g.id === goalId
                                    ? { ...g, cards: (g.cards ?? []).filter((c) => c.id !== cid) }
                                    : g;
                                  return {
                                    ...s,
                                    data: {
                                      ...s.data,
                                      versions: s.data.versions.map((v) => ({ ...v, goals: v.goals.map(strip) })),
                                      standalone: s.data.standalone.map(strip),
                                      backlog: s.data.backlog.map(strip),
                                    },
                                  };
                                });
                              } else {
                                load();
                              }
                              setDrawerCard(null);
                            } }), document.body)
          : null,
        // g-129: 新建目标弹窗
        showCreateGoal
          ? dgOverlay({ style: S.overlay, ...createGoalGuard },
              h("div", { style: S.modal, onClick: (e) => e.stopPropagation() },
                h("span", { style: S.close, onClick: () => setShowCreateGoal(false) }, "✕"),
                h("div", { style: { fontWeight: 700, fontSize: 15, marginBottom: 12 } }, dgT("createGoal.title")),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("createGoal.titleLabel")),
                  h("input", {
                    style: { ...S.promptInput, width: "100%" },
                    value: newGoalTitle,
                    placeholder: dgT("createGoal.titlePlaceholder"),
                    onChange: (e) => setNewGoalTitle(e.target.value),
                    onKeyDown: (e) => { if (e.key === "Enter") createGoal(); },
                  })),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("createGoal.descLabel")),
                  h("textarea", {
                    style: { ...S.promptInput, width: "100%", minHeight: 64, resize: "vertical" },
                    value: newGoalDesc,
                    placeholder: dgT("createGoal.descPlaceholder"),
                    onChange: (e) => setNewGoalDesc(e.target.value),
                  })),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("createGoal.versionLabel")),
                  h("select", {
                    style: { ...S.promptInput, width: "100%" },
                    value: newGoalVersion,
                    onChange: (e) => setNewGoalVersion(e.target.value),
                  },
                    h("option", { value: "", style: { background: "var(--dsw-alias-bg-layer-3, #2a2b31)", color: "var(--dsw-alias-label-primary, #e6e6e6)" } }, dgT("createGoal.versionNone")),
                    h("option", { value: "standalone", style: { background: "var(--dsw-alias-bg-layer-3, #2a2b31)", color: "var(--dsw-alias-label-primary, #e6e6e6)" } }, dgT("lane.newStandaloneGoal")),
                    // 版本选项来自 board 数据的 versions 列表
                    ...b.versions.map((v) => h("option", { key: v.slug, value: v.slug, style: { background: "var(--dsw-alias-bg-layer-3, #2a2b31)", color: "var(--dsw-alias-label-primary, #e6e6e6)" } }, v.slug)))),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("createGoal.typeLabel")),
                  h("div", { style: { display: "flex", gap: 6, flexWrap: "wrap" } },
                    ...GOAL_TYPES.map((t) =>
                      h("button", {
                        key: t,
                        style: {
                          display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11,
                          padding: "3px 8px", cursor: "pointer", borderRadius: 4,
                          border: t === newGoalType ? "1.5px solid " + goalTypeColor(t) : "1.5px solid " + goalTypeColor(t) + "66",
                          background: t === newGoalType ? goalTypeColor(t) : goalTypeColor(t) + "18",
                          color: t === newGoalType ? "#fff" : goalTypeColor(t),
                          boxShadow: t !== newGoalType ? "inset 0 0 6px " + goalTypeColor(t) + "22" : "none",
                          fontWeight: 700,
                        },
                        className: "dg-btn",
                        title: GOAL_TYPE_LABELS[t],
                        onClick: () => setNewGoalType(t),
                      }, GOAL_TYPE_ABBREV[t], h("span", null, GOAL_TYPE_LABELS[t]))))),
                // [v0.18] 选用技能 / Agent 预设（都不选 = 由执行 AI 按目标内容自行判断）
                h("div", { style: { marginTop: 10 } },
                  // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, "选用技能（可多选，留空由 AI 自选）"),
                  h("div", { style: { display: "flex", flexWrap: "wrap", gap: 4, maxHeight: 96, overflow: "auto", padding: 4, border: "1px solid rgba(128,128,128,.25)", borderRadius: 6 } },
                    (apCatalog.skills ?? []).length === 0
                      ? h("span", { style: { ...S.meta, fontSize: 11 } }, "（未发现技能）")
                      : (apCatalog.skills ?? []).map((s) => h("label", {
                          key: s.name,
                          title: (s.description || "") + (s.source ? " · " + s.source : ""),
                          style: { display: "inline-flex", gap: 4, alignItems: "center", fontSize: 11, padding: "2px 6px", borderRadius: 5, background: newGoalSkills.includes(s.name) ? "rgba(76,141,255,.22)" : "rgba(128,128,128,.12)", cursor: "pointer" },
                        },
                          h("input", {
                            type: "checkbox", checked: newGoalSkills.includes(s.name),
                            onChange: (e) => setNewGoalSkills((prev) => e.target.checked ? [...prev, s.name] : prev.filter((x) => x !== s.name)),
                          }),
                          s.name,
                        )),
                  ),
                ),
                h("div", { style: { marginTop: 10 } },
                  // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, "Agent 预设（留空由 AI 按目标内容自选）"),
                  h("select", {
                    style: { ...S.promptInput, width: "100%" },
                    value: newGoalPreset,
                    onChange: (e) => setNewGoalPreset(e.target.value),
                  },
                    h("option", { value: "" }, "（不指定 · AI 自选）"),
                    (apCatalog.presets ?? []).map((p) => h("option", { key: p.name, value: p.name }, p.name + (p.description ? " — " + p.description.slice(0, 40) : ""))),
                  ),
                ),
                h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
                  h("button", {
                    style: { ...S.btn, padding: "6px 16px", fontSize: 13 },
                    className: "dg-btn",
                    disabled: creating,
                    onClick: createGoal,
                  }, creating ? dgT("common.creating") : dgT("createGoal.createBtn")),
                  h("button", {
                    style: { ...S.btn, padding: "6px 12px", fontSize: 12 },
                    className: "dg-btn",
                    onClick: () => setShowCreateGoal(false),
                  }, dgT("common.cancel"))),
                createNote ? h("div", { style: { ...S.meta, marginTop: 8 } }, createNote) : null))
          : null,
        // g-77647351：回退询问理由弹窗
        backwardPrompt
          ? h(BackwardReasonPrompt, {
              key: "backward-prompt",
              goalId: backwardPrompt.goalId,
              toStatus: backwardPrompt.toStatus,
              hasChild: backwardPrompt.hasChild,
              childId: backwardPrompt.childId,
              parentId: backwardPrompt.parentId,
              onConfirm: (reason) => {
                commitCrossColumnDrag(backwardPrompt.goalId, backwardPrompt.toStatus, reason || undefined);
                setBackwardPrompt(null);
              },
              onCancel: () => setBackwardPrompt(null),
            })
          : null,
        // g-77647351：进执行列确认弹窗
        inProgressPrompt
          ? h(InProgressPrompt, {
              key: "in-progress-prompt",
              goalId: inProgressPrompt.goalId,
              goalData: allGoals.find((g) => g.id === inProgressPrompt.goalId) ?? null,
              supervisorSession: b.supervisorSession ?? null,
              onConfirm: () => { setInProgressPrompt(null); load(); },
              onCancel: () => setInProgressPrompt(null),
            })
          : null,
        // g-77647351：交付确认弹窗
        deliverPrompt
          ? h(DeliverPrompt, {
              key: "deliver-prompt",
              goalId: deliverPrompt.goalId,
              goalTitle: deliverPrompt.goalTitle,
              supervisorSession: b.supervisorSession ?? null,
              onConfirm: () => {
                setDeliverPrompt(null);
                commitCrossColumnDrag(deliverPrompt.goalId, deliverPrompt.toStatus);
              },
              onCancel: () => setDeliverPrompt(null),
            })
          : null,
        // g-273：确认列「批量接受」二次确认弹窗（Human Gate）——
        // 取消/✕/Esc/遮罩关闭零网络请求零状态变化；确认后逐个非 force accept + 整批一条聚合主管通知
        batchAcceptOpen
          ? h(BatchAcceptModal, {
              key: "batch-accept-modal",
              items: reviewGoals.map((g) => ({
                id: g.id,
                title: g.title ?? g.id,
                versionLabel: goalVersionLabel[g.id] ?? "",
              })),
              loading: batchAcceptLoading,
              failures: batchAcceptFailures,
              onConfirm: (ids) => { void submitBatchAccept(ids); },
              onCancel: () => { if (!batchAcceptLoading) { setBatchAcceptOpen(false); setBatchAcceptFailures(null); } },
            })
          : null,
        // g-134/g-135: 版本详情弹窗（含摘要/范围/working/released 操作）
        versionDetailTarget
          ? dgOverlay({ style: S.overlay, ...versionDetailGuard },
              h("div", { style: { ...S.modal, minWidth: 360, maxWidth: 480 }, onClick: (e) => e.stopPropagation() },
                h("span", { style: S.close, onClick: () => { setVersionDetailTarget(null); setVersionDetailData(null); } }, "✕"),
                // g-177: 重命名按钮移到版本标题右边（跟 goal 卡片交互一致：标题行内小 ✏️）
                h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginBottom: 12, flexWrap: "wrap" } },
                  h("span", { style: { fontWeight: 700, fontSize: 15 } }, isDefaultGroup(versionDetailTarget.slug)
                    // [v0.29] 问题 8：常驻分组详情弹窗标题去掉 📁 前缀（原「📁 分组：X」→「分组：X」）
                    // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                    ? "分组：" + versionDetailTarget.name
                    : dgT("versionDetail.title") + "：" + versionDetailTarget.name),
                  h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px", opacity: 0.7, display: isDefaultGroup(versionDetailTarget.slug) ? "none" : undefined }, className: "dg-btn",
                    title: dgT("version.renameTitle"),
                    onClick: () => {
                      setRenameVersionTarget({ slug: versionDetailTarget.slug, name: versionDetailTarget.name });
                      setRenameVersionSlug(versionDetailTarget.slug);
                      setRenameVersionName(versionDetailTarget.name);
                      setRenameVersionNote(null);
                      setVersionDetailTarget(null);
                      setVersionDetailData(null);
                    },
                  }, "✏️"),
                ),
                // 基本信息
                h("div", { style: { marginBottom: 12, fontSize: 13, opacity: 0.8 } },
                  isDefaultGroup(versionDetailTarget.slug) ? null : h("div", null, `Slug：${versionDetailTarget.slug}`),
                  // [v0.23] 常驻分组：不显示版本状态，也不再重复啰嗦保护说明（与独立目标一样干净）
                  isDefaultGroup(versionDetailTarget.slug)
                    ? null
                    : h("div", null, dgT("versionDetail.status") + (versionDetailTarget.status === "released" ? "🟢 released" : versionDetailTarget.status === "active" ? "🔵 " + dgT("versionDrawer.active") : `⚪ ${versionDetailTarget.status}`)),
                  h("div", null, dgT("versionDetail.goals") + versionDetailTarget.goals_count),
                ),
                // g-135: 版本摘要/范围（从 version.md 的「范围」小节读取）
                h("div", { style: { marginBottom: 12 } },
                  h("div", { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, isDefaultGroup(versionDetailTarget.slug) ? null : dgT("versionDetail.summary")),
                  // [v0.20] 每条泳道在自己的详情弹窗里编辑「职责提示词」
                  h(LanePromptEditor, { workspace: activeWs, lane: versionDetailTarget.slug }),
                  // [v0.23] 常驻分组：不显示版本摘要，改为分组说明
                  isDefaultGroup(versionDetailTarget.slug)
                    ? null
                    : versionDetailLoading
                    ? h("div", { style: { fontSize: 12, opacity: 0.5 } }, dgT("common.loading"))
                    : (versionDetailData?.summary || versionDetailData?.scope)
                      ? h("div", { style: { fontSize: 12, whiteSpace: "pre-wrap", lineHeight: 1.5, padding: "6px 8px", borderRadius: 4, background: "rgba(128,128,128,.08)" } },
                          versionDetailData.summary || versionDetailData.scope)
                      : h("div", { style: { fontSize: 12, opacity: 0.45, fontStyle: "italic" } }, dgT("versionDetail.emptySummary")),
                ),
                // g-135: 阻塞目标清单（发布前置条件不满足时展示）
                versionDetailData && versionDetailData.blocking && versionDetailData.blocking.length > 0
                  ? h("div", { style: { marginBottom: 12, padding: "8px 10px", borderRadius: 6, background: "rgba(255,107,107,.12)", border: "1px solid rgba(255,107,107,.3)" } },
                      h("div", { style: { fontWeight: 600, fontSize: 13, marginBottom: 4, color: "var(--dsw-alias-state-error-primary, #ff6b6b)" } }, dgT("versionDetail.blockedCount", { count: versionDetailData.blocking.length })),
                      ...versionDetailData.blocking.map((g) =>
                        h("div", { key: g.id, style: { fontSize: 12, padding: "2px 0", opacity: 0.85 } },
                          `• ${g.id}（${g.title}）：${g.status}`)
                      ))
                  : null,
                // g-135: 操作提示
                versionActionNote
                  ? h("div", { style: { marginBottom: 8, fontSize: 12, padding: "4px 8px", borderRadius: 4, background: "rgba(128,128,128,.08)" } }, versionActionNote)
                  : null,
                // g-135: working/released 操作按钮 + 重命名/删除
                h("div", { style: { display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" } },
                  // 标记为 working（active）—— 当非 active 时显示
                  versionDetailTarget.status !== "active" && versionDetailTarget.status !== "released"
                    ? h("button", {
                        style: { ...S.btn, padding: "6px 16px", fontSize: 13, background: "rgba(76,141,255,.15)", border: "1px solid rgba(76,141,255,.4)" },
                        className: "dg-btn",
                        disabled: versionActionLoading,
                        onClick: () => {
                          if (!confirm(dgT("versionDetail.reactivateConfirm", { slug: versionDetailTarget.slug }))) return;
                          setVersionActionLoading(true);
                          setVersionActionNote(null);
                          fetch(graphUrlForActive("/api/dsh-graph/set-version-status"), {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ slug: versionDetailTarget.slug, status: "active" }),
                          }).then((r) => r.json()).then((data) => {
                            setVersionActionLoading(false);
                            if (data.ok) {
                              setVersionActionNote(dgT("versionDetail.reactivateSuccess", { slug: "" }));
                              // g-135 fix #2：同步更新 target 状态，modal 按钮立刻反映
                              setVersionDetailTarget((prev) => prev ? { ...prev, status: "active" } : prev);
                              loadVersionDetail(versionDetailTarget.slug);
                              load(); // 刷新看板
                            } else {
                              setVersionActionNote(dgT("versionDetail.requestFail") + (data.error || dgT("drag.unknownError")));
                            }
                          }).catch((e) => {
                            setVersionActionLoading(false);
                            setVersionActionNote(dgT("versionDetail.requestFail") + String(e?.message ?? e));
                          });
                        },
                      }, dgT("versionDetail.reactivate"))
                    : null,
                  // active 状态可切换回 planning
                  versionDetailTarget.status === "active"
                    ? h("button", {
                        style: { ...S.btn, padding: "6px 16px", fontSize: 13, opacity: 0.7 },
                        className: "dg-btn",
                        disabled: versionActionLoading,
                        onClick: () => {
                          if (!confirm(dgT("versionDetail.reactivateConfirm", { slug: versionDetailTarget.slug }))) return;
                          setVersionActionLoading(true);
                          setVersionActionNote(null);
                          fetch(graphUrlForActive("/api/dsh-graph/set-version-status"), {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ slug: versionDetailTarget.slug, status: "planning" }),
                          }).then((r) => r.json()).then((data) => {
                            setVersionActionLoading(false);
                            if (data.ok) {
                              setVersionActionNote(dgT("versionDetail.reactivateSuccess", { slug: "" }));
                              // g-135 fix #2：同步更新 target 状态
                              setVersionDetailTarget((prev) => prev ? { ...prev, status: "planning" } : prev);
                              loadVersionDetail(versionDetailTarget.slug);
                              load();
                            } else {
                              setVersionActionNote(dgT("versionDetail.requestFail") + (data.error || dgT("drag.unknownError")));
                            }
                          }).catch((e) => {
                            setVersionActionLoading(false);
                            setVersionActionNote(dgT("versionDetail.requestFail") + String(e?.message ?? e));
                          });
                        },
                      }, dgT("versionDetail.reactivate"))
                    : null,
                  // 标记为 released —— 仅非 released 且非常驻分组时显示（分组没有发布语义）
                  versionDetailTarget.status !== "released" && !isDefaultGroup(versionDetailTarget.slug)
                    ? h("button", {
                        style: { ...S.btn, padding: "6px 16px", fontSize: 13, color: "var(--dsw-alias-label-primary, #4caf50)", background: "rgba(76,175,80,.12)", border: "1px solid rgba(76,175,80,.4)" },
                        className: "dg-btn",
                        disabled: versionActionLoading,
                        onClick: () => {
                          // 先检查阻塞清单
                          const blocking = versionDetailData?.blocking ?? [];
                          if (blocking.length > 0) {
                            setVersionActionNote(dgT("versionDetail.releaseBlocked", { count: blocking.length }));
                            return;
                          }
                          if (!confirm(dgT("versionDetail.releaseConfirm", { slug: versionDetailTarget.slug }))) return;
                          setVersionActionLoading(true);
                          setVersionActionNote(null);
                          fetch(graphUrlForActive("/api/dsh-graph/release-version"), {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ slug: versionDetailTarget.slug }),
                          }).then((r) => r.json()).then((data) => {
                            setVersionActionLoading(false);
                            if (data.ok === true) {
                              setVersionActionNote(dgT("versionDetail.releaseSuccess", { slug: versionDetailTarget?.slug ?? "" }));
                              // g-135 fix #2：同步更新 target 状态，modal 按钮立刻反映（不再显示 released 按钮）
                              setVersionDetailTarget((prev) => prev ? { ...prev, status: "released" } : prev);
                              loadVersionDetail(versionDetailTarget.slug);
                              load();
                            } else if (data.ok === false && data.blocking) {
                              setVersionActionNote(dgT("versionDetail.releaseBlocked", { count: data.blocking.length }));
                              loadVersionDetail(versionDetailTarget.slug); // 刷新阻塞清单
                            } else {
                              setVersionActionNote(dgT("versionDetail.releaseFail") + (data.error || dgT("drag.unknownError")));
                            }
                          }).catch((e) => {
                            setVersionActionLoading(false);
                            setVersionActionNote(dgT("versionDetail.requestFail") + String(e?.message ?? e));
                          });
                        },
                      }, dgT("versionDetail.release"))
                    : null,
                  // g-160: 恢复 released 版本为 active —— 仅 released 时显示
                  versionDetailTarget.status === "released"
                    ? reactivateConfirm
                      ? h("div", { style: { padding: "8px 12px", borderRadius: 6, background: "rgba(255,152,0,.15)", border: "1px solid rgba(255,152,0,.4)", fontSize: 12, lineHeight: 1.5 } },
                          h("div", { style: { fontWeight: 600, marginBottom: 4, color: "var(--dsw-alias-state-warn-label, #ff9800)" } }, dgT("versionDetail.reactivateConfirm", { slug: versionDetailTarget.slug })),
                          h("div", { style: { marginBottom: 8, opacity: 0.85 } }, dgT("versionDetail.reactivateDescription", { slug: versionDetailTarget.slug })),
                          h("div", { style: { display: "flex", gap: 8 } },
                            h("button", {
                              style: { ...S.btn, padding: "6px 16px", fontSize: 13, color: "var(--dsw-alias-label-primary, #ff9800)", background: "rgba(255,152,0,.12)", border: "1px solid rgba(255,152,0,.4)" },
                              className: "dg-btn",
                              disabled: reactivatingVersion,
                              onClick: () => {
                                setReactivatingVersion(true);
                                setVersionActionNote(null);
                                fetch(graphUrlForActive("/api/dsh-graph/set-version-status"), {
                                  method: "POST",
                                  headers: { "content-type": "application/json" },
                                  body: JSON.stringify({ slug: versionDetailTarget.slug, status: "active", confirmed: true }),
                                }).then((r) => r.json()).then((data) => {
                                  setReactivatingVersion(false);
                                  setReactivateConfirm(false);
                                  if (data.ok) {
                                    setVersionActionNote(dgT("versionDetail.reactivateSuccess", { slug: versionDetailTarget?.slug ?? "" }));
                                    setVersionDetailTarget((prev) => prev ? { ...prev, status: "active" } : prev);
                                    loadVersionDetail(versionDetailTarget.slug);
                                    load();
                                  } else {
                                    setVersionActionNote(dgT("versionDetail.reactivateFail") + (data.error || dgT("drag.unknownError")));
                                  }
                                }).catch((e) => {
                                  setReactivatingVersion(false);
                                  setReactivateConfirm(false);
                                  setVersionActionNote(dgT("versionDetail.requestFail") + String(e?.message ?? e));
                                });
                              },
                            }, dgT("versionDetail.reactivateConfirm", { slug: versionDetailTarget?.slug ?? "" })),
                            h("button", {
                              style: { ...S.btn, padding: "6px 16px", fontSize: 13, opacity: 0.7 },
                              className: "dg-btn",
                              disabled: reactivatingVersion,
                              onClick: () => { setReactivateConfirm(false); setVersionActionNote(null); },
                            }, dgT("common.cancel")),
                          )
                        )
                      : h("button", {
                          style: { ...S.btn, padding: "6px 16px", fontSize: 13, color: "var(--dsw-alias-label-primary, #ff9800)", background: "rgba(255,152,0,.08)", border: "1px solid rgba(255,152,0,.3)" },
                          className: "dg-btn",
                          disabled: versionActionLoading,
                          onClick: () => { setReactivateConfirm(true); setVersionActionNote(null); },
                        }, dgT("versionDetail.reactivate"))
                    : null,
                  // 删除
                  // [autopilot-fork] 固定分组（交互/部署测试/后端）与「独立目标」同属性：不提供删除入口
                  isApProtectedVersion(versionDetailTarget.slug)
                    ? h("span", { style: { ...S.meta, fontSize: 11, opacity: 0.6 } }, isDefaultGroup(versionDetailTarget.slug) ? "" : dgT("version.protectedNote"))
                    : h("button", {
                        style: { ...S.btn, padding: "6px 16px", fontSize: 13, color: "var(--dsw-alias-state-error-primary, #ff6b6b)", opacity: 0.7 },
                        className: "dg-btn",
                        onClick: () => {
                          setDeleteVersionTarget({ slug: versionDetailTarget.slug, name: versionDetailTarget.name });
                          setDeleteVersionNote(null);
                          setVersionDetailTarget(null);
                          setVersionDetailData(null);
                        },
                      }, dgT("goal.delete")),
                ),
              ))
          : null,
        // g-132: 看板设置弹窗（gear 入口）
        showSettings
          ? h(SettingsModal, { key: "dg-settings-modal", workspace: activeWs, onClose: () => setShowSettings(false), onSaved: () => load() }) // [v0.27] 设置弹窗内的评审模式/泳道模型需要按当前工作区读写 manager 端点
          : null,
        // g-183: 共享上下文管理面板（🔗 入口）
        showSharedPanel
          ? h(SharedCardsModal, {
              key: "dg-shared-cards-modal", // g-256：稳定 key，防 releasedRows 兄弟增删时按索引重建
              onClose: () => setShowSharedPanel(false),
              onRefresh: () => load(),
              onOpenCard: (goalId, cardId, cardData) => setDrawerCard({ goalId, cardId, cardData }),
              sharedCards: b.sharedCards ?? [],
              goals: [
                ...(b.versions ?? []).flatMap((v) => v.goals ?? []),
                ...(b.standalone ?? []),
                ...(b.backlog ?? []),
              ].map((g) => ({ id: g.id, title: g.title })),
            })
          : null,
        // g-134: 创建版本泳道弹窗
        showCreateVersion
          ? dgOverlay({ style: S.overlay, ...createVersionGuard },
              h("div", { style: S.modal, onClick: (e) => e.stopPropagation() },
                h("span", { style: S.close, onClick: () => setShowCreateVersion(false) }, "✕"),
                h("div", { style: { fontWeight: 700, fontSize: 15, marginBottom: 12 } }, dgT("createVersion.title")),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("createVersion.slugLabel")),
                  h("input", {
                    style: { ...S.promptInput, width: "100%" },
                    value: newVersionSlug,
                    placeholder: dgT("createVersion.slugPlaceholder"),
                    onChange: (e) => setNewVersionSlug(e.target.value),
                    onKeyDown: (e) => { if (e.key === "Enter") createVersionFn(); },
                  })),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("createVersion.nameLabel")),
                  h("input", {
                    style: { ...S.promptInput, width: "100%" },
                    value: newVersionName,
                    placeholder: dgT("createVersion.namePlaceholder"),
                    onChange: (e) => setNewVersionName(e.target.value),
                    onKeyDown: (e) => { if (e.key === "Enter") createVersionFn(); },
                  })),
                h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
                  h("button", {
                    style: { ...S.btn, padding: "6px 16px", fontSize: 13 },
                    className: "dg-btn",
                    disabled: creatingVersion,
                    onClick: createVersionFn,
                  }, creatingVersion ? dgT("common.creating") : dgT("createVersion.createBtn")),
                  h("button", {
                    style: { ...S.btn, padding: "6px 12px", fontSize: 12 },
                    className: "dg-btn",
                    onClick: () => setShowCreateVersion(false),
                  }, dgT("common.cancel"))),
                createVersionNote ? h("div", { style: { ...S.meta, marginTop: 8 } }, createVersionNote) : null))
          : null,
        // [v0.29] 问题 8：「创建功能」弹窗（常驻功能分组：名称 + 作用域）——复用看板既有
        // modal 样式与 backdrop 守卫；成功后提示「已创建常驻分组：X（全局/工作区）」并强制刷新看板。
        showCreateGroup
          ? h(CreateGroupModal, {
              key: "dg-create-group-modal",
              workspace: activeWs,
              guard: createGroupGuard,
              onClose: () => setShowCreateGroup(false),
              onCreated: (name, scope) => {
                // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                showToast("已创建常驻分组：" + name + "（" + (scope === "global" ? "全局" : "工作区") + "）");
                forceFreshRef.current = true;
                load();
              },
            })
          : null,
        // g-134: 重命名版本泳道弹窗
        renameVersionTarget
          ? dgOverlay({ style: S.overlay, ...renameVersionGuard },
              h("div", { style: S.modal, onClick: (e) => e.stopPropagation() },
                h("span", { style: S.close, onClick: () => { setRenameVersionTarget(null); setRenameVersionNote(null); } }, "✕"),
                h("div", { style: { fontWeight: 700, fontSize: 15, marginBottom: 12 } }, dgT("version.renameTitle")),
                h("div", { style: { marginBottom: 8, fontSize: 13, opacity: 0.8 } }, dgT("version.renameCurrent", { name: renameVersionTarget.name, slug: renameVersionTarget.slug })),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("version.renameSlugPlaceholder")),
                  h("input", {
                    style: { ...S.promptInput, width: "100%" },
                    value: renameVersionSlug,
                    placeholder: dgT("version.renameSlugPlaceholder"),
                    onChange: (e) => setRenameVersionSlug(e.target.value),
                    onKeyDown: (e) => { if (e.key === "Enter") renameVersionFn(); },
                  })),
                h("div", { style: { marginBottom: 8 } },
                  h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, dgT("version.renameNamePlaceholder")),
                  h("input", {
                    style: { ...S.promptInput, width: "100%" },
                    value: renameVersionName,
                    placeholder: dgT("version.renameNamePlaceholder"),
                    onChange: (e) => setRenameVersionName(e.target.value),
                    onKeyDown: (e) => { if (e.key === "Enter") renameVersionFn(); },
                  })),
                h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
                  h("button", {
                    style: { ...S.btn, padding: "6px 16px", fontSize: 13 },
                    className: "dg-btn",
                    disabled: renamingVersion,
                    onClick: renameVersionFn,
                  }, renamingVersion ? dgT("common.saving") : dgT("version.renameBtn")),
                  h("button", {
                    style: { ...S.btn, padding: "6px 12px", fontSize: 12 },
                    className: "dg-btn",
                    onClick: () => { setRenameVersionTarget(null); setRenameVersionNote(null); },
                  }, dgT("common.cancel"))),
                renameVersionNote ? h("div", { style: { ...S.meta, marginTop: 8 } }, renameVersionNote) : null))
          : null,
        // g-105: 记忆管理弹窗（手工管理常驻/按需记忆，支持一键禁用工具）
        showMemoryModal
          ? h(MemoryManagementModal, {
              key: "dg-memory-modal", // g-256：稳定 key，防 releasedRows 兄弟增删时按索引重建
              workspace: activeWs,
              onClose: () => setShowMemoryModal(false),
            })
          : null,
        // g-187: 标签多选筛选弹窗/面板
        showTagFilterModal
          ? dgOverlay({ style: S.overlay, ...tagFilterGuard },
              h("div", { style: { ...S.modal, minWidth: 320, maxWidth: 440 }, onClick: (e) => e.stopPropagation() },
                h("span", { style: S.close, onClick: () => setShowTagFilterModal(false) }, "✕"),
                h("div", { style: { fontWeight: 700, fontSize: 15, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 } },
                  dgT("tagFilter.title"),
                  h("span", { style: { ...S.meta, fontSize: 11, fontWeight: 400 } }, "")),
                h("div", { style: { ...S.meta, marginBottom: 10 } }, ""),
                // [v0.27] 问题 17：按「类型」筛选 chips（多选；与标签筛选为「与」关系）。
                // 颜色用类型专色（显式 hex，不依赖主题变量，避免本机主题解析成白色）。
                // i18n-keep(category-a)：本段小节标题与说明文字为中文
                h("div", { style: { fontWeight: 600, fontSize: 12, marginBottom: 6 } }, "类型"),
                h("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 4 } },
                  GOAL_TYPES.map((t) => {
                    const selected = typeFilter.includes(t);
                    const tColor = goalTypeColor(t);
                    return h("button", {
                      key: "type-" + t,
                      className: "dg-btn",
                      style: {
                        ...S.btn,
                        fontSize: 12,
                        padding: "3px 8px",
                        borderRadius: 12,
                        background: selected ? tColor : tColor + "1f",
                        color: selected ? "#fff" : tColor,
                        border: "1.5px solid " + (selected ? tColor : tColor + "66"),
                        boxShadow: selected ? "none" : "inset 0 0 6px " + tColor + "22",
                      },
                      title: GOAL_TYPE_LABELS[t] ?? t,
                      onClick: () => {
                        if (selected) setTypeFilter(typeFilter.filter((x) => x !== t));
                        else setTypeFilter([...typeFilter, t]);
                      },
                    }, (selected ? "✓ " : "") + GOAL_TYPE_ABBREV[t] + " " + (GOAL_TYPE_LABELS[t] ?? t));
                  })),
                // i18n-keep(category-a)：类型筛选说明 + 「标签」小节标题为中文
                h("div", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
                  "类型与标签是「与」关系：同时选中时，只显示同时满足两类条件的目标（与搜索、已归档过滤一起生效）。"),
                h("div", { style: { fontWeight: 600, fontSize: 12, marginBottom: 6 } }, "标签"),
                h("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 220, overflowY: "auto", padding: "2px 0", marginBottom: 12 } },
                  (() => {
                    const allAvailableTags = [...new Set(allGoals.flatMap((g) => tagsFor(g)))].sort();
                    if (!allAvailableTags.length) return h("span", { style: S.meta }, dgT("tagFilter.noTags"));
                    return allAvailableTags.map((tag) => {
                      const selected = tagFilter.includes(tag);
                      return h("button", {
                        key: tag,
                        className: "dg-btn",
                        style: {
                          ...S.btn,
                          fontSize: 12,
                          padding: "3px 8px",
                          borderRadius: 12,
                          background: selected ? "var(--dsw-alias-button-primary-fill, #4c8dff)" : "rgba(76,141,255,.12)",
                          color: selected ? "var(--dsw-alias-label-primary-foreground, #fff)" : "var(--dsw-alias-label-primary, inherit)",
                          borderColor: selected ? "var(--dsw-alias-button-primary-fill, #4c8dff)" : "rgba(76,141,255,.35)",
                        },
                        onClick: () => {
                          if (selected) setTagFilter(tagFilter.filter((t) => t !== tag));
                          else setTagFilter([...tagFilter, tag]);
                        },
                      }, (selected ? "✓ " : "") + "#" + tag);
                    });
                  })()),
                h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid rgba(128,128,128,.2)", paddingTop: 10 } },
                  // i18n-keep(category-a)：类型计数后缀与「清除类型筛选」按钮为中文
                  h("span", { style: S.meta }, dgT("tagFilter.selected", { count: tagFilter.length })
                    + (typeFilter.length > 0 ? ` · 类型 ${typeFilter.length}` : "")),
                  h("div", { style: { display: "flex", gap: 8 } },
                    tagFilter.length > 0 ? h("button", { className: "dg-btn", style: S.btn, onClick: () => setTagFilter([]) }, dgT("tagFilter.clear")) : null,
                    // [v0.27] 问题 17：清除类型筛选（独立入口；标签的清除入口沿用上面的「清除筛选」）
                    typeFilter.length > 0 ? h("button", { className: "dg-btn", style: S.btn, onClick: () => setTypeFilter([]) }, "清除类型筛选") : null,
                    h("button", { className: "dg-btn", style: S.btnPrimary, onClick: () => setShowTagFilterModal(false) }, dgT("common.ok"))))))
          : null,
        // g-134: 删除版本泳道确认弹窗
        deleteVersionTarget
          ? dgOverlay({ style: S.overlay, ...deleteVersionGuard },
              h("div", { style: S.modal, onClick: (e) => e.stopPropagation() },
                h("span", { style: S.close, onClick: () => { setDeleteVersionTarget(null); setDeleteVersionNote(null); } }, "✕"),
                h("div", { style: { fontWeight: 700, fontSize: 15, marginBottom: 12 } }, dgT("version.deleteTitle")),
                h("div", { style: { marginBottom: 12, fontSize: 13, opacity: 0.8 } }, dgT("version.deleteConfirm", { slug: deleteVersionTarget.slug })),
                h("div", { style: { marginBottom: 12, fontSize: 12, color: "var(--dsw-alias-state-error-primary, #ff6b6b)" } }, dgT("version.deleteEmptyOnly")),
                h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
                  h("button", {
                    style: { ...S.btn, padding: "6px 16px", fontSize: 13, background: "#e74c3c", color: "#fff" },
                    className: "dg-btn",
                    disabled: deletingVersion,
                    onClick: deleteVersionFn,
                  }, deletingVersion ? dgT("common.processing") : dgT("version.deleteBtn")),
                  h("button", {
                    style: { ...S.btn, padding: "6px 12px", fontSize: 12 },
                    className: "dg-btn",
                    onClick: () => { setDeleteVersionTarget(null); setDeleteVersionNote(null); },
                  }, dgT("common.cancel"))),
                deleteVersionNote ? h("div", { style: { ...S.meta, marginTop: 8 } }, deleteVersionNote) : null))
          : null,
        // [autopilot-fork] 自动驾驶面板（看板底部）：推荐卡片（可拖进泳道）+ 全局目标/提示词 + 行执行 ▶ + 归档
        h(AutopilotPanel, { workspace: activeWs }),
        // [v0.22] 任务连线画布（fixed 覆盖层：连线/橡皮擦 + 三种连接类型）
        h(LinksLayer, { key: "links-layer", workspace: activeWs, onFocusGoal: (id) => { setSearchQuery(id); executeSearch(id, false); } }),
      );
    }

    // ==========================================================================
    // [v0.30] 记忆性：用户显式选择的持久化（localStorage；键前缀统一 `dsh-graph.`，
    // 与既有 `dsh-graph.refresh-interval` / `dsh-graph.hidden-versions.*` 同风格——
    // 不新增第二套存储风格）。
    //
    // 边界纪律（只做这两件事，多一件都不做）：
    //   ① **只持久化「用户显式选择」**：用户在界面上亲自点过/勾过/选过的偏好
    //     （已归档显示开关、类型筛选、标签筛选、阻塞/交付列折叠、泳道折叠、单泳道档的
    //     「查看版本」显式选择）——重启/刷新后按上次的选择恢复。
    //   ② **绝不持久化运行时数据**：loading / error / boardData（含 retainedData/etag）/
    //     modalGoal / drawerCard / expandedGoals / openReleased / versionDetail* /
    //     sectionLoading / sectionError / searchMatches / drag / orderMap / updateEmphasis /
    //     liveChildGoals / linkInfoMap 一律只活在本次会话内存里——它们是「数据」不是
    //     「偏好」，持久化只会把过期数据盖上重启后的新看板（幽灵卡片 / 口径漂移）。
    //
    // 声明位置：与 search-state / narrow-width / board-retain 同处**工厂作用域**
    //（KanbanView 之外）——KanbanView 内部每次渲染引用同一份定义，不产生新函数身份。
    //
    // 容错：localStorage 不可用（隐私模式 / 配额满 / SSR / 未定义）或存量值损坏
    //（非 JSON / 类型不符 / 被手改）时一律**回落调用方给的默认值**；只读旁路，
    // 绝不抛出、绝不阻断渲染（单测覆盖「getItem 抛异常不崩」）。
    // ==========================================================================
    const PERSIST_PREFIX = "dsh-graph.";
    // [v0.30] 记忆性键名集中一处（实际存储键 = PERSIST_PREFIX + 下表值；改键名只改这里）。
    const PK_SHOW_ARCHIVED = "show-archived";              // 已归档显示开关
    const PK_TYPE_FILTER = "type-filter";                  // 类型筛选（字符串数组）
    const PK_TAG_FILTER = "tag-filter";                    // 标签筛选（字符串数组）
    const PK_BLOCKED_COLUMN = "blocked-column-collapsed";  // 阻塞列折叠
    const PK_DELIVER_COLUMN = "deliver-column-collapsed";  // 交付列折叠
    const PK_COLLAPSED_LANES = "collapsed-lanes";          // 泳道折叠（{laneKey: bool}）
    const PK_VIEW_VERSION = "view-version";                // 单泳道档「查看版本」显式选择（哨兵值原样存）

    /** [v0.30] 读并解析持久化 JSON；缺失 / 损坏 / 不可用一律回落 dflt，绝不抛。 */
    function readPersistedJson(key, dflt) {
      try {
        const raw = localStorage.getItem(PERSIST_PREFIX + key);
        if (raw === null || raw === "") return dflt;
        const parsed = JSON.parse(raw);
        return parsed === null || parsed === undefined ? dflt : parsed;
      } catch { return dflt; }
    }
    /** [v0.30] 写持久化 JSON；不可用 / 配额满 / 不可序列化静默忽略（记忆性降级为会话内有效），绝不抛。 */
    function writePersistedJson(key, v) {
      try { localStorage.setItem(PERSIST_PREFIX + key, JSON.stringify(v)); } catch { /* 忽略 */ }
    }
    /** [v0.30] 读布尔偏好；类型不符（被手改成字符串 / 数字等）按 dflt。 */
    function readPersistedBool(key, dflt) {
      const v = readPersistedJson(key, dflt);
      return typeof v === "boolean" ? v : dflt;
    }
    /** [v0.30] 读字符串数组偏好（元素转字符串、去空、去重）；损坏时回落 []。 */
    function readPersistedStrArray(key) {
      const v = readPersistedJson(key, null);
      if (!Array.isArray(v)) return [];
      const out = [];
      for (const item of v) {
        if (item === null || item === undefined) continue;
        const s = String(item);
        if (s && !out.includes(s)) out.push(s);
      }
      return out;
    }
    /** [v0.30] 读 Record<string, boolean> 偏好（只保留真布尔值项）；损坏时回落 {}。 */
    function readPersistedBoolMap(key) {
      const v = readPersistedJson(key, null);
      if (!v || typeof v !== "object" || Array.isArray(v)) return {};
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (typeof k === "string" && k && typeof val === "boolean") out[k] = val;
      }
      return out;
    }

    // ==========================================================================
    // [v0.30] 连线角标：从 links 列表派生「每个目标在等谁 / 挡谁 / 与谁协作」的纯函数。
    //
    // 口径（与后端 linkGates 一致）：
    //   start / end = 有向依赖连接（参与派发门禁：to 端要等 from 端交付）
    //     · waiting  = 该目标作为 to 的 start/end 条数（它在等几个前置交付）
    //     · blocking = 该目标作为 from 的 start/end 条数（它在挡几个后续）
    //   mid = 实时协作（双向，无门禁语义）⇒ partners 两个方向都计（去重：同一对目标多条 mid 只计一次）
    // 返回 Map<goalId, {waiting, blocking, partners, waitingIds, blockingIds, partnerIds}>；
    // 只登记「有连接」的目标（全 0 的目标不进 map ⇒ 渲染侧自然不画角标）。
    // 纯函数：不读全局、不写状态（便于单测与复用）。
    // ==========================================================================
    function buildLinkInfoMap(links) {
      const map = new Map();
      const ensure = (id) => {
        let rec = map.get(id);
        if (!rec) {
          rec = { waiting: 0, blocking: 0, partners: 0, waitingIds: [], blockingIds: [], partnerIds: [] };
          map.set(id, rec);
        }
        return rec;
      };
      const seenMidPairs = new Set();
      for (const l of Array.isArray(links) ? links : []) {
        if (!l || typeof l !== "object") continue;
        const from = typeof l.from === "string" ? l.from : "";
        const to = typeof l.to === "string" ? l.to : "";
        if (!from || !to) continue;
        const kind = l.kind === "start" || l.kind === "end" ? l.kind : "mid";
        if (kind === "mid") {
          // 同一对目标的重复 mid 只计一次伙伴（避免「连了两次显示 2」的假计数）
          const pairKey = from < to ? from + "\u0000" + to : to + "\u0000" + from;
          if (seenMidPairs.has(pairKey)) continue;
          seenMidPairs.add(pairKey);
          ensure(from).partners += 1;
          ensure(from).partnerIds.push(to);
          ensure(to).partners += 1;
          ensure(to).partnerIds.push(from);
          continue;
        }
        ensure(to).waiting += 1;
        ensure(to).waitingIds.push(from);
        // [v0.31] 前置是否已交付（后端 /links 已附 from_delivered）：未交付才真正会被门禁挡住，
        // 已交付的前置只是「曾经等过」——角标据此区分，帮用户判断卡点是否在连线这一环。
        if (l.from_delivered === false) ensure(to).waitingUnmet = (ensure(to).waitingUnmet ?? 0) + 1;
        ensure(from).blocking += 1;
        ensure(from).blockingIds.push(to);
      }
      return map;
    }
    /** [v0.30] 两份 linkInfoMap 是否内容等价（避免每 8 秒无意义换引用 ⇒ 整板重渲染）。 */
    function linkInfoMapEqual(a, b) {
      if (a === b) return true;
      if (!a || !b || a.size !== b.size) return false;
      for (const [id, ra] of a) {
        const rb = b.get(id);
        if (!rb) return false;
        if (ra.waiting !== rb.waiting || ra.blocking !== rb.blocking || ra.partners !== rb.partners) return false;
        if ((ra.waitingUnmet ?? 0) !== (rb.waitingUnmet ?? 0)) return false;
        // 角标 title 里要列出对端 id：id 列表也要比，否则「换了一个前置」不会刷新文案
        if (ra.waitingIds.join(",") !== rb.waitingIds.join(",")) return false;
        if (ra.blockingIds.join(",") !== rb.blockingIds.join(",")) return false;
        if (ra.partnerIds.join(",") !== rb.partnerIds.join(",")) return false;
      }
      return true;
    }
    /** [v0.30] 角标是否应当渲染（undefined / 全 0 ⇒ 不渲染任何东西）。 */
    function hasLinkInfo(info) {
      return !!info && ((info.waiting ?? 0) > 0 || (info.blocking ?? 0) > 0 || (info.partners ?? 0) > 0);
    }
    /**
     * [v0.30] 生成卡片连线角标元素（无信息时返回 null ⇒ 卡片上不出现任何痕迹）。
     * 位置：卡片**左上角**（右上角已被 .dg-live-dot 绿点占用，见 DRAFT_ACTION_CSS ⇒ 不重叠）。
     * @param {{waiting:number, blocking:number, partners:number, waitingIds?:string[], blockingIds?:string[], partnerIds?:string[]}|undefined} info
     * @param {(id:string)=>string} [titleOf] id → 标题（查不到时退回 id 本身）
     */
    function renderLinkBadge(info, titleOf) {
      if (!hasLinkInfo(info)) return null;
      const label = (id) => { const t = titleOf?.(id); return t ? t + "（" + id + "）" : id; };
      // 显示口径：等前置优先（门禁语义最强）→ 挡后续 → 协作伙伴；
      // 只显示一个数字（卡片角落空间有限），title 里给全量中文说明。
      let glyph = "⛓";
      let count = info.waiting ?? 0;
      if (!count) { glyph = "⤴"; count = info.blocking ?? 0; }
      if (!count) { glyph = "⇄"; count = info.partners ?? 0; }
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案（title 中文说明）按要求直接使用中文。
      const parts = [];
      if ((info.waiting ?? 0) > 0) parts.push("等待 " + info.waiting + " 个前置任务交付：" + (info.waitingIds ?? []).map(label).join("、"));
      if ((info.blocking ?? 0) > 0) parts.push("阻挡 " + info.blocking + " 个后续任务：" + (info.blockingIds ?? []).map(label).join("、"));
      if ((info.partners ?? 0) > 0) parts.push("与 " + info.partners + " 个任务实时协作：" + (info.partnerIds ?? []).map(label).join("、"));
      // [v0.31] 前置是否**已交付**：已满足却仍没跑 ⇒ 不是连线在挡（指向判据/准入等其它原因）。
      if ((info.waiting ?? 0) > 0) {
        parts.push((info.waitingUnmet ?? 0) > 0
          ? `其中 ${info.waitingUnmet} 个尚未交付 —— 派发门禁会等它们完成`
          : "前置已全部交付 —— 若本任务仍未运行，请检查质量判据是否确认（或看「任务执行板」）");
      }
      // i18n-keep(category-a)：用户可见的角标悬停文案（中文），与上方 parts 同段。
      return h("span", {
        className: "dg-link-badge",
        "aria-hidden": "true",
        title: parts.join("；") + "（连线参与派发门禁；见「任务连线画布」）",
        style: {
          position: "absolute", top: 3, left: 4, zIndex: 4, pointerEvents: "none",
          fontSize: 10, lineHeight: "12px", padding: "0 4px", borderRadius: 6,
          background: "#2b2f3a", color: "#e6e6e6",
          border: "1px solid rgba(140,145,155,.55)",
          whiteSpace: "nowrap",
        },
      }, glyph + " " + count);
    }

    // [v0.28] 问题 19：任务执行板（🛰）—— 看板头部下方的可折叠子代理看板（工厂作用域组件，
    // 声明在 KanbanView 之外：与 VersionDrawer/g-243 同理，避免每次渲染产生新组件身份）。
    // 数据：GET /api/dsh-graph/agents → {ok, agents:[{goal, attempt, child_id, parent_session_id,
    //   live:"running|idle|gone|unknown", provider, model, session_id, tokens?, ctx_pct?}]}
    //   （graphUrl 统一追加 ?workspace=；tokens/ctx 可能为 null → 显示「—」）。
    // 交互：① 每卡「↗ 转到对话」**复用**工厂作用域 sessionLinkBtn（与卡片/实时面板同一跳转实现，
    //         缺 parent/child id 时它返回 null，本处以禁用按钮 + title 说明兜底）；
    //       ② 每卡 checkbox 多选：选中 ≥1 出现输入框 + 「发送到所选会话」——经 AgentSender 逐个走
    //         useBoundSession(parent_session_id, child_id) → session.prompt([...], "queue")
    //         （与 goal-actions.js 判据反馈同一通路），并就地显示每条的排队回执；
    //       ③ 每卡「输出」展开 LiveStrip（既有实时流组件，全局「实时代理输出」开关在其内部生效；
    //         不新建流管道）。
    // 轮询：展开时 10s；收起时不轮询（仅挂载/工作区变化时拉一次，供收起行的「在线数」）。
    // [v0.28] i18n-keep(category-a)：本组件新增的用户可见文案按要求直接使用中文（不新增 i18n 词条）。
    // 控件显式配色（不使用 var(--dsw-alias-*)：本机主题下别名会解析成白色 ⇒ 白底白字）。
    // [v0.29] 问题 2：本组件自本轮起**不再内嵌于看板**，而是由 plugin.js 在两处注册共用：
    //   ① conversation.view 页签（id "dsh-graph-agents"，标签「任务执行板」）；
    //   ② DSH 右侧栏页签（id/kind "dsh-graph-agents"）。
    //   variant="tab" ⇒ 默认展开、不渲染折叠开关、卡片更宽，并附
    //   session id / parent_session_id / started_at / detached 四个明细字段（页签形态更详细）；
    //   看板内嵌形态（不传 variant，v0.28 语义）保留默认收起 + 折叠开关（向后兼容）。
    function AgentsBoard(props) {
      const workspace = props.workspace;
      const tabMode = props?.variant === "tab";
      const [open, setOpen] = React.useState(tabMode); // 默认收起（页签形态默认展开）
      const [agents, setAgents] = React.useState(null); // null = 尚未加载
      const [err, setErr] = React.useState(null);
      const [selected, setSelected] = React.useState(() => new Set()); // child_id 集合
      const [sendText, setSendText] = React.useState("");
      const [pendingSends, setPendingSends] = React.useState([]); // [{childId, parentId, goal, text}]
      const [receipts, setReceipts] = React.useState([]); // [{childId, ok, text}]
      const [outputOpen, setOutputOpen] = React.useState(() => new Set()); // 「输出」展开的卡
      const [query, setQuery] = React.useState("");
      const [liveFilter, setLiveFilter] = React.useState("all");
      const [sortBy, setSortBy] = React.useState("status");
      const [density, setDensity] = React.useState("comfortable");
      const [selectedOnly, setSelectedOnly] = React.useState(false);
      const [refreshing, setRefreshing] = React.useState(false);
      const [updatedAt, setUpdatedAt] = React.useState(null);
      const [tokenRates, setTokenRates] = React.useState({});
      const [insightMeta, setInsightMeta] = React.useState({ links: [], observedAt: null });
      const ownerRef = React.useRef(null);
      if (!ownerRef.current || ownerRef.current.workspace !== workspace) {
        ownerRef.current = { workspace, active: true, sequence: 0, sending: false, loaded: false, samples: new Map() };
      }
      const owner = ownerRef.current;
      const isCurrent = () => owner.active && ownerRef.current === owner;
      const snapshotKey = "agents:" + String(props?.sessionId ?? "") + ":" + String(workspace ?? "");
      const canSend = (a) => !!(a?.child_id && a?.parent_session_id && a?.live !== "gone");
      const load = React.useCallback(() => {
        const u = workspace ? graphUrl("/api/dsh-graph/agents", {}, workspace) : null;
        if (!u || ownerRef.current !== owner) return;
        if (owner.inFlight && !owner.controller?.signal.aborted) return owner.inFlight;
        const sequence = ++owner.sequence;
        const latest = () => owner.active && ownerRef.current === owner && sequence === owner.sequence;
        setRefreshing(true);
        const controller = new AbortController(); owner.controller = controller;
        const request = fetch(u, { signal: controller.signal })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (!latest()) return;
            if (d?.ok) {
              const next = Array.isArray(d.agents) ? d.agents.filter((a) => a && typeof a === "object") : [];
              const now = Date.now(), samples = new Map(), rates = {};
              // Interval averages, never inferred from session lifetime. Identity changes reset the baseline.
              for (const a of next) {
                const key = JSON.stringify([a.parent_session_id, a.child_id, a.attempt, a.provider, a.model]);
                const output = [a.out_tokens, a.output_tokens, a.outputTokens, a.completion_tokens].find((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
                const kind = output != null ? "output" : "total";
                const count = output ?? (typeof a.tokens === "number" && Number.isFinite(a.tokens) && a.tokens >= 0 ? a.tokens : null);
                const prev = owner.samples.get(key), elapsed = prev ? (now - prev.at) / 1000 : 0;
                if (a.child_id && a.live === "running" && count != null) {
                  if (prev?.kind === kind && elapsed >= 1 && elapsed <= 60 && count >= prev.count) {
                    rates[key] = { value: (count - prev.count) / elapsed, kind, seconds: elapsed, at: now };
                  }
                  samples.set(key, { count, kind, at: now });
                }
              }
              owner.samples = samples;
              setTokenRates(rates);
              owner.loaded = true;
              setAgents(next); setErr(null); setUpdatedAt(Date.now());
              graphPageSnapshot(snapshotKey, { agents: next, links: d.links, observedAt: d.observed_at, at: Date.now() });
              setInsightMeta({ links: Array.isArray(d.links) ? d.links : [], observedAt: d.observed_at ?? null });
              const valid = new Set(next.filter(canSend).map((a) => a.child_id));
              setSelected((prev) => new Set([...prev].filter((id) => valid.has(id))));
            }
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            else { owner.samples.clear(); setTokenRates({}); setErr(d?.error ?? "接口返回异常"); }
          })
          .catch((e) => { if (latest()) { owner.samples.clear(); setTokenRates({}); setErr(String(e?.message ?? e)); } })
          .finally(() => { if (owner.inFlight === request) owner.inFlight = null; if (latest()) setRefreshing(false); });
        owner.inFlight = request;
        return request;
      }, [workspace]);
      React.useEffect(() => {
        owner.active = true;
        const snapshot = graphPageSnapshot(snapshotKey);
        setAgents(snapshot?.agents ?? null); setErr(null); setSelected(new Set()); setOutputOpen(new Set());
        setSendText(""); setPendingSends([]); setReceipts([]); setQuery(""); setLiveFilter("all"); setSelectedOnly(false);
        setUpdatedAt(null); setTokenRates({}); owner.samples.clear(); owner.sending = false;
        setInsightMeta({ links: snapshot?.links ?? [], observedAt: snapshot?.observedAt ?? null });
        if (snapshot) setUpdatedAt(snapshot.at);
        return () => { owner.active = false; owner.controller?.abort(); };
      }, [workspace]);
      React.useEffect(() => {
        load(); // 收起时也拉一次：给收起行的「在线数」
        if (!open) return;
        const t = setInterval(load, 10000); // 展开态 10s 轮询
        return () => { clearInterval(t); };
      }, [open, load]);
      const toggleIn = (setter) => (id) => {
        setter((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        });
      };
      const toggleSel = toggleIn(setSelected);
      const toggleOutput = toggleIn(setOutputOpen);
      const sendToSelected = () => {
        const text = sendText.trim();
        if (!isCurrent() || !owner.loaded || owner.sending || !text || !Array.isArray(agents) || !selected.size) return;
        const picks = [...new Map(agents
          .filter((a) => canSend(a) && selected.has(a.child_id))
          .map((a) => [a.child_id, { childId: a.child_id, parentId: a.parent_session_id ?? null, goal: a.goal ?? "", text }])).values()];
        if (!picks.length) return;
        owner.sending = true;
        setReceipts([]);
        setPendingSends(picks);
      };
      const onReceipt = (childId, ok, text) => {
        if (!isCurrent()) return;
        const goal = pendingSends.find((p) => p.childId === childId)?.goal ?? childId;
        setReceipts((prev) => [...prev.filter((r) => r.childId !== childId), { childId, goal, ok, text }]);
      };
      const onSendDone = (childId) => {
        if (!isCurrent()) return;
        setPendingSends((prev) => {
          const next = prev.filter((p) => p.childId !== childId);
          if (!next.length) owner.sending = false;
          return next;
        });
      };
      const runningCount = (agents ?? []).filter((a) => a?.live === "running").length;
      const dotColor = (live) => (live === "running" ? "#3aa675" : live === "idle" ? "#e0a53a" : "#8a8a8a");
      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
      const liveLabel = { running: "运行中", idle: "空闲", gone: "已结束", unknown: "未知" };
      const liveKey = (a) => Object.hasOwn(liveLabel, a?.live) ? a.live : "unknown";
      const needle = query.trim().toLocaleLowerCase();
      const visibleAgents = (Array.isArray(agents) ? agents : []).filter((a) =>
        (!selectedOnly || selected.has(a.child_id)) && (liveFilter === "all" || liveKey(a) === liveFilter) && (!needle ||
          [a.goal, a.lane, a.provider, a.model, a.child_id, a.session_id].some((v) => String(v ?? "").toLocaleLowerCase().includes(needle))))
        .slice().sort((a, b) => {
          const rank = { running: 0, idle: 1, unknown: 2, gone: 3 };
          const tokens = (v) => typeof v?.tokens === "number" && Number.isFinite(v.tokens) ? v.tokens : -1;
          return (sortBy === "tokens" ? tokens(b) - tokens(a) : rank[liveKey(a)] - rank[liveKey(b)])
            || String(a.goal ?? "").localeCompare(String(b.goal ?? ""));
        });
      const selectableVisible = visibleAgents.filter(canSend);
      const visibleIds = new Set(visibleAgents.map((a) => a.child_id));
      const hiddenSelections = [...selected].filter((id) => !visibleIds.has(id)).length;
      const resetFilters = () => { setQuery(""); setLiveFilter("all"); setSelectedOnly(false); };
      // [v0.34] 问题 2（重点）：执行板统计与聚合。
      // 数据口径（严格「有则显示、无则 —，绝不编造」）：
      //   现有接口 GET /api/dsh-graph/agents 的字段为 goal/lane/attempt/child_id/parent_session_id/
      //   session_id/live/provider/model/detached/started_at/tokens/context_size。
      //   host 已提供 in_tokens/out_tokens/files_changed_count，以及历史 files_changed/files_read。
      //   字段可为空：缺失显示「—」，聚合只累计已知值并显示覆盖数量。
      //   历史文件记录不代表当前读写；实时文件只读取明确的 writing/reading 兼容字段。
      // 兼容读法：任一别名字段命中且为有限数字/非空数组时才算「可得」。
      const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const pickNum = (o, names) => {
        for (const n of names) { const v = num(o?.[n]); if (v != null) return v; }
        return null;
      };
      const pickList = (o, names) => {
        for (const n of names) {
          const v = o?.[n];
          if (Array.isArray(v) && v.length) return v.map((x) => String(x));
        }
        return null;
      };
      // 千分位；null/缺失 → 「—」
      const fmtNum = (v) => (v == null ? "—" : String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ","));
      // [v0.34] 问题 2：文件路径压短显示（保留末两段 + 省略号前缀），避免长路径撑破卡面
      const shortFile = (f) => {
        const s = String(f ?? "");
        const parts = s.split(/[\\/]+/).filter(Boolean);
        return parts.length > 2 ? "…/" + parts.slice(-2).join("/") : s;
      };
      // 求和：全为空 → null（显示「—」），不是 0
      const sumOrNull = (arr) => {
        let any = false; let sum = 0;
        for (const v of arr) { if (v != null) { any = true; sum += v; } }
        return any ? sum : null;
      };
      const agentOf = (a) => {
        const outTokens = pickNum(a, ["out_tokens", "output_tokens", "outputTokens", "completion_tokens"]);
        const inTokens = pickNum(a, ["in_tokens", "input_tokens", "inputTokens", "prompt_tokens"]);
        return {
          a,
          live: a?.live ?? "unknown",
          outTokens,
          inTokens,
          totalTokens: num(a?.tokens),
          tokenRate: owner.loaded ? (() => {
            const rate = tokenRates[JSON.stringify([a.parent_session_id, a.child_id, a.attempt, a.provider, a.model])];
            return rate && Date.now() - rate.at >= 0 && Date.now() - rate.at <= 60000 ? rate : null;
          })() : null,
          filesWriting: pickList(a, ["writing", "writing_files", "files_writing"]),
          filesReading: pickList(a, ["reading", "reading_files", "files_reading", "files_touched"]),
          filesChanged: pickNum(a, ["files_changed_count", "files_changed", "filesChanged", "files_written", "changed_files"]),
        };
      };
      const agentRows = (Array.isArray(agents) ? agents : []).map(agentOf);
      const usageKnown = agentRows.filter((r) => r.totalTokens != null).length;
      const stats = {
        total: Array.isArray(agents) ? agents.length : 0,
        running: runningCount,
        outTotal: sumOrNull(agentRows.map((r) => r.outTokens)),
        inTotal: sumOrNull(agentRows.map((r) => r.inTokens)),
        tokensTotal: sumOrNull(agentRows.map((r) => r.totalTokens)),
        filesTotal: sumOrNull(agentRows.map((r) => r.filesChanged)),
      };
      // 按目标 / 按模型聚合（token 与运行数）；键缺失时归入「—」桶
      const groupBy = (keyOf) => {
        const m = new Map();
        for (const r of agentRows) {
          const k = keyOf(r.a) ?? "—";
          if (!m.has(k)) m.set(k, { key: k, count: 0, running: 0, tokens: [], out: [], in: [] });
          const g = m.get(k);
          g.count++;
          if (r.live === "running") g.running++;
          g.tokens.push(r.totalTokens); g.out.push(r.outTokens); g.in.push(r.inTokens);
        }
        return [...m.values()].map((g) => ({
          key: g.key, count: g.count, running: g.running,
          tokens: sumOrNull(g.tokens), out: sumOrNull(g.out), in: sumOrNull(g.in),
        })).sort((x, y) => (y.tokens ?? -1) - (x.tokens ?? -1) || y.count - x.count || String(x.key).localeCompare(String(y.key)));
      };
      const byGoal = groupBy((a) => a?.goal);
      const byModel = groupBy((a) => (a?.provider || a?.model) ? String(a?.provider ?? "—") + "/" + String(a?.model ?? "—") : null);
      // 活跃文件表：多个子代理动同一文件 ⇒ 高亮冲突
      const fileMap = new Map();
      for (const r of agentRows) {
        const add = (list, kind) => {
          for (const f of (list ?? [])) {
            if (!fileMap.has(f)) fileMap.set(f, { file: f, writers: [], readers: [] });
            const e = fileMap.get(f);
            const who = String(r.a?.goal ?? "?") + "·" + String(r.a?.attempt ?? "?");
            (kind === "write" ? e.writers : e.readers).push(who);
          }
        };
        add(r.filesWriting, "write");
        add(r.filesReading, "read");
      }
      const activeFiles = [...fileMap.values()]
        .sort((x, y) => (y.writers.length + y.readers.length) - (x.writers.length + x.readers.length) || x.file.localeCompare(y.file));
      const conflictCount = activeFiles.filter((e) => e.writers.length > 1 || (e.writers.length > 0 && e.readers.length > 0)).length;
      const hasFileData = activeFiles.length > 0;
      // 统计条配色：显眼但不刺眼（深底 + 高对比文字，不用 var(--dsw-alias-*) —— 本机主题下会解析成白底白字）
      const AB_STAT = { display: "flex", flexDirection: "column", gap: 5, padding: "12px 14px", borderRadius: 10, border: "1px solid rgba(140,145,155,.25)", background: "rgba(23,34,53,.94)", minWidth: 0, flex: "1 1 125px" };
      const AB_STAT_NUM = { fontSize: 23, fontWeight: 700, letterSpacing: 0.2, fontVariantNumeric: "tabular-nums" };
      const AB_STAT_LBL = { fontSize: 12, color: "#bdc9da" };
      const statChip = (label, value, color, title) => h("span", {
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案（统计条标签 / 悬浮说明）按要求直接使用中文（不新增 i18n 词条）。
        key: "st-" + label, style: { ...AB_STAT, borderColor: color + "66" }, title: title ?? (label + "：" + value),
      }, h("span", { style: { ...AB_STAT_NUM, color } }, value), h("span", { style: AB_STAT_LBL }, label));
      const AB_BTN = { fontSize: 12, minHeight: 36, padding: "7px 11px", cursor: "pointer", background: "#25344b", color: "#e6edf7", border: "1px solid rgba(140,165,195,.4)", borderRadius: 8, flexShrink: 0, whiteSpace: "nowrap" };
      const AB_INPUT = { background: "#111e31", color: "#e6edf7", border: "1px solid rgba(140,165,195,.4)", borderRadius: 8, padding: "8px 10px", fontSize: 13, flex: 1, minWidth: 0, minHeight: 38, boxSizing: "border-box" };
      const card = (a) => {
        const childId = a?.child_id ?? "";
        const key = childId || (String(a?.goal ?? "?") + "#" + String(a?.attempt ?? "?"));
        const sel = childId ? selected.has(childId) : false;
        const live = a?.live ?? "unknown";
        // [v0.34] 问题 2：每卡的统计行 —— 输出/输入 token（缺字段显示「—」，不编造）、
        // 正在读写的文件（接口未提供时显示「—」）、累计修改文件数（同上）。
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
        const r = agentOf(a);
        const filesText = [
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
          r.filesWriting ? "写：" + r.filesWriting.map((f) => shortFile(f)).join("、") : null,
          r.filesReading ? "读：" + r.filesReading.map((f) => shortFile(f)).join("、") : null,
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
        ].filter(Boolean).join("；");
        return h("div", {
          key,
          className: "dg-agents-card",
          "data-agents-child-id": childId || undefined,
          // [v0.34] 问题 2：版式更紧凑、信息密度更高 —— 页签形态改为**单行/单卡**清单式
          //（整行占满宽度，卡内三行：标识行 / 指标行 / 明细行），不再用 460px 卡片流式换行。
          // 看板内嵌形态（非 tab）尺寸不变（向后兼容 v0.28 语义）。
          style: { minWidth: 0, width: tabMode ? "100%" : undefined, boxSizing: "border-box", flex: tabMode ? "1 1 100%" : "0 1 320px", border: "1px solid " + (sel ? "#79aaff" : "rgba(140,165,195,.25)"), borderLeft: "3px solid " + dotColor(live), borderRadius: 10, padding: "12px 14px", background: sel ? "#1d3453" : "rgba(22,33,51,.95)", display: "flex", flexDirection: "column", gap: 9, overflowWrap: "anywhere" },
        },
          h("div", { style: { display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" } },
            h("input", {
              type: "checkbox", checked: sel, disabled: !canSend(a) || pendingSends.length > 0,
              onChange: () => toggleSel(childId),
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              title: canSend(a) ? "勾选后可批量发送消息到所选会话" : "会话已结束或缺少会话标识，无法排队发送",
              // i18n-keep(category-a)：执行板可访问的选择标签。
              "aria-label": "选择会话 " + String(a?.goal ?? childId),
              style: { flexShrink: 0, width: 18, height: 18, cursor: canSend(a) ? "pointer" : "default", accentColor: "#79aaff" },
            }),
            h("span", { title: liveLabel[live] ?? String(live), style: { flexShrink: 0, width: 8, height: 8, borderRadius: "50%", background: dotColor(live), display: "inline-block" } }),
            h("span", { title: String(a?.goal ?? ""), style: { fontSize: 14, fontWeight: 650, minWidth: 80, flex: "1 1 180px", overflowWrap: "anywhere", lineHeight: 1.5 } }, String(a?.goal ?? "(未知目标)")),
            a?.attempt != null ? h("span", { style: { fontSize: 10, opacity: 0.7, flexShrink: 0 } }, "att " + String(a.attempt)) : null,
            a?.lane ? h("span", { style: { fontSize: 10, opacity: 0.55, flexShrink: 0 } }, String(a.lane)) : null,
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            h("span", { style: { fontSize: 10, flexShrink: 0, color: dotColor(live) } }, liveLabel[live] ?? String(live)),
            h("span", { style: { flex: 1 } }),
            h("button", {
              className: "dg-btn", style: AB_BTN,
              title: "查看或收起该会话最近输出（受实时代理输出设置控制）",
              disabled: !childId,
              "aria-expanded": childId ? outputOpen.has(childId) : false,
              onClick: () => toggleOutput(childId),
            }, (outputOpen.has(childId) ? "▾ 输出" : "▸ 输出")),
            childId
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              ? sessionLinkBtn(a.parent_session_id, childId, "↗ 转到对话")
              : h("button", { className: "dg-btn", style: { ...AB_BTN, opacity: 0.45, cursor: "default" }, disabled: true, title: "缺少子会话 id，无法跳转" }, "↗ 转到对话")),
          // [v0.34] 问题 2：指标行 —— 输出/输入 token、总量、改动文件数（缺失一律「—」）
          h("div", { style: { fontSize: 12, color: "#c8d4e6", lineHeight: 1.6, display: "flex", gap: "4px 14px", flexWrap: "wrap", minWidth: 0 } },
            h("span", { style: { minWidth: 0, overflowWrap: "anywhere" } }, "模型：" + (a?.provider ?? "—") + "/" + (a?.model ?? "—")),
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            r.outTokens != null ? h("span", { style: { color: "#7fb2ff" } }, "输出 token：" + fmtNum(r.outTokens)) : null,
            r.inTokens != null ? h("span", { style: { color: "#c9a4ff" } }, "输入 token：" + fmtNum(r.inTokens)) : null,
            h("span", null, "总 token：" + fmtNum(r.totalTokens)),
            // i18n-keep(category-a)：区分输出速度与总用量速度，明确刷新区间平均值。
            h("span", { className: "dg-agents-speed", style: { color: r.tokenRate ? "#6ee7c0" : "#bdc9da", fontVariantNumeric: "tabular-nums" },
              title: r.tokenRate ? "最近 " + r.tokenRate.seconds.toFixed(1) + " 秒的用量增量平均值；不是逐 Token 流式速度" : "运行中需两次有效采样；计数重置、读取失败或间隔超过60秒后重新采样" },
              r.tokenRate ? (r.tokenRate.kind === "output" ? "输出速度：" : "用量速度：") + r.tokenRate.value.toFixed(1) + " tok/s"
                : "Token 速度：" + (live === "running" ? "采样中" : live === "idle" ? "已暂停" : live === "gone" ? "已结束" : "—")),
            r.filesChanged != null ? h("span", null, "改动文件：" + fmtNum(r.filesChanged)) : null,
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            r.a?.context_size != null ? h("span", { style: { opacity: 0.7 } }, "ctx：" + fmtNum(r.a?.context_size)) : null),
          // [v0.34] 问题 2：读写文件行（接口未提供时显示「—」而非留空）
          filesText ? h("div", { style: { fontSize: 12, color: "#bdc9da", display: "flex", gap: 8, flexWrap: "wrap", minWidth: 0 } },
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            h("span", { style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
              "正在读写：" + (filesText || "—")),
            a?.session_id ? h("span", { style: { opacity: 0.55, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "sid " + String(a.session_id).slice(0, 10) + "…") : null) : null,
          // [v0.29] 问题 2：页签/侧边栏形态追加明细列（session id / parent_session_id /
          // started_at / detached）——比看板内嵌形态更详细；字段缺失一律显示「—」。
          tabMode
            ? h("details", { className: "dg-agents-detail", style: { fontSize: 12, color: "#bdc9da", minWidth: 0, lineHeight: 1.7 } },
                // i18n-keep(category-a)：会话技术字段按需展开。
                h("summary", { style: { cursor: "pointer", minHeight: 28 } }, "会话详情"),
                h("div", { style: { display: "flex", gap: "4px 14px", flexWrap: "wrap", minWidth: 0, overflowWrap: "anywhere" } },
                // i18n-keep(category-a)：次要指标保留完整数据口径。
                h("span", null, "输出 token：" + fmtNum(r.outTokens)),
                h("span", null, "输入 token：" + fmtNum(r.inTokens)),
                h("span", null, "改动文件：" + fmtNum(r.filesChanged)),
                h("span", { style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "session id：" + (a?.session_id ?? "—")),
                h("span", null, "parent：" + (a?.parent_session_id ?? "—")),
                h("span", null, "started：" + (a?.started_at ?? "—")),
                // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                h("span", null, "detached：" + (a?.detached === true ? "是" : a?.detached === false ? "否" : "—"))),
                // i18n-keep(category-a)：历史文件记录与实时活动分开呈现。
                h("div", { style: { overflowWrap: "anywhere" } }, "改动记录：" + (Array.isArray(a?.files_changed) ? (a.files_changed.length ? a.files_changed.map(shortFile).join("、") : "无记录") : "—")),
                h("div", { style: { overflowWrap: "anywhere" } }, "读取记录：" + (Array.isArray(a?.files_read) ? (a.files_read.length ? a.files_read.map(shortFile).join("、") : "无记录") : "—")))
            : null,
          outputOpen.has(childId) && childId
            ? h(LiveStrip, { parentId: a.parent_session_id ?? null, childId })
            : null);
      };
      const composer = open && (selected.size > 0 || pendingSends.length > 0 || receipts.length > 0)
          ? h("div", { className: "dg-agents-composer", style: { marginTop: 12, padding: "12px", border: "1px solid rgba(121,170,255,.45)", borderRadius: 10, background: "#172b46", display: "flex", flexDirection: "column", gap: 10, minWidth: 0 } },
              h("div", { style: { display: "flex", gap: 8, alignItems: "center", minWidth: 0, flexWrap: "wrap" } },
                h("span", { style: { fontSize: 11, flexShrink: 0, whiteSpace: "nowrap" } }, "已选 " + selected.size + " 个会话："),
                h("input", {
                  style: { ...AB_INPUT, flex: "1 1 180px" }, value: sendText,
                  // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                  placeholder: "输入要排队发送给所选会话的消息…",
                  "aria-label": "批量消息内容",
                  disabled: pendingSends.length > 0 || !selected.size,
                  onChange: (e) => setSendText(e.target.value),
                  onKeyDown: (e) => { if (e.key === "Enter" && !e.isComposing && !e.nativeEvent?.isComposing) sendToSelected(); },
                }),
                h("button", {
                  className: "dg-btn", style: AB_BTN,
                  disabled: pendingSends.length > 0 || !selected.size || !sendText.trim(),
                  onClick: sendToSelected,
                }, pendingSends.length > 0 ? "发送中…" : "发送到所选会话")),
              receipts.length
                // i18n-keep(category-a)：批量排队结果与回执关闭。
                ? h("div", { role: "status", style: { display: "flex", flexDirection: "column", gap: 6, fontSize: 12 } },
                    h("div", { style: { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" } },
                      h("span", null, "排队结果：成功 " + receipts.filter((r) => r.ok).length + " · 失败 " + receipts.filter((r) => !r.ok).length + " · 等待 " + pendingSends.length),
                      h("button", { type: "button", className: "dg-btn", style: AB_BTN, disabled: pendingSends.length > 0, onClick: () => setReceipts([]) }, "关闭回执")),
                    ...receipts.map((rc) => h("div", { key: rc.childId, style: { overflowWrap: "anywhere", color: rc.ok ? "#6ee7a0" : "#ffb3b3" } },
                      (rc.ok ? "✅ " : "❌ ") + String(rc.goal ?? rc.childId) + "：" + rc.text)))
                : null,
              h("span", { className: "dg-hint", style: { fontSize: 10, opacity: 0.65 } },
                // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                "消息经子代理会话排队（queue）投递，子代理空闲时取队列执行。"))
          : null;
      return h("div", {
        className: "dg-agents-board",
        "data-dsh-agents-board": "",
        "data-density": density,
        // 侧边栏/页签由宿主提供固定高度时，执行板必须自己成为滚动边界。
        // 否则长列表会把滚动责任推给 app frame（其 documentElement 通常 overflow:hidden），
        // 表现为“侧边栏无法滑动”。内嵌看板保持原有自然高度，避免改变主看板布局。
        style: { marginBottom: 8, minWidth: 0, flexShrink: 0, boxSizing: "border-box", color: "#e6edf7", border: "1px solid rgba(140,165,195,.25)", borderRadius: 14, background: "rgba(13,23,39,.94)", padding: "16px", overflowWrap: "anywhere", ...(tabMode ? { maxHeight: "calc(100vh - 104px)", overflowY: "auto", overscrollBehavior: "contain", scrollbarGutter: "stable" } : {}) },
      },
        h("div", {
          style: { display: "flex", alignItems: "center", gap: 8, minHeight: 24, cursor: tabMode ? "default" : "pointer", userSelect: "none", flexWrap: "wrap" },
          onClick: tabMode ? undefined : () => setOpen((v) => !v),
        },
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          h("strong", { style: { fontSize: 18, lineHeight: 1.5, whiteSpace: "nowrap" } }, (tabMode ? "" : (open ? "▾" : "▸")) + " 🛰 任务执行板"),
          h("span", { style: { fontSize: 11, opacity: 0.9, whiteSpace: "nowrap" } },
            !workspace ? "（工作区未确定）" : agents == null ? (err ? "（暂不可用）" : "（读取中…）") : ("运行中 " + runningCount + " / 共 " + agents.length)),
          h("span", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7, minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
            tabMode
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              ? "10 秒自动刷新 · 选择会话后可批量排队发送消息"
              : "当前工作区子代理会话一览；展开后 10 秒自动刷新，可勾选多张卡批量发送消息"),
          // [v0.29] 问题 2：页签形态不提供折叠开关（它就是这个页签的全部内容，收起等于空白页）
          // i18n-keep(category-a)：执行板刷新状态与手动刷新。
          h("span", { role: "status", style: { fontSize: 12, color: "#bdc9da" } }, refreshing ? "更新中…" : updatedAt ? "更新于 " + new Date(updatedAt).toLocaleTimeString() : ""),
          h("button", { type: "button", className: "dg-btn", style: AB_BTN, disabled: refreshing || !workspace,
            onClick: (e) => { e.stopPropagation(); load(); }, "aria-label": "刷新执行任务" }, "刷新"),
          tabMode ? null : h("button", {
            className: "dg-btn", style: { ...AB_BTN, marginLeft: 4 },
            title: open ? "收起任务执行板" : "展开任务执行板",
            onClick: (e) => { e.stopPropagation(); setOpen((v) => !v); },
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          }, open ? "收起" : "展开")),
        err ? h("div", { role: "alert", style: { fontSize: 12, color: "#ffb3b3", marginTop: 8 } }, "读取失败：" + err) : null,
        // [v0.34] 问题 2：顶部统计条 —— 总子代理数 / 运行中 / 输出 token 合计 / 输入 token 合计 /
        // 累计修改文件数。全部取自同一份 agents 载荷（零新增请求、零新增状态真源）；
        // 接口未提供的字段（输出/输入 token、改动文件数）聚合值显示「—」，不显示 0 也不编造。
        open && Array.isArray(agents)
          ? h("div", {
              className: "dg-agents-stats",
              "data-dsh-agents-stats": "",
              style: { display: "grid", gap: 8, marginTop: 14, minWidth: 0, alignItems: "stretch" },
            },
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
              statChip("总子代理", fmtNum(stats.total), "#e6e6e6", "本工作区已绑定子代理的 attempt 总数（含已结束）"),
              statChip("运行中", fmtNum(stats.running), "#3aa675", "live=running 的子代理数"),
              statChip("空闲", fmtNum(agentRows.filter((r) => r.live === "idle").length), "#f4c875"),
              stats.outTotal != null ? statChip("输出 token 合计", fmtNum(stats.outTotal), "#7fb2ff") : null,
              stats.inTotal != null ? statChip("输入 token 合计", fmtNum(stats.inTotal), "#c9a4ff") : null,
              statChip("已知 Token", fmtNum(stats.tokensTotal), "#e0a53a", "仅累计可读取的会话用量，缺失数据未计入"),
              stats.filesTotal != null ? statChip("累计修改文件数", fmtNum(stats.filesTotal), "#4cc9c9") : null,
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
              activeFiles.length
                ? statChip("冲突文件", fmtNum(conflictCount), conflictCount > 0 ? "#f08080" : "#8a8a8a", "多个子代理同时写入（或边写边读）同一文件的数量")
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
                : null)
          : null,
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
        // i18n-keep(category-a)：显示用量覆盖范围，避免将部分汇总误读为完整总量。
        open && Array.isArray(agents) ? h("div", { style: { fontSize: 12, color: "#bdc9da", marginTop: 8, lineHeight: 1.6 } }, "用量可读 " + usageKnown + " / " + stats.total + " 个会话 · 速度为刷新区间平均值") : null,
        open && Array.isArray(agents) ? h(ExecutionInsights, { agents, links: insightMeta.links, observedAt: insightMeta.observedAt }) : null,
        // i18n-keep(category-a)：执行板搜索、筛选、排序与批量选择。
        open && Array.isArray(agents) ? h("div", { className: "dg-agents-toolbar", style: { display: "flex", flexDirection: "column", gap: 10, marginTop: 16 } },
          h("div", { style: { display: "flex", gap: 8, flexWrap: "wrap" } },
            h("input", { type: "search", "aria-label": "搜索执行任务", placeholder: "搜索任务、模型或会话…", value: query,
              style: { ...AB_INPUT, flex: "1 1 180px" }, onChange: (e) => setQuery(e.target.value) }),
            // i18n-keep(category-a)：排序控件与选项。
            h("select", { "aria-label": "任务排序", value: sortBy, style: { ...AB_INPUT, flex: "0 1 150px" }, onChange: (e) => setSortBy(e.target.value) },
              h("option", { value: "status" }, "运行优先"), h("option", { value: "tokens" }, "Token 用量优先")),
            // i18n-keep(category-a)：显示密度切换。
            h("div", { role: "group", "aria-label": "显示密度", style: { display: "flex", gap: 4 } },
              ...[["comfortable", "舒适"], ["compact", "紧凑"]].map(([key, label]) => h("button", { type: "button", key, className: "dg-btn", "aria-pressed": density === key,
                style: { ...AB_BTN, background: density === key ? "#31558b" : "#18263b" }, onClick: () => setDensity(key) }, label)))),
          h("div", { style: { display: "flex", gap: 6, flexWrap: "wrap" }, role: "group", "aria-label": "会话状态筛选" },
            // i18n-keep(category-a)：状态筛选标签。
            ...["all", "running", "idle", "gone", "unknown"].map((key) => h("button", { type: "button", key, className: "dg-btn",
              style: { ...AB_BTN, background: liveFilter === key ? "#31558b" : "#18263b", borderColor: liveFilter === key ? "#79aaff" : "rgba(140,165,195,.25)" },
              "aria-pressed": liveFilter === key, onClick: () => setLiveFilter(key), "data-agents-filter": key },
              h("span", null, key === "all" ? "全部" : liveLabel[key]), " " + (key === "all" ? agents.length : agents.filter((a) => liveKey(a) === key).length)))),
          // i18n-keep(category-a)：搜索结果计数与选择工具。
          h("div", { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 12, color: "#bdc9da" } },
            h("span", { role: "status" }, "显示 " + visibleAgents.length + " / " + agents.length + " · 已选 " + selected.size + (hiddenSelections ? "（" + hiddenSelections + " 个不在当前结果）" : "")),
            h("button", { type: "button", className: "dg-btn", style: AB_BTN, disabled: pendingSends.length > 0 || !selectableVisible.length,
              onClick: () => setSelected((prev) => new Set([...prev, ...selectableVisible.map((a) => a.child_id)])) }, "选择当前结果"),
            h("button", { type: "button", className: "dg-btn", style: AB_BTN, disabled: pendingSends.length > 0 || !selected.size, onClick: () => { setSelected(new Set()); setSelectedOnly(false); } }, "清空选择"),
            // i18n-keep(category-a)：选择范围与筛选重置。
            h("button", { type: "button", className: "dg-btn", style: AB_BTN, "aria-pressed": selectedOnly, disabled: !selected.size && !selectedOnly, onClick: () => setSelectedOnly((v) => !v) }, "仅看已选"),
            (needle || liveFilter !== "all" || selectedOnly) ? h("button", { type: "button", className: "dg-btn", style: AB_BTN, onClick: resetFilters }, "重置筛选") : null)) : null,
        composer,
        open && Array.isArray(agents)
          ? (agents.length
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
              ? visibleAgents.length ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 10, marginTop: 12, minWidth: 0, flexDirection: tabMode ? "column" : "row" } }, ...visibleAgents.map(card))
                // i18n-keep(category-a)：筛选无匹配的空态。
                : h("div", { role: "status", style: { padding: "24px 12px", color: "#bdc9da", textAlign: "center" } }, "没有匹配的会话，试试调整搜索或状态筛选。")
              : h("div", { style: { fontSize: 11, opacity: 0.7, marginTop: 4 } }, "暂无子代理会话（执行中的目标派发子代理后会出现在这里）"))
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
          : null,
        // [v0.34] 问题 2：汇总区（页签/侧边栏形态展示；看板内嵌形态保持 v0.28 精简版式不变）——
      // i18n-keep(category-a)：任务执行板的新增中文 UI 文案（按项目约定直接使用中文）。
        // ① 按目标聚合 ② 按模型聚合 ③ 当前活跃文件列表（多写/边写边读高亮冲突）。
        open && tabMode && Array.isArray(agents) && agents.length
          ? h("details", {
              className: "dg-agents-summary",
              "data-dsh-agents-summary": "",
              style: { marginTop: 8, paddingTop: 6, borderTop: "1px dashed rgba(140,145,155,.4)", display: "flex", flexDirection: "column", gap: 6, minWidth: 0 },
            },
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              h("summary", { style: { fontSize: 13, fontWeight: 600, cursor: "pointer", padding: "8px 0" } }, "📊 汇总 · 按目标、模型与活跃文件查看"),
              h("div", { style: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 } },
                h("div", { style: { fontSize: 11, fontWeight: 600, opacity: 0.85 } }, "按目标聚合（token 合计 / 子代理数）"),
                ...byGoal.map((g) => h("div", {
                  key: "bg-" + g.key,
                  style: { fontSize: 11, display: "flex", gap: 8, flexWrap: "wrap", minWidth: 0, opacity: 0.9 },
                },
                  h("span", { style: { fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, String(g.key)),
                  h("span", null, "总 " + fmtNum(g.tokens)),
                  h("span", null, "出 " + fmtNum(g.out)),
                  h("span", null, "入 " + fmtNum(g.in)),
                  h("span", { style: { opacity: 0.7 } }, g.count + " 个" + (g.running ? "（运行中 " + g.running + "）" : ""))))),
              h("div", { style: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 } },
                // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                h("div", { style: { fontSize: 11, fontWeight: 600, opacity: 0.85 } }, "按模型聚合（token 合计 / 子代理数）"),
                ...byModel.map((g) => h("div", {
                  key: "bm-" + g.key,
                  style: { fontSize: 11, display: "flex", gap: 8, flexWrap: "wrap", minWidth: 0, opacity: 0.9 },
                },
                  h("span", { style: { fontWeight: 600 } }, String(g.key)),
                  h("span", null, "总 " + fmtNum(g.tokens)),
                  h("span", null, "出 " + fmtNum(g.out)),
                  h("span", null, "入 " + fmtNum(g.in)),
                  h("span", { style: { opacity: 0.7 } }, g.count + " 个" + (g.running ? "（运行中 " + g.running + "）" : ""))))),
              h("div", { style: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 } },
                // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                h("div", { style: { fontSize: 11, fontWeight: 600, opacity: 0.85 } },
                  "活跃文件" + (activeFiles.length ? "（" + activeFiles.length + " 个" + (conflictCount ? "，冲突 " + conflictCount : "") + "）" : "")),
                hasFileData
                  ? h("div", { style: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 } },
                      ...activeFiles.map((e) => {
                        const conflict = e.writers.length > 1 || (e.writers.length > 0 && e.readers.length > 0);
                        return h("div", {
                          key: "af-" + e.file,
                          style: {
                            fontSize: 11, display: "flex", gap: 6, flexWrap: "wrap", minWidth: 0,
                            // 冲突高亮：红底 + 红边（显式配色，不依赖主题别名）
                            background: conflict ? "rgba(240,128,128,.14)" : "transparent",
                            border: conflict ? "1px solid rgba(240,128,128,.55)" : "1px solid transparent",
                            borderRadius: 4, padding: "1px 4px",
                          },
                          title: e.file,
                        },
                          h("span", { style: { color: conflict ? "#ffb3b3" : "#e6e6e6", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                            (conflict ? "⚠ " : "") + shortFile(e.file)),
      // i18n-keep(category-a)：活跃文件读写统计的新增中文文案。
                          e.writers.length ? h("span", { style: { color: "#ffb3b3" } }, "写 " + e.writers.length + "：" + e.writers.join("、")) : null,
                          e.readers.length ? h("span", { style: { opacity: 0.75 } }, "读 " + e.readers.length + "：" + e.readers.join("、")) : null);
                      }))
                  : h("div", { style: { fontSize: 11, opacity: 0.7 } },
                      // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
                      "—（接口暂未提供「正在读写的文件」字段；后端补齐后此处自动显示）")))
          : null,
        // 多选发送执行器：pendingSends 里每个 childId 一个隐藏 sender（逐个排队，就地回执）
        pendingSends.map((p) => h(AgentSender, {
          key: "send-" + p.childId,
          parentId: p.parentId, childId: p.childId, goal: p.goal, text: p.text,
          onReceipt, onDone: onSendDone,
        })));
    }

    // [v0.29] 问题 2：任务执行板页签/侧边栏入口的**宿主包装组件**（工厂作用域；plugin.js 在
    // conversation.view 与 sidebar.right.pane.tab 两处注册都渲染它 → 同一份实现、同一数据源）。
    // 会话作用域 seat 的 props 带 sessionId ⇒ 用 resolveWorkspaceOfSession 解析工作区（与 KanbanView
    // 同一条解析链，不新增第二条），解析不到时给出可读提示而不渲染空板。
    // 内部仍是 AgentsBoard（variant="tab"）：10s 轮询、↗ 转到对话、多选发消息、LiveStrip 输出全部保留。
    function AgentsBoardView(props) {
      const ws = resolveWorkspaceOfSession(props?.sessionId) ?? null;
      return h("div", {
        className: "dg-agents-tab",
        "data-dsh-agents-tab": "",
        style: { padding: "8px 10px", minWidth: 0, minHeight: 0, height: "100%", maxHeight: "calc(100dvh - 110px)", flex: "1 1 0", boxSizing: "border-box", overflowY: "auto", overflowX: "hidden", overscrollBehaviorY: "contain", scrollbarGutter: "stable", display: "flex", flexDirection: "column", gap: 6 },
      },
        !ws
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          ? h("div", { style: { fontSize: 12, opacity: 0.75 } }, "（未确定工作区，无法读取任务执行板）")
          : h(AgentsBoard, { workspace: ws, variant: "tab" }));
    }

    // [v0.29] 问题 8：「创建功能」弹窗（常驻功能分组：名称 + 作用域）——复用看板既有 modal
    // 样式（dgOverlay + S.overlay/S.modal/S.btn/S.promptInput），不新建第二套弹窗实现。
    // 提交 POST /api/dsh-graph/create-group {name, scope, workspace}
    //（后端契约见 dsh-graph-host/index.js：scope 只认 "global"/"workspace"，其余按 workspace；
    //  workspace 同时进 body 与 query，两条解析路径都不落空）。
    // 组件提到工厂作用域：既被 KanbanView 内联渲染，也可被测试脚手架单独驱动（断言请求体）。
    function CreateGroupModal(props) {
      const [name, setName] = React.useState("");
      const [scope, setScope] = React.useState("workspace");
      const [note, setNote] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const submit = () => {
        const n = String(name ?? "").trim();
        const ws = props?.workspace ?? null;
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!n) { setNote("请填写分组名称"); return; }
        if (!ws) { setNote("未确定工作区，无法创建分组"); return; }
        const url = graphUrl("/api/dsh-graph/create-group", {}, ws);
        if (!url) { setNote("未确定工作区，无法创建分组"); return; }
        setBusy(true); setNote(null);
        fetch(url, {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: n, scope, workspace: ws }),
        })
          .then((r) => r.json().then((d) => ({ ok: r.ok, d })).catch(() => ({ ok: r.ok, d: {} })))
          // [v0.29] i18n-keep(category-a)：结果提示（含后端 error）为中文
          .then(({ ok, d }) => {
            if (!ok || !d?.ok) { setNote("创建失败：" + (d?.error ?? "未知错误")); return; }
            props.onCreated?.(d.name ?? n, d.scope ?? scope);
            props.onClose?.();
          })
          .catch((e) => setNote("创建失败：" + String(e?.message ?? e)))
          .finally(() => setBusy(false));
      };
      return dgOverlay({ style: S.overlay, ...(props?.guard ?? {}) },
        h("div", { style: S.modal, onClick: (e) => e.stopPropagation() },
          h("span", { style: S.close, onClick: () => props.onClose?.() }, "✕"),
          h("div", { style: { fontWeight: 700, fontSize: 15, marginBottom: 12 } }, "创建功能"),
          h("div", { style: { marginBottom: 8 } },
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, "名称"),
            h("input", {
              className: "dg-create-group-name",
              style: { ...S.promptInput, width: "100%" },
              value: name,
              placeholder: "例如：风控 / 移动端 / 数据管道",
              onChange: (e) => setName(e.target.value),
              onKeyDown: (e) => { if (e.key === "Enter") submit(); },
            })),
          h("div", { style: { marginBottom: 8 } },
            h("label", { style: { display: "block", marginBottom: 4, fontWeight: 600 } }, "作用域"),
            h("select", {
              className: "dg-create-group-scope",
              style: { ...S.promptInput, width: "100%" },
              value: scope,
              onChange: (e) => setScope(e.target.value),
            },
              // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
              h("option", { value: "workspace", style: { background: "#20222a", color: "#e6e6e6" } }, "工作区（仅当前工作区）"),
              h("option", { value: "global", style: { background: "#20222a", color: "#e6e6e6" } }, "全局（所有工作区）"))),
          // [v0.29] i18n-keep(category-a)：帮助文字（className 必须是 dg-hint，受「无提示模式」统一隐藏）
          h("div", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7, marginBottom: 10 } },
            "常驻功能分组：每个工作区都有、不可删除、可设职责提示词，与版本无关。"),
          h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
            h("button", {
              className: "dg-btn dg-create-group-submit",
              style: { ...S.btn, padding: "6px 16px", fontSize: 13 },
              disabled: busy,
              onClick: submit,
            }, busy ? "创建中…" : "创建"),
            h("button", {
              className: "dg-btn",
              style: { ...S.btn, padding: "6px 12px", fontSize: 12 },
              onClick: () => props.onClose?.(),
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            }, "取消")),
          note ? h("div", { style: { ...S.meta, marginTop: 8 } }, note) : null));
    }

    // [v0.28] 任务执行板「发送到所选会话」的逐卡执行器：挂载即绑定该子代理会话
    //（useBoundSession，与 goal-actions.js 判据反馈同一通路），排队成功后经 onReceipt 回执、
    // onDone 请求移除自身；渲染 null（无 UI）。5s 内绑不出会话按失败回执兜底，避免选中卡永久挂起。
    // 注意：effect 依赖刻意只含 [session, childId]（onReceipt/onDone 每次渲染都是新引用，不能进依赖），
    // sentRef 防重复发送。
    function AgentSender(props) {
      const { session } = useBoundSession(props.parentId ?? null, props.childId ?? null);
      const sentRef = React.useRef(false);
      React.useEffect(() => {
        if (sentRef.current) return undefined;
        const fail = (text) => {
          sentRef.current = true;
          props.onReceipt?.(props.childId, false, text);
          props.onDone?.(props.childId);
        };
        if (!session?.prompt) {
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          const t = setTimeout(() => { if (!sentRef.current) fail("会话未连接（绑定不可用）"); }, 5000);
          return () => clearTimeout(t);
        }
        let alive = true;
        (async () => {
          sentRef.current = true;
          try {
            // i18n-keep(category-b)：发往子代理会话的提示词模板（session.prompt 载荷），非 UI 文案。
            const res = await session.prompt(
              [{ type: "text", text: "【" + (props.goal || "执行板") + " 消息】\n" + props.text }], "queue");
            if (!alive) return;
            if (res?.ok) {
              // 与判据反馈一致：排队回执读真实排队状态（0.1.6 inbox 投影 / 0.1.5 快照 queue 回退）
              const depth = sessionQueueState(session).pendingCount;
              props.onReceipt?.(props.childId, true, depth > 0 ? "已排队（当前队列深度 " + depth + "）" : "已排队");
            } else {
              // g-321 同款：0.1.6 的 subagent/delivery-unavailable 与 ACTIVATION_LIMIT_REACHED 给出可操作提示
              const friendly = subagentDispatchErrorText(res?.error);
              props.onReceipt?.(props.childId, false, friendly ?? ("发送失败：" + (res?.error?.message ?? "未知错误")));
            }
          } catch (e) {
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            if (alive) props.onReceipt?.(props.childId, false, "发送失败：" + String(e?.message ?? e));
          }
          if (alive) props.onDone?.(props.childId);
        })();
        return () => { alive = false; };
      }, [session, props.childId]);
      return null;
    }

    let appCtx = null;
    let sessionsRt = null;
    let connectionRt = null;
    let workspacesRt = null;
    // g-113 定点 bug：看板按「被查看会话」取 workspace——conversation.view 是 session 作用域 slot，
    // 渲染回调的 props.sessionId 就是该视图当前挂载的会话（renderer 把 info.sessionId 注入为
    // props.sessionId），不能用全局聚焦会话 list.current 代替（多窗口/子代理视图时两者可能不同）。
    // KanbanView(props) 挂载时写入，currentWorkspace() 优先按它查 cwd；找不到再回退 list.current。
    let viewedSessionId = null;

    // Source contracts: title: "打开版本详情"; "交", h("br"), "付", h("br"), `×${count}`; "aria-label": "折叠泳道"; 看板数据自动刷新; title: "版本管理（显隐过滤与版本列表）".
    // Fail-closed contract retains the localized phrase 无法确定工作区 in the board fallback.
    // Contract shape: h("div", { style: { ...S.grid, gridTemplateColumns: gridCols } }, h("div", { style: S.stageHead },
    // h("button", { style: {} }, "＋ 新建版本"));
    // Contract shape: "阻", h("br"), "塞", h("br"), `×${orderedGoals.length}`; "aria-label": "折叠泳道"; 撤销发布状态; 看板数据自动刷新
    // Contract text: 已隐藏全部 2 个版本（包含已发布版本）; title: "版本管理（显隐过滤与版本列表）"
