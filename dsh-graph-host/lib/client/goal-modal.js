    // g-150：handoff 组件（显示当前有效 handoff + 登记新 handoff）
    function HandoffBox(props) {
      const { goalId, handoff, attempts, onRefresh } = props;
      const [showForm, setShowForm] = React.useState(false);
      const [form, setForm] = React.useState({ source_attempts: "", failures: "", constraints: "", baseline: "", verification: "" });
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      const doRecord = async () => {
        const src = form.source_attempts.split(",").map((s) => s.trim()).filter(Boolean);
        if (!src.length) { setNote(dgT("handoff.sourceRequired")); return; }
        if (!form.failures.trim() || !form.constraints.trim() || !form.baseline.trim() || !form.verification.trim()) {
          setNote(dgT("handoff.allRequired")); return;
        }
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/record-handoff"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, ...form, source_attempts: src }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("handoff.success"));
            setShowForm(false);
            setForm({ source_attempts: "", failures: "", constraints: "", baseline: "", verification: "" });
            onRefresh?.();
          } else {
            setNote(dgT("handoff.registerFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const hasHf = handoff && handoff.failures;
      const attOptions = (attempts ?? []).map((a) => a.id);

      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          h("div", { style: S.modalH },
            dgT("handoff.title"),
            hasHf ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4, fontWeight: 400 } },
              dgT("handoff.rev", { revision: handoff.revision, sources: (handoff.source_attempts ?? []).join(", ") })) : null),
          h("button", {
            style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
            onClick: () => { setShowForm(!showForm); setNote(null); },
          }, showForm ? dgT("common.cancel") : hasHf ? dgT("handoff.update") : dgT("handoff.register"))),
        // 显示当前 handoff
        hasHf
          ? h("div", { style: { marginTop: 6, display: "flex", flexDirection: "column", gap: 4, fontSize: 12 } },
              h("div", { style: { opacity: 0.65, fontSize: 11 } },
                dgT("handoff.confirmedBy", { by: handoff.confirmed_by, at: handoff.confirmed_at })),
              h("div", null,
                h("strong", null, dgT("handoff.failures")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.failures)),
              h("div", null,
                h("strong", null, dgT("handoff.constraints")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.constraints)),
              h("div", null,
                h("strong", null, dgT("handoff.baseline")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.baseline)),
              h("div", null,
                h("strong", null, dgT("handoff.verification")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.verification)))
          : h("div", { style: { ...S.meta, fontSize: 12, opacity: 0.6, marginTop: 4 } }, dgT("handoff.noHandoff")),
        // 登记表单
        showForm
          ? h("div", { style: { marginTop: 8, display: "flex", flexDirection: "column", gap: 6, padding: "8px 10px", borderRadius: 6, background: "rgba(128,128,128,.08)" } },
              h("div", { style: { fontSize: 11, opacity: 0.7 } }, hasHf ? dgT("handoff.updateHint") : dgT("handoff.registerHint")),
              h("div", null,
                h("label", { style: { fontSize: 11, opacity: 0.8 } }, dgT("handoff.sourceAttempts")),
                attOptions.length
                  ? h("div", { style: { display: "flex", gap: 4, flexWrap: "wrap", marginTop: 2 } },
                      ...attOptions.map((a) =>
                        h("button", {
                          key: a, style: { ...S.btn, fontSize: 11, padding: "1px 6px",
                            background: form.source_attempts.includes(a) ? "rgba(76,141,255,.25)" : undefined },
                          className: "dg-btn",
                          onClick: () => {
                            const cur = form.source_attempts.split(",").map((s) => s.trim()).filter(Boolean);
                            const next = cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a];
                            setForm({ ...form, source_attempts: next.join(", ") });
                          },
                        }, a)))
                  : null,
                h("input", {
                  style: { ...S.promptInput, fontSize: 12, marginTop: 2 }, value: form.source_attempts,
                  onChange: (e) => setForm({ ...form, source_attempts: e.target.value }),
                  placeholder: "att-001, att-002",
                })),
              ...[
                ["failures", "handoff.failures"],
                ["constraints", "handoff.constraints"],
                ["baseline", "handoff.baseline"],
                ["verification", "handoff.verification"],
              ].map(([key, tkey]) =>
                h("div", { key },
                  h("label", { style: { fontSize: 11, opacity: 0.8 } }, dgT(tkey)),
                  h("textarea", {
                    style: { ...S.promptInput, flex: "0 0 auto", minHeight: 36, maxHeight: 240, resize: "vertical", fontFamily: "inherit", fontSize: 12, marginTop: 2, width: "100%", boxSizing: "border-box" },
                    value: form[key],
                    onChange: (e) => setForm({ ...form, [key]: e.target.value }),
                    placeholder: dgT(tkey),
                  }))),
              h("button", {
                style: { ...S.btn, fontSize: 12, alignSelf: "flex-start" }, className: "dg-btn",
                disabled: loading, onClick: doRecord,
              }, dgT("handoff.registerBtn")))
          : null,
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-150：最近指令组件（显示 + 编辑）
    function DirectiveBox(props) {
      const { goalId, directive, onRefresh } = props;
      const [editing, setEditing] = React.useState(false);
      const [text, setText] = React.useState(directive ?? "");
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      // 同步外部 directive 变化
      React.useEffect(() => { setText(directive ?? ""); }, [directive]);

      const doSave = async () => {
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-directive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, directive: text }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("directive.success"));
            setEditing(false);
            onRefresh?.();
          } else {
            setNote(dgT("directive.updateFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const doClear = async () => {
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-directive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, directive: "" }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("directive.clearSuccess"));
            setText("");
            setEditing(false);
            onRefresh?.();
          } else {
            setNote(dgT("directive.clearFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const hasContent = (directive ?? "").trim().length > 0;

      return h("div", { style: S.modalSection },
        h("div", { style: S.modalH },
          dgT("directive.title"),
          h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 6, fontWeight: 400 } },
            dgT("directive.hint"))),
        editing
          ? h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
              h("textarea", {
                style: { ...S.promptInput, flex: "0 0 auto", minHeight: 60, maxHeight: 240, resize: "vertical", fontFamily: "inherit", fontSize: 12, width: "100%", boxSizing: "border-box" },
                value: text,
                onChange: (e) => setText(e.target.value),
                placeholder: dgT("directive.placeholder"),
              }),
              h("div", { style: { display: "flex", gap: 6 } },
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: doSave,
                }, dgT("directive.save")),
                text.trim()
                  ? h("button", {
                      style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                      disabled: loading, onClick: doClear,
                    }, dgT("directive.clear"))
                  : null,
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: () => { setEditing(false); setText(directive ?? ""); setNote(null); },
                }, dgT("common.cancel"))))
          : h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
              hasContent
                ? h("div", { style: { ...S.meta, whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.5, padding: "4px 0" } }, directive)
                : h("div", { style: { ...S.meta, fontSize: 12, opacity: 0.6 } }, dgT("directive.noContent")),
              h("button", {
                style: { ...S.btn, fontSize: 11, alignSelf: "flex-start" }, className: "dg-btn",
                onClick: () => { setEditing(true); setText(directive ?? ""); setNote(null); },
              }, hasContent ? dgT("directive.editBtn") : dgT("directive.setBtn"))),
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-260：目标描述组件（只读态↔编辑态切换，就地 markdown 编辑）
    function DescriptionBox(props) {
      const { goalId, description, onRefresh, extra } = props;
      const [editing, setEditing] = React.useState(false);
      const [text, setText] = React.useState(description ?? "");
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);
      // g-270：只读态展示模式——markdown 渲染 / 原文
      const [viewMode, setViewMode] = React.useState("markdown");

      React.useEffect(() => { setText(description ?? ""); }, [description]);

      const doSave = async () => {
        setLoading(true);
        setNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-description"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, description: text }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("description.saved"));
            setEditing(false);
            onRefresh?.();
          } else {
            setNote(dgT("description.saveFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("description.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const doCancel = () => {
        setEditing(false);
        setText(description ?? "");
        setNote(null);
      };
      const hasContent = (description ?? "").trim().length > 0;

      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          h("div", { style: S.modalH }, dgT("section.description")),
          !editing
            ? h("button", {
                style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
                title: dgT("description.editInPlace"),
                onClick: () => { setEditing(true); setText(description ?? ""); setNote(null); },
              }, hasContent ? dgT("description.edit") : dgT("description.editEmpty"))
            : null,
          h("div", { style: { flex: 1 } }),
          !editing && hasContent
            ? h(MarkdownViewToggle, { viewMode, onChange: setViewMode })
            : null),
        editing
          ? h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
              h("textarea", {
                style: { ...S.promptInput, flex: "0 0 auto", minHeight: 80, maxHeight: 320, resize: "vertical", fontFamily: "inherit", fontSize: 12, width: "100%", boxSizing: "border-box" },
                value: text,
                onChange: (e) => setText(e.target.value),
                placeholder: dgT("description.placeholder"),
                autoFocus: true,
              }),
              h("div", { style: { display: "flex", gap: 6 } },
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: doSave,
                }, loading ? dgT("common.saving") : dgT("description.save")),
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: doCancel,
                }, dgT("common.cancel"))))
          : h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
              hasContent
                ? h(GoalMarkdown, { text: description, viewMode })
                : h("div", { style: { ...S.meta, fontSize: 12, opacity: 0.6 } }, dgT("description.empty"))),
        extra ?? null,
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-150：评论组件（历史查看 + 追加）
    function CommentsBox(props) {
      const { goalId, comments, onRefresh } = props;
      const [expanded, setExpanded] = React.useState(false);
      const [showAdd, setShowAdd] = React.useState(false);
      const [text, setText] = React.useState("");
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      const doAdd = async () => {
        const t = text.trim();
        if (!t) return;
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/add-comment"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, text: t }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("comments.success"));
            setText("");
            setShowAdd(false);
            onRefresh?.();
          } else {
            setNote(dgT("comments.addFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const count = comments.length;

      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          h("div", { style: S.modalH },
            dgT("comments.title"),
            count > 0 ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4, fontWeight: 400 } }, dgT("comments.count", { count })) : null),
          count > 0
            ? h("button", {
                style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn dg-chevron",
                onClick: () => setExpanded(!expanded),
              }, expanded ? "▲" : "▼")
            : null,
          h("button", {
            style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
            onClick: () => { setShowAdd(!showAdd); setNote(null); },
          }, showAdd ? dgT("common.cancel") : dgT("comments.add"))),
        // 评论历史（可展开/收起）
        expanded && count > 0
          ? h("div", { style: { marginTop: 6, maxHeight: 240, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 } },
              comments.map((c, i) =>
                h("div", { key: i, style: { padding: "6px 8px", borderRadius: 4, background: "rgba(128,128,128,.08)", fontSize: 12 } },
                  h("div", { style: { fontSize: 11, opacity: 0.65, marginBottom: 2 } }, `${c.ts} ｜ ${c.author}`),
                  h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4 } }, c.text))))
          : null,
        // 添加评论输入
        showAdd
          ? h("div", { style: { marginTop: 6, display: "flex", flexDirection: "column", gap: 4 } },
              h("textarea", {
                style: { ...S.promptInput, minHeight: 50, resize: "vertical", fontFamily: "inherit", fontSize: 12 },
                value: text,
                onChange: (e) => setText(e.target.value),
                placeholder: dgT("comments.placeholder"),
              }),
              h("button", {
                style: { ...S.btn, fontSize: 12, alignSelf: "flex-start" }, className: "dg-btn",
                disabled: loading || !text.trim(), onClick: doAdd,
              }, dgT("comments.publish")))
          : null,
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-187 & g-277：目标弹窗副标题行紧凑标签编辑器，所有变更通过 host 持久化到 goal.md。
    function GoalTagsEditor(props) {
      const [tags, setTags] = React.useState(Array.isArray(props.tags) ? props.tags : []);
      const [showAdd, setShowAdd] = React.useState(false);
      const [text, setText] = React.useState("");
      const [note, setNote] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      React.useEffect(() => { setTags(Array.isArray(props.tags) ? props.tags : []); }, [props.tags]);
      const save = async (next) => {
        if (saving) return;
        const clean = [...new Set(next.map((x) => String(x).trim().replace(/^#/, "")))].filter(Boolean);
        setSaving(true); setNote(null);
        try {
          // 如果常规 CAS 冲突（比如弹窗刚打开时状态还未同步），如果当前只有本地这一个客户端在操作，允许重试覆盖
          let r = await fetch(graphUrl("/api/dsh-graph/set-goal-tags"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.goalId, tags: clean, base_tags: tags }),
          });
          let data = await r.json();
          if (r.status === 409) {
            // CAS 冲突时自动带当前最新 base 再次更新或带 force 写入
            r = await fetch(graphUrl("/api/dsh-graph/set-goal-tags"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ goal: props.goalId, tags: clean, force: true }),
            });
            data = await r.json();
          }
          if (!r.ok) throw new Error(data.error || dgT("tags.saveFail"));
          const saved = Array.isArray(data.new_tags) ? data.new_tags : clean;
          setTags(saved);
          props.onChange?.(saved);
        } catch (e) {
          const errMsg = String(e?.message ?? e);
          setNote(errMsg);
          if (typeof showToast === "function") showToast(dgT("tags.saveFail") + ": " + errMsg);
        }
        finally { setSaving(false); }
      };
      const add = () => {
        const value = text.trim();
        if (!value) {
          setShowAdd(false);
          return;
        }
        const newItems = value.split(/[,，\s]+/).map((x) => x.replace(/^#/, "").trim()).filter(Boolean);
        if (newItems.length) {
          save([...tags, ...newItems]);
        }
        setText("");
        setShowAdd(false);
      };
      const removeTag = (tagToRemove) => {
        if (saving) return;
        save(tags.filter((x) => x !== tagToRemove));
      };

      return h("span", { className: "dg-tag-chips-wrap" },
        tags.map((tag) =>
          h("span", {
            key: tag,
            className: "dg-tag-chip",
            tabIndex: 0,
            title: "#" + tag,
            onKeyDown: (e) => {
              if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                removeTag(tag);
              }
            },
          },
            h("span", { className: "dg-tag-text" }, "#" + tag),
            h("button", {
              className: "dg-tag-del",
              title: dgT("tags.removeTooltip"),
              "aria-label": dgT("tags.removeTagNamed", { tag }),
              disabled: saving,
              onClick: (e) => {
                e.stopPropagation();
                removeTag(tag);
              },
            }, "×")
          )
        ),
        showAdd
          ? h("input", {
              className: "dg-tag-input",
              autoFocus: true,
              value: text,
              placeholder: dgT("tags.inputPlaceholderCompact"),
              onChange: (e) => setText(e.target.value),
              onKeyDown: (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setShowAdd(false);
                  setText("");
                }
              },
              onBlur: () => {
                if (text.trim()) {
                  add();
                } else {
                  setShowAdd(false);
                }
              },
            })
          : h("button", {
              className: "dg-tag-add-btn",
              title: dgT("tags.addTooltip"),
              onClick: (e) => {
                e.stopPropagation();
                setShowAdd(true);
                setNote(null);
              },
            }, dgT("tags.addCompact")),
        note ? h("span", { style: { color: "var(--dsw-alias-state-error-primary, #e57373)", fontSize: 11, marginLeft: 2 }, title: note }, "⚠️") : null
      );
    }

    // g-272 att-002：服务端 worktree reason 为稳定枚举（core/worktree.ts），客户端按枚举 dgT 双语映射；
    // 非枚举值（如 git 原始错误、旧版服务端中文残留）原样透传兜底。
    const WORKTREE_REASON_ENUMS = ["path_not_canonical_name", "branch_not_canonical_name", "path_branch_mismatch",
      "outside_canonical_worktrees", "reuse_suspected", "snapshot_drift", "missing_attempt_evidence",
      "not_delivered", "attempt_active", "worktree_dirty", "not_merged", "externally_removed", "user_cleaned",
      "confirm_required", "unknown_candidate", "protected", "git_unavailable", "git_worktree_list_unavailable",
      "live_record_drift", "realpath_unavailable", "realpath_escape", "state_changed"];
    function formatWorktreeReason(reason) {
      if (!reason) return dgT("worktree.defaultReason");
      if (WORKTREE_REASON_ENUMS.includes(reason)) return dgT("worktree.reason." + reason);
      return reason;
    }

    // g-197：展示 delivered 目标已识别的清理候选与显式清理操作
    function WorktreeCandidates(props) {
      const [items, setItems] = React.useState([]);
      const [note, setNote] = React.useState(null);
      const [cleaning, setCleaning] = React.useState(false);
      const cleaningRef = React.useRef(false);
      const ownerRef = React.useRef(null);
      if (!ownerRef.current || ownerRef.current.goal !== props.goalId) ownerRef.current = { goal: props.goalId, active: true, reading: 0 };
      const owner = ownerRef.current;
      const isCurrent = () => ownerRef.current === owner && owner.active;
      const load = React.useCallback(() => {
        const sequence = ++owner.reading;
        return fetch(graphUrl("/api/dsh-graph/worktrees", { goal: props.goalId }))
          .then((r) => r.json())
          .then((x) => { if (isCurrent() && owner.reading === sequence) setItems(Array.isArray(x.worktrees) ? x.worktrees : []); })
          .catch((e) => { if (isCurrent() && owner.reading === sequence) setNote(String(e)); });
      },
      [props.goalId]);
      React.useEffect(() => { owner.active = true; setItems([]); setNote(null); load(); return () => { owner.active = false; }; }, [load]);
      const clean = async (id) => {
        if (cleaningRef.current) return;
        if (!window.confirm(dgT("worktree.confirmDelete"))) return;
        cleaningRef.current = true; setCleaning(true);
        setNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/worktrees/clean"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id, confirm: true }),
          });
          const x = await r.json();
          if (!isCurrent()) return;
          if (!r.ok || x.ok === false) setNote(x.reason ? formatWorktreeReason(x.reason) : (x.error || dgT("worktree.cleanFail")));
          else { setNote(dgT("worktree.cleaned")); load(); }
        } catch (error) {
          if (isCurrent()) setNote(dgT("worktree.cleanFail") + ": " + String(error?.message ?? error));
        } finally {
          cleaningRef.current = false; if (isCurrent()) setCleaning(false);
        }
      };
      if (!items.length && !note) return null;
      return h("div", { style: S.modalSection },
        h("div", { style: S.modalH }, dgT("worktree.title")),
        items.map((x) =>
          h("div", { key: x.id, style: { ...S.subCard, marginTop: 4 } },
            h("div", null, `${x.status === "candidate" ? "✅" : "🔒"} ${x.path}`),
            h("div", { style: S.meta }, `${x.branch || "(detached)"} · ${x.head || "unknown"} · ${formatWorktreeReason(x.reason)}`),
            x.status === "candidate"
              ? h("button", { className: "dg-btn", style: S.btnPrimary, disabled: cleaning, onClick: () => clean(x.id) }, dgT("worktree.confirmClean"))
              : null,
          ),
        ),
        note ? h("div", { style: S.meta }, note) : null,
      );
    }

    // g-189：只展示服务端按 canonical workspace 只读发现的 worktree；不自行执行 git。
    // g-276：作为独立 tab 展示，默认全量展开，无需折叠按钮。
    function AttemptWorktrees(props) {
      const attempts = props.attempts ?? [];
      const discovery = props.worktrees ?? { status: "unavailable", items: {} };
      if (!attempts.length) {
        return h("div", { key: "worktrees", style: S.modalSection },
          h("div", { style: S.modalH }, dgT("worktree.attemptTitle")),
          h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("worktree.noAttempts")));
      }
      const copyButton = (item) => item ? h("button", { className: "dg-btn", style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, title: dgT("worktree.copyPathTooltip"), onClick: async () => { if (await copyText(item.path)) showToast(dgT("worktree.pathCopied")); } }, dgT("common.copy")) : null;
      // i18n-keep(category-a)：匹配服务端 index.js 下发的遗留中文状态值（"正常"/"已锁定"）与本地合成哨兵（"已移除"/"已清理"），非 UI 文案源。
      const formatWorktreeStatus = (status) => {
        if (status === "正常" || status === "ok" || status === "normal") return dgT("worktree.normal");
        if (status === "已锁定" || status === "locked") return dgT("worktree.statusLocked");
        if (status === "已移除" || status === "removed" || status === "externally_removed") return dgT("worktree.alreadyRemoved");
        if (status === "已清理" || status === "cleaned" || status === "user_cleaned") return dgT("worktree.statusCleaned");
        if (status === "可修剪" || status === "prunable") return dgT("worktree.statusPrunable");
        return status;
      };
      const row = (a) => {
        const item = discovery.items?.[a.id];
        let label = "";
        if (item) {
          const parts = [item.path];
          if (item.branch) parts.push(item.branch);
          if (item.head) {
            if (item.head_advanced && item.baseline_head) {
              parts.push(`baseline ${item.baseline_head} → HEAD ${item.head}`);
            } else {
              parts.push(`HEAD ${item.head}`);
            }
          }
          if (item.status) parts.push(formatWorktreeStatus(item.status));
          label = parts.join(" ｜ ");
        }
        return h("div", { key: a.id, style: { display: "flex", alignItems: "center", gap: 8, minWidth: 0, marginTop: 4 } },
          h("span", { style: { flex: "0 0 auto", fontSize: 12 } }, a.id),
          item ? h("span", { title: label, style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, fontFamily: "monospace", fontSize: 11 } }, label) : h("span", { style: { ...S.meta, flex: 1, fontSize: 11 } }, dgT("worktree.notCreated")),
          copyButton(item));
      };
      return h("div", { key: "worktrees", style: S.modalSection },
        h("div", { style: S.modalH }, dgT("worktree.attemptTitle")),
        ...(discovery.status !== "ok"
          ? [h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("worktree.unavailable"))]
          : attempts.map(row)));
    }

    // g-374 F1/F3：完成摘要 tab —— 先 results.md（F2 规范化摘要，若存在），再按 attempt 倒序列出
    // results-att-*.md；**不是只读**：F3-a（负责人硬需求）在 tab 内提供用户可直接点击的
    // 「更新摘要」动作，点击即按 F2 规则重写 results.md（旧版归档），无需命令行/会话指令。
    // 唯一新增网络请求是这一条显式用户动作（POST /api/dsh-graph/refresh-results）；
    // 列表数据仍来自 /api/dsh-graph/goal 的 detail.results（零额外轮询）。
    // 文件缺失/损坏/超大一律以可见文案降级（沿用 g-275 渲染期解引用保护：全程可选链，不抛错）。
    function AttemptResults(props) {
      const results = props.results ?? {};
      const summary = results.summary ?? null;
      const attempts = Array.isArray(results.attempts) ? results.attempts : [];
      const omitted = Number(results.omitted) || 0;
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState(null);
      const metaLine = (r) => {
        const parts = [];
        if (r?.generated_at) parts.push(`${dgT("results.generatedAt")} ${r.generated_at}`);
        if (r?.source) parts.push(`source: ${r.source}`);
        if (r?.stop_reason) parts.push(`stop_reason: ${r.stop_reason}`);
        return parts.join(" ｜ ");
      };
      // g-374 F5：来源可辨——llm（详情级 LLM 摘要）/ deterministic（机器拼装，含 LLM 失败降级）/ manual（人工）。
      const sourceBadge = (r) => {
        if (!r?.source) return null;
        const s = r.source === "llm"
          ? dgT("results.sourceLlm")
          : (r.source === "manual" ? dgT("results.sourceManual") : dgT("results.sourceDeterministic"));
        const color = r.source === "llm"
          ? "var(--dsw-alias-state-success-primary, #3a3)"
          : (r.source === "manual" ? "var(--dsw-alias-state-warning-primary, #c93)" : "inherit");
        return h("span", { key: "src", style: { ...S.meta, fontSize: 11, color } }, s);
      };
      const badges = (r) => [
        sourceBadge(r),
        r?.truncated ? h("span", { key: "trunc", style: { ...S.meta, fontSize: 11 } }, dgT("results.truncatedBadge")) : null,
        r?.placeholder ? h("span", { key: "ph", style: { ...S.meta, fontSize: 11 } }, dgT("results.placeholderBadge")) : null,
        r?.degraded ? h("span", { key: "deg", style: { ...S.meta, fontSize: 11 } }, `${dgT("results.degradedBadge")} (${r.degraded})`) : null,
      ].filter(Boolean);
      const block = (key, title, r) => h("div", { key, style: { ...S.subCard, marginTop: 4 } },
        h("div", { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 } },
          h("span", { style: { fontSize: 12, fontWeight: 700 } }, title),
          ...badges(r)),
        h("div", { style: { ...S.meta, fontSize: 11, marginTop: 2 } }, metaLine(r)),
        r?.body
          ? h(GoalMarkdown, { text: r.body })
          : h("div", { style: { ...S.meta, fontSize: 12, marginTop: 2 } }, dgT("results.emptyBody")));
      const sections = [];
      if (summary) sections.push(block("summary", dgT("results.summaryTitle"), summary));
      for (let i = 0; i < attempts.length; i++) {
        const r = attempts[i];
        sections.push(block(`att-${r?.attempt ?? i}`, `${dgT("results.attemptTitle")} ${r?.attempt ?? "?"}`, r));
      }
      // F3-a：用户可直接点击的「更新摘要」动作（进行中/成功/空态/失败都有可见反馈 + 归档文件名）。
      const baseName = (p) => String(p ?? "").split(/[\\/]/).pop();
      // 两步：① 先请**专用摘要子代理**（LLM，按目标详情写「改动/影响/值得注意」）落盘；
      //       ② 子代理不可用/启动失败 ⇒ 同一次点击内回退到零 LLM 确定性写入（用户不会看到空手而归）。
      const doRefresh = () => {
        if (busy) return;
        if (!graphUrl("/api/dsh-graph/refresh-results")) {
          setNote({ kind: "err", text: dgT("results.refreshNoWorkspace") });
          return;
        }
        setBusy(true);
        setNote({ kind: "busy", text: dgT("results.refreshing") });
        // 唯一网络出口：整个组件只有这一处 fetch，且只在点击回调内（无轮询、无挂载副作用）。
        const post = (payload) => fetch(graphUrl("/api/dsh-graph/refresh-results"), {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }).then((r) => r.json().then((d) => ({ httpOk: r.ok, d })));
        post({ goal: props.goalId, llm: true })
          .then(({ httpOk, d }) => {
            if (d?.pending) {
              setNote({ kind: "busy", text: dgT("results.refreshPending") + (d.child_id ? "（child: " + d.child_id + "）" : "") });
              return null;
            }
            if (d?.cached) {
              // 成本/防抖：历史未变且已有 LLM 摘要 ⇒ 服务端直接命中缓存（零 LLM 调用）。
              setNote({ kind: "ok", text: dgT("results.refreshCached") });
              return null;
            }
            if (d?.fallback || d?.reason) {
              // 失败降级：服务端已写好 deterministic 并标注 fallback_reason（不抛错、不空手而归）。
              setNote(d?.fallback
                ? { kind: "skip", text: dgT("results.refreshFallbackNote") + (d.fallback_reason ? `（${d.fallback_reason}）` : "") }
                : { kind: "skip", text: `${dgT("results.refreshSkipped")}（${d.reason}）` });
              return null;
            }
            if (d?.ok) {
              setNote({
                kind: "ok",
                text: d.archive
                  ? `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshArchived")} ${baseName(d.archive)}`
                  : `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshFirst")}`,
              });
              return null;
            }
            if (!httpOk) {
              // 服务端 5xx/400（如 backlog 目标）：回退到确定性写入，仍给用户一个结果面。
              return post({ goal: props.goalId }).then(({ httpOk: ok2, d: det }) => {
                if (det?.ok) {
                  setNote({
                    kind: "ok",
                    text: (det.archive
                      ? `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshArchived")} ${baseName(det.archive)}`
                      : `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshFirst")}`) +
                      ` ｜ ${dgT("results.refreshFallback")}`,
                  });
                } else {
                  setNote({ kind: "err", text: dgT("results.refreshFail") + (det?.error ?? d?.error ?? "") });
                }
                return null;
              });
            }
            setNote({ kind: "err", text: dgT("results.refreshFail") + (d?.error ?? "") });
            return null;
          })
          .catch((e) => setNote({ kind: "err", text: dgT("results.refreshFail") + String(e?.message ?? e) }))
          .then(() => { if (typeof props.onRefreshed === "function") props.onRefreshed(); })
          .then(() => setBusy(false));
      };
      const noteColor = note?.kind === "err"
        ? "var(--dsw-alias-state-error-primary, #d66)"
        : note?.kind === "ok"
          ? "var(--dsw-alias-state-success-primary, #3a3)"
          : "inherit";
      return h("div", { key: "results", style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
          h("div", { style: S.modalH }, dgT("results.title")),
          h("button", {
            className: "dg-btn",
            style: { ...S.btn, fontSize: 11, padding: "0 8px", opacity: busy ? 0.6 : 1 },
            disabled: busy ? true : undefined,
            title: dgT("results.refreshHint"),
            onClick: (e) => { e.stopPropagation(); doRefresh(); },
          }, busy ? dgT("results.refreshing") : dgT("results.refresh"))),
        note
          ? h("div", { style: { fontSize: 11, marginTop: 4, color: noteColor, opacity: note.kind === "skip" ? 0.85 : 1 } }, note.text)
          : null,
        omitted > 0
          ? h("div", { style: { ...S.meta, fontSize: 11, marginTop: 4 } }, `${dgT("results.omittedNote")}（${omitted}）`)
          : null,
        sections.length
          ? h("div", null, ...sections)
          : h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("results.noResults")),
        h("div", { style: { ...S.meta, fontSize: 11, marginTop: 6, opacity: 0.75 } }, dgT("results.writeNote")));
    }

    // [v0.28] 问题 18：「⚙ 执行设置」分区 —— 目标级执行设置（Agent 预设 / 技能 / 模型 / 上下文长度 / 预设提示词）。
    // 数据契约（后端由另一代理实现）：POST /api/dsh-graph/goal-extras
    //   body {goal, skill_refs?, preset?, provider?, model?, context_len?, extra_prompt?} —— 全部可选；
    //   前端对六个字段**显式发送**：空串/null = 清除该项（契约口径「空=清除」）。
    // 预填：① 详情数据若已带执行设置（goal_extras / meta.goal_extras）直接回填；
    //       ② 否则打开分区时单独 GET /api/dsh-graph/goal-extras?goal=… 回读（graphUrl 自动带 workspace）；
    //       ③ GET 端点缺失/失败 → 留空由用户填写，并就地 dg-hint 注明（不粉饰、不报错刷屏）。
    // 预设目录：POST /api/dsh-graph-autopilot/catalog（与新建目标弹窗 [v0.18] 同一端点、同一静默降级为空列表）。
    // [v0.28] i18n-keep(category-a)：本组件新增的用户可见文案按要求直接使用中文（不新增 i18n 词条）。
    // 控件显式配色（不使用 var(--dsw-alias-*)：本机主题下别名会解析成白色 ⇒ 白底白字）；
    // 深色值沿用 [v0.27] settings-modal 的 #20222a，避开 g-176 契约禁止的 #2a2b31 字面量。
    function GoalExecSettings(props) {
      const { goalId, goalData } = props;
      const ES_INPUT = { background: "#20222a", color: "#e6e6e6", border: "1px solid rgba(140,145,155,.55)", borderRadius: 4, padding: "4px 6px", fontSize: 12, boxSizing: "border-box", width: "100%" };
      const ES_OPTION = { background: "#20222a", color: "#e6e6e6" };
      const ES_BTN = { fontSize: 12, padding: "3px 12px", cursor: "pointer", background: "rgba(76,141,255,.22)", color: "#e6e6e6", border: "1px solid rgba(76,141,255,.55)", borderRadius: 4 };
      const [presets, setPresets] = React.useState([]);
      const [preset, setPreset] = React.useState("");
      const [skillRefs, setSkillRefs] = React.useState("");
      const [provider, setProvider] = React.useState("");
      const [model, setModel] = React.useState("");
      const [contextLen, setContextLen] = React.useState("");
      const [extraPrompt, setExtraPrompt] = React.useState("");
      const [saving, setSaving] = React.useState(false);
      const [note, setNote] = React.useState(null); // {kind:"ok"|"err"|"info", text}
      // 已知执行设置对象 → 表单回填（仅回填存在的字段；返回是否命中任一字段）
      const applyExtras = (ex) => {
        if (!ex || typeof ex !== "object") return false;
        let hit = false;
        if (ex.preset != null && ex.preset !== "") { setPreset(String(ex.preset)); hit = true; }
        if (ex.skill_refs != null && ex.skill_refs !== "") {
          setSkillRefs(Array.isArray(ex.skill_refs) ? ex.skill_refs.join(", ") : String(ex.skill_refs)); hit = true;
        }
        if (ex.provider != null && ex.provider !== "") { setProvider(String(ex.provider)); hit = true; }
        if (ex.model != null && ex.model !== "") { setModel(String(ex.model)); hit = true; }
        if (ex.context_len != null && ex.context_len !== "") { setContextLen(String(ex.context_len)); hit = true; }
        if (ex.extra_prompt != null && ex.extra_prompt !== "") { setExtraPrompt(String(ex.extra_prompt)); hit = true; }
        return hit;
      };
      React.useEffect(() => {
        let alive = true;
        // 预设目录（失败静默 → 空列表，select 仍可用）
        fetch("/api/dsh-graph-autopilot/catalog", {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspace: currentWorkspace() }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => { if (alive && d?.ok) setPresets(Array.isArray(d.presets) ? d.presets : []); })
          .catch(() => {});
        // 预填①：详情数据已知值优先（goal_extras 直接给 / 或挂在 meta 下）
        const known = goalData?.goal_extras ?? goalData?.meta?.goal_extras ?? null;
        if (applyExtras(known)) return () => { alive = false; };
        // 预填②：详情不含 → 尝试单独 GET 回读；端点缺失/失败 → 留空并就地注明（预填③的「注明」）
        const u = graphUrl("/api/dsh-graph/goal-extras", { goal: goalId });
        if (!u) {
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          if (alive) setNote({ kind: "info", text: "未确定工作区：无法回读已存执行设置。留空 = 不覆盖，直接填写后保存即可。" });
          return () => { alive = false; };
        }
        fetch(u)
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .then((d) => {
            if (!alive) return;
            const ex = d?.extras ?? d?.goal_extras ?? (d && d.goal ? d : null);
            if (applyExtras(ex)) return;
            setNote({ kind: "info", text: "未读到已保存的执行设置（详情数据不带这些字段，回读端点缺失或未返回）—— 留空 = 不覆盖；直接填写后「保存执行设置」。" });
          })
          .catch(() => { if (alive) setNote({ kind: "info", text: "未读到已保存的执行设置（回读请求失败）—— 留空 = 不覆盖；直接填写后「保存执行设置」。" }); });
        return () => { alive = false; };
      }, [goalId]);
      const doSave = async () => {
        const u = graphUrl("/api/dsh-graph/goal-extras");
        // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
        if (!u) { setNote({ kind: "err", text: "未确定工作区，无法保存执行设置。" }); return; }
        const lenRaw = contextLen.trim();
        if (lenRaw !== "" && (!Number.isFinite(Number(lenRaw)) || Number(lenRaw) <= 0)) {
          setNote({ kind: "err", text: "上下文长度需为正整数（token 预算），或留空清除。" });
          return;
        }
        setSaving(true); setNote(null);
        try {
          const r = await fetch(u, {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              goal: goalId,
              preset: preset.trim(),            // 空 = 清除
              skill_refs: skillRefs.trim(),     // 空 = 清除
              provider: provider.trim(),        // 空 = 清除
              model: model.trim(),              // 空 = 清除
              context_len: lenRaw === "" ? null : Number(lenRaw),
              extra_prompt: extraPrompt.trim(), // 空 = 清除
            }),
          });
          const data = await r.json().catch(() => ({}));
          if (r.ok && data?.ok) {
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            setNote({ kind: "ok", text: "✅ 执行设置已保存（空项 = 清除；对该目标之后的执行派发生效）" });
            props.onSaved?.(); // [v0.28] 与其它分区一致：保存成功后重载详情（详情将来回读执行设置时即可见）
          }
          else setNote({ kind: "err", text: "保存失败：" + (data?.error ?? ("HTTP " + r.status)) });
        } catch (e) {
          setNote({ kind: "err", text: "保存失败：" + String(e?.message ?? e) });
        }
        setSaving(false);
      };
      const rowStyle = { display: "flex", flexDirection: "column", gap: 2, marginTop: 6 };
      const labelStyle = { fontSize: 11, opacity: 0.8 };
      const noteColor = note?.kind === "err" ? "#f08080" : note?.kind === "ok" ? "#6ee7a0" : "inherit";
      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          h("div", { style: S.modalH }, "⚙ 执行设置"),
          h("span", { style: { ...S.meta, fontSize: 11, fontWeight: 400 } }, "仅作用于本目标的执行派发；空 = 不指定/清除")),
        h("div", { className: "dg-hint", style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          "这里保存目标级执行设置（Agent 预设 / 技能 / 模型 / 上下文长度 / 追加提示词），在该目标下一次派发执行子代理时生效；全局与按泳道的设置请看看板右上角「⚙ 看板设置」。"),
        h("div", { style: rowStyle },
          h("label", { style: labelStyle }, "Agent 预设"),
          h("select", { value: preset, onChange: (e) => setPreset(e.target.value), style: { ...ES_INPUT, cursor: "pointer" } },
            h("option", { value: "", style: ES_OPTION }, "（不指定 · AI 自选）"),
            ...presets.map((p) => h("option", { key: p?.name ?? String(p), value: String(p?.name ?? p), style: ES_OPTION },
              String(p?.name ?? p) + (p?.description ? " — " + String(p.description).slice(0, 40) : ""))))),
        h("div", { style: rowStyle },
          h("label", { style: labelStyle }, "技能"),
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          h("input", { style: ES_INPUT, value: skillRefs, placeholder: "/skill 或逗号分隔，如 anysearch, ai-config", onChange: (e) => setSkillRefs(e.target.value) })),
        h("div", { style: { display: "flex", gap: 6, marginTop: 6 } },
          h("div", { style: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 } },
            h("label", { style: labelStyle }, "模型 provider"),
            h("input", { style: ES_INPUT, value: provider, placeholder: "留空 = 继承", onChange: (e) => setProvider(e.target.value) })),
          h("div", { style: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 } },
            h("label", { style: labelStyle }, "模型 model"),
            h("input", { style: ES_INPUT, value: model, placeholder: "留空 = 继承", onChange: (e) => setModel(e.target.value) }))),
        h("div", { style: rowStyle },
          h("label", { style: labelStyle }, "上下文长度（token 预算）"),
          h("input", { style: ES_INPUT, type: "number", min: 0, value: contextLen, placeholder: "留空 = 不指定", onChange: (e) => setContextLen(e.target.value) })),
        h("div", { style: rowStyle },
          // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
          h("label", { style: labelStyle }, "预设提示词（extra_prompt）"),
          h("textarea", { style: { ...ES_INPUT, minHeight: 56, resize: "vertical", fontFamily: "inherit" }, value: extraPrompt, placeholder: "追加给执行子 AI 的本目标专属要求", onChange: (e) => setExtraPrompt(e.target.value) })),
        h("div", { style: { display: "flex", gap: 8, alignItems: "center", marginTop: 8 } },
          h("button", { style: ES_BTN, className: "dg-btn", disabled: saving, onClick: doSave },
            saving ? "保存中…" : "保存执行设置")),
        note ? h("div", { style: { ...S.meta, marginTop: 4, fontSize: 11, color: noteColor } }, note.text) : null);
    }

    // i18n-keep(category-a)：执行中目标中途指令（引导与重要打断）组件。
function InProgressInstructionBox(props) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const send = (delivery) => {
    const t = String(text || "").trim();
    if (!t) return;
    setBusy(true);
    setMsg("");
    fetch("/api/dsh-graph-autopilot/control", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace: props.workspace, action: "instruction", goal: props.goalId, text: t, delivery }),
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      // i18n-keep(category-a)：指令响应结果提示。
      .then(({ ok, d }) => {
        if (!ok || d?.ok === false) {
          setMsg("❌ " + (d?.error ?? "指令发送失败"));
        } else {
          setText("");
          setMsg(delivery === "interrupt" ? "⚡ 重要打断指令已下发" : "💡 引导指令已投递");
        }
      })
      // i18n-keep(category-a)：指令网络异常提示。
      .catch((e) => setMsg("❌ 网络错误: " + (e?.message ?? e)))
      .finally(() => setBusy(false));
  };
  return h("div", {
    style: { ...S.modalSection, border: "1px dashed rgba(255,200,80,.4)", borderRadius: 6, padding: "8px 10px", background: "rgba(255,200,80,.04)" },
  },
    // i18n-keep(category-a)：中途指令标题栏。
    h("div", { style: { ...S.modalH, display: "flex", alignItems: "center", gap: 6, color: "#ffd28a" } },
      h("span", null, "💬 中途指令"),
      h("span", { style: { fontSize: 10, opacity: 0.75, fontWeight: "normal" } }, "执行中动态引导或重要打断子代理")
    ),
    // i18n-keep(category-a)：中途指令输入框与发送按钮。
    h("div", { style: { display: "flex", gap: 6, marginTop: 4 } },
      h("input", {
        style: { ...ES_INPUT, flex: 1 },
        placeholder: "输入中途调整或补充要求（引导=温和队列，打断=高优先级）",
        value: text,
        disabled: busy,
        onChange: (e) => setText(e.target.value),
        onKeyDown: (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send("guide"); } },
      }),
      // i18n-keep(category-a)：引导指令按钮。
      h("button", {
        style: { ...S.btn, fontSize: 11, padding: "2px 8px", background: "rgba(60,140,80,.25)", borderColor: "rgba(80,180,100,.5)" },
        disabled: busy || !text.trim(),
        title: "以温和引导方式插入子代理指令队列",
        onClick: () => send("guide"),
      }, "💡 引导"),
      // i18n-keep(category-a)：打断指令按钮。
      h("button", {
        style: { ...S.btn, fontSize: 11, padding: "2px 8px", background: "rgba(220,60,60,.25)", borderColor: "rgba(240,80,80,.5)", color: "#ff8b8b" },
        disabled: busy || !text.trim(),
        title: "以高优先级打断形式插入对话",
        onClick: () => send("interrupt"),
      }, "⚡ 打断")
    ),
    msg && h("div", { style: { fontSize: 11, marginTop: 4, color: msg.startsWith("❌") ? "#e05a5a" : "#9fe3b1" } }, msg)
  );
}

function GoalModal(props) {
      useLocaleRevision();
      const [state, setState] = React.useState({ loading: true });
      const [tab, setTab] = React.useState("detail"); // "detail" | "worktree" | "results" | "context" | "exec" | "activity"
      const [logSort, setLogSort] = React.useState("desc"); // "desc" | "asc"
      const [logFilter, setLogFilter] = React.useState(""); // "" 全部 / 事件名
      const [relaunchRoute, setRelaunchRoute] = React.useState(null); // g-109：最近一次重新执行的模型路由（显示兜底）
      const [criteriaOpen, setCriteriaOpen] = React.useState(false); // g-170：判据编辑弹窗（详情内「质量判据」标题处入口）
      const [renaming, setRenaming] = React.useState(false);
      const [newTitle, setNewTitle] = React.useState("");
      const [renameNote, setRenameNote] = React.useState(null);
      // g-158：类型编辑状态
      const [typeEditing, setTypeEditing] = React.useState(false);
      const [typeNote, setTypeNote] = React.useState(null);
      // g-148：load 提升到组件体，供 AcceptFeedback 通过 onRefresh 回调刷新详情
      const aliveRef = React.useRef(true);
      const requestRef = React.useRef({ goal: props.id, sequence: 0 });
      if (requestRef.current.goal !== props.id) requestRef.current = { goal: props.id, sequence: 0 };
      const lastWorktreesRef = React.useRef({});
      const removedWorktreesRef = React.useRef({});
      const load = React.useCallback(() => {
        if (requestRef.current.goal !== props.id) return Promise.resolve();
        const owner = requestRef.current;
        const sequence = ++owner.sequence;
        const isCurrent = () => aliveRef.current && requestRef.current === owner && owner.sequence === sequence;
        return fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }))
          .then((r) => r.json())
          .then((data) => {
            if (!isCurrent()) return;
            const wt = data.worktrees;
            if (wt?.status === "ok") {
              const next = { ...wt, items: { ...wt.items } };
              for (const [id, old] of Object.entries(lastWorktreesRef.current)) {
                if (!next.items[id]) {
                  // i18n-keep(category-a)：本地合成「已移除」哨兵值，仅供 formatWorktreeStatus 匹配映射为 dgT 词条，不直接渲染。
                  const removed = { ...old, status: "已移除" };
                  removedWorktreesRef.current[id] = removed;
                  next.items[id] = removed;
                }
              }
              for (const [id, removed] of Object.entries(removedWorktreesRef.current)) {
                if (!next.items[id]) next.items[id] = removed;
              }
              // i18n-keep(category-a)：过滤本地合成「已移除」哨兵（见上），非 UI 文案。
              lastWorktreesRef.current = Object.fromEntries(Object.entries(next.items).filter(([, v]) => v.status !== "已移除"));
              data = { ...data, worktrees: next };
            }
            setState({ loading: false, data });
          })
          .catch((e) => isCurrent() && setState({ loading: false, error: String(e) }));
      },
      [props.id]);
      React.useEffect(() => {
        aliveRef.current = true;
        setState({ loading: true });
        lastWorktreesRef.current = {}; removedWorktreesRef.current = {};
        load();
        const t = setInterval(load, 20000);
        return () => { aliveRef.current = false; requestRef.current.sequence++; clearInterval(t); };
      }, [load]);

      // g-219：删除卡片后局部移除（不整体重新 load 弹窗，避免丢未保存状态/闪烁/焦点丢失）。
      // kanban 侧在 delete-card 返回 ok 后下发 deletedCardSignal，此处按事件结果过滤本地 cards，
      // 幂等：卡片已不存在则不动；信号带 ts，重复消费同一信号无副作用。
      React.useEffect(() => {
        const sig = props.deletedCardSignal;
        if (!sig || sig.goalId !== props.id) return;
        setState((s) => {
          if (!s.data || !Array.isArray(s.data.cards)) return s;
          const cards = s.data.cards.filter((c) => c.id !== sig.cardId);
          if (cards.length === (s.data.cards ?? []).length) return s; // 幂等：不存在则不动
          return { ...s, data: { ...s.data, cards } };
        });
        props.onDeletedCardHandled?.();
      }, [props.deletedCardSignal, props.id]);

      // g-181：主 overlay backdrop 误关保护（内容起点后释放到 backdrop 的合成 click 吞掉）
      const backdropGuard = useBackdropClose(props.onClose);

      // g-270：代码围栏感知的小节提取函数，围栏内的 ## 标题不被误判为分隔符
      const section = (body, name) => {
        if (!body) return null;
        const lines = body.split("\n");
        const head = `## ${name}`;
        let start = -1;
        let inFence = false;
        const fencePattern = /^(`{3,}|~{3,})/;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (fencePattern.test(line.trimStart())) {
            inFence = !inFence;
            continue;
          }
          if (!inFence && line.trim() === head) {
            start = i;
            break;
          }
        }
        if (start < 0) return null;
        let end = lines.length;
        inFence = false;
        for (let i = start + 1; i < lines.length; i++) {
          const line = lines[i];
          if (fencePattern.test(line.trimStart())) {
            inFence = !inFence;
            continue;
          }
          if (!inFence && line.startsWith("## ")) {
            end = i;
            break;
          }
        }
        return lines.slice(start + 1, end).join("\n").trim();
      };

      let content;
      let headMeta = null;   // 标题下 1-2 行：状态/泳道/版本/评审 + 等待/状态摘要
      let livePanel = null;  // 📡 会话实时：紧随摘要行
      if (state.loading) content = dgT("common.loading");
      else if (state.error) content = dgT("goal.requestFail") + state.error;
      else if (state.data.error) content = dgT("goal.requestFail") + state.data.error;
      else {
        const d = state.data;
        // i18n-keep(category-a)：goal.md 正文的固定中文区段名（「目标描述」「质量判据」为数据格式契约，非 UI 文案）。
        const desc = d.description ?? section(d.body, "目标描述");
        const crit = section(d.body, "质量判据");
        const meta = d.meta ?? {};
        const status = String(meta.status ?? "unknown");
        const stage = STAGES.find((s) => s.key === stageOf(status));
        const deps = (Array.isArray(meta.depends_on) ? meta.depends_on : []).map((x) => String(x?.goal ?? x));
        const lastAtt = (d.attempts ?? []).slice(-1)[0];
        const statusLine = lastAtt?.status_line ?? null;
        const isVersionHidden = meta.version && Array.isArray(props.hiddenVersionSlugs) && props.hiddenVersionSlugs.includes(meta.version);
        const bits = [
          props.id,
          dgT("status.label") + (STATUS_LABEL[status] ?? status),
          stage ? dgT("stage.label") + stage.label : null,
          dgT("goal.ownership") + (meta.version ? dgT("modal.ownershipVersion", { version: meta.version }) : dgT("modal.ownershipStandalone")),
          meta.review?.reviewer === "human" ? dgT("modal.humanReview") : meta.review?.reviewer === "ai" ? dgT("modal.aiReview") : null,
        ].filter(Boolean);
        const pendingDeps = deps.filter((d) => props.goalStatus?.[d] !== "delivered");
        const metDeps = deps.filter((d) => props.goalStatus?.[d] === "delivered");
        headMeta = [
          h("div", {
            key: "m1",
            style: {
              ...S.meta,
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "4px 6px",
              marginTop: 4,
              minWidth: 0,
              maxWidth: "100%",
            },
          },
            h("span", null, bits.join(" ｜ ")),
            h("span", { style: { opacity: 0.5, userSelect: "none" } }, "｜"),
            h(GoalTagsEditor, {
              goalId: props.id,
              tags: meta.tags ?? props.tags,
              onChange: () => { load(); props.onTagsChanged?.(); },
            })
          ),
          // g-223：归属版本在看板中被隐藏时的友好提示与恢复显示入口
          isVersionHidden
            ? h("div", {
                key: "m-hidden-warn",
                style: {
                  ...S.meta,
                  color: "var(--dsw-alias-state-warn-label, #e0a53a)",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 2,
                },
              },
                dgT("modal.versionHidden", { version: meta.version }),
                props.onUnhideVersion
                  ? h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                      className: "dg-btn",
                      title: dgT("modal.unhideVersion"),
                      onClick: () => props.onUnhideVersion(meta.version),
                    }, dgT("modal.unhideVersion"))
                  : null)
            : null,
          pendingDeps.length
            ? h("div", { key: "m2", style: { ...S.meta, color: "var(--dsw-alias-state-warn-label, #e0a53a)" } }, dgT("card.waitingDep", { deps: pendingDeps.join(", ") }))
            : null,
          metDeps.length
            ? h("div", { key: "m2b", style: { ...S.meta, color: "var(--dsw-alias-label-primary, #3aa675)" } }, dgT("card.depsSatisfied", { deps: metDeps.join(", ") }))
            : null,
          status === "blocked" && meta.blocked_reason
            ? h("div", { key: "m3", style: { ...S.meta, color: "var(--dsw-alias-state-error-primary, #d66)" } }, "⛔ " + meta.blocked_reason)
            : null,
        ];
        // g-107：📡 会话实时面板上移至标题与状态摘要下方（默认折叠，点击展开）
        // g-109 判据反馈：最新 attempt 无 child_id（子代理启动失败）时也给出「重新执行」兜底区
        // g-107 & g-200：实时会话面板（仅展示 Goal 自身的执行 attempt，排除收集子代理）
        const att = (d.attempts ?? []).filter((a) => a.child_id && a.executor !== "agent:collect").slice(-1)[0];
        const anyAtt = (d.attempts ?? []).filter((a) => a.executor !== "agent:collect").length > 0;
        livePanel = att
          ? h(SessionPanel, { parentId: att.parent_session_id, childId: att.child_id, collapsible: true,
                              provider: att.provider, model: att.model, modelRoute: att.model_route,
                              subagentMode: att.mode ?? null,
                              statusLine: lastAtt?.status_line ?? null,
                              goalId: props.id, relaunchKind: "exec",
                              relaunchRoute, onRelaunched: setRelaunchRoute,
                              // g-190：解绑控件数据（attemptId/bindingToken；成功解绑后刷新详情与看板）
                              attemptId: att.id,
                              bindingToken: att.binding_token ?? null,
                              onDetached: () => { load(); props.onRefresh?.(); } })
          : anyAtt
            ? h("div", { key: "relaunch-fallback", style: { ...S.livePanel, marginTop: 6 } },
                h("div", { style: { ...S.meta, marginBottom: 2 } }, dgT("modal.relaunchFallback")),
                h(ReExecBox, { goalId: props.id, kind: "exec", goalType: d?.meta?.type, onRelaunched: setRelaunchRoute }))
            : null;

        // g-a92e1406：tab 内容（占位文案视觉降级：trim 后以「（待」开头 → 小字灰色放标题右侧）
        // 识别逻辑：trim 后以「（待」开头或与国际化占位符匹配 → 占位；若占位后仍有正文，剥离占位行只显示正文
        // i18n-keep(category-a)：以下「（待…」中文字面量用于匹配 goal.md 数据中的遗留中文占位符，非 UI 文案源。
        function isPlaceholder(text) {
          const t = String(text ?? "").trim();
          return t.startsWith("（待") || t === dgT('criteria.pending') || t === dgT('criteria.pendingDetail') || t === dgT('criteria.toBeFilled');
        }
        function parsePlaceholder(text) {
          const t = String(text ?? "").trim();
          if (t === "（待登记；进入 in_progress 前必须非空且已确认）" || t === dgT('criteria.pendingDetail')) {
            return { isPh: true, marker: dgT('criteria.pendingDetail'), body: "" };
          }
          if (t === "（待登记）" || t === dgT('criteria.pending')) {
            return { isPh: true, marker: dgT('criteria.pending'), body: "" };
          }
          // i18n-keep(category-a)：匹配 goal.md 数据中的遗留中文占位符，非 UI 文案源。
          if (t === "（待填写）" || t === dgT('criteria.toBeFilled')) {
            return { isPh: true, marker: dgT('criteria.toBeFilled'), body: "" };
          }
          if (!t.startsWith("（待")) return { isPh: false, marker: null, body: t };
          // i18n-keep(category-a)：匹配 goal.md 数据中的遗留中文占位符前缀（「（待…）」），非 UI 文案源。
          const m = t.match(/^（待[^）]*）/);
          let marker = m ? m[0] : dgT('criteria.toBeFilled');
          if (marker.includes("必须非空且已确认")) marker = dgT('criteria.pendingDetail');
          else if (marker.includes("登记")) marker = dgT('criteria.pending');
          else if (marker.includes("填写")) marker = dgT('criteria.toBeFilled');
          const rest = t.replace(/^（待[^）]*）\s*/, "").trim();
          return { isPh: true, marker, body: rest };
        }
        // g-170：titleExtra 渲染在小节标题右侧（判据编辑入口用）
        function sectionBlock(key, title, body, extra, hideBodyWhenExtra, titleExtra) {
          const { isPh, marker, body: content } = parsePlaceholder(body);
          return h("div", { key, style: S.modalSection },
            h("div", { style: S.modalH },
              title,
              isPh && !content ? h("span", { style: { ...S.meta, fontSize: 12, marginLeft: 6, fontWeight: 400 } }, marker) : null,
              titleExtra ?? null),
            hideBodyWhenExtra && extra != null ? null : (isPh && !content ? null : content),
            extra ?? null);
        }
        // 判断是否是 backlog 目标（backlog 目标不能建卡）
        const isBacklog = d.goalFile && d.goalFile.includes("/backlog/") && !d.goalFile.endsWith("/goal.md");
        const detailTab = [
          desc != null ? h(DescriptionBox, { key: "description", goalId: props.id, description: desc, onRefresh: load,
            extra: h(AcceptFeedback, { goalId: props.id, goalPath: String(d.goalFile ?? "").replace(/^.*?(?=\.dsh-graph[\\/])/, ""), title: d.title ?? props.title, description: desc, criteria: crit, status, events: d.events, attempts: d.attempts, supervisorSession: props.supervisorSession, onRefresh: load, onPmStarted: props.onPmStarted, onPmFinished: props.onPmFinished, onClose: props.onClose, goalType: d.meta.type }) }) : null,
          // g-109：判据栏只在 ready 及之后阶段显示 checklist（已确认可勾选），早期阶段只显示纯文本
          // g-170：「✏️ 判据」编辑入口放在小节标题处（负责人 2026-08-25 指示），点击打开判据编辑弹窗
          crit != null ? sectionBlock("c", dgT("section.criteria"), crit,
            !isPlaceholder(crit) && ["ready", "in_progress", "review", "delivered"].includes(status)
              ? h(CriteriaChecklist, { goalId: props.id, workspace: props.workspace, crit, att, status: (d && d.status) ?? props.status ?? null, onClose: props.onClose, onRefresh: load })
              : null, true,
            h("button", {
              style: { ...S.btnPrimary, fontSize: 11, padding: "1px 6px", marginLeft: 6, verticalAlign: "middle", opacity: 1 },
              className: "dg-btn",
              title: dgT("section.criteriaEditTooltip"),
              onClick: (e) => { e.stopPropagation(); setCriteriaOpen(true); },
            }, dgT("common.edit"))) : null,
          status === "in_progress"
            ? h(InProgressInstructionBox, { key: "inprogress-instruction", goalId: props.id, workspace: props.workspace })
            : null,
          (d.cards ?? []).length
            ? h("div", { key: "k", style: S.modalSection },
                h("div", { style: S.modalH }, dgT("section.infoCollect")),
                d.cards.map((c) => h("div", {
                  key: c.id,
                  style: { ...S.subCard, cursor: "pointer" },
                  className: "dg-sub",
                  title: dgT("card.clickToOpenDrawer"),
                  onClick: (e) => {
                    e.stopPropagation();
                    if (props.onOpenCard) {
                      props.onOpenCard(props.id, c.id);
                    }
                  },
                },
                  h("div", { style: { display: "flex", alignItems: "center", gap: 4 } },
                    h("span", { style: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                      `${CARD_STATUS_ICON[c.status] ?? c.status} ｜ ${c.title}`),
                    c.scope === "shared"
                      ? h("span", { style: { flexShrink: 0, fontSize: 10, padding: "0 4px", borderRadius: 3, background: "rgba(58,166,117,.18)", color: "var(--dsw-alias-state-success-label, #3aa675)" } },
                          dgT("card.sharedBadge"))
                      : null))),
                isBacklog
                  ? h("div", { style: { ...S.meta, marginTop: 4 } }, dgT("section.backlogNoCards"))
                  : h(AddCardBox, { goalId: props.id, supervisorSession: props.supervisorSession, onRefresh: load }))
            : h("div", { key: "k", style: S.modalSection },
                h("div", { style: S.modalH }, dgT("section.infoCollect")),
                h("div", { style: S.meta }, dgT("section.noCards")),
                isBacklog
                  ? h("div", { style: { ...S.meta, marginTop: 4 } }, dgT("section.backlogNoCards"))
                  : h(AddCardBox, { goalId: props.id, supervisorSession: props.supervisorSession, onRefresh: load })),
        ];
        // g-150：执行上下文 tab（handoff + 最近指令 + 评论）
        const contextTab = [
          h(HandoffBox, { key: "hf", goalId: props.id, handoff: d.handoff, attempts: d.attempts, onRefresh: load }),
          h(DirectiveBox, { key: "dir", goalId: props.id, directive: d.directive, onRefresh: load }),
          h(CommentsBox, { key: "cmt", goalId: props.id, comments: d.comments ?? [], onRefresh: load }),
        ];
        // g-276：独立 worktree tab（默认全量展开，无折叠开关；delivered 时展示清理候选）
        const worktreeTab = [
          h(AttemptWorktrees, { key: "worktrees", attempts: d.attempts, worktrees: d.worktrees }),
          status === "delivered" ? h(WorktreeCandidates, { key: "wt-candidates", goalId: props.id }) : null,
        ];
        // g-374 F1/F3：「完成摘要」tab（results.md + results-att-*.md，attempt 倒序）；
        // F3-a 在该 tab 内提供可直接点击的「更新摘要」动作（onRefreshed 重载详情显示新摘要）。
        const resultsTab = [
          h(AttemptResults, { key: "results", results: d.results, goalId: props.id, onRefreshed: load }),
        ];
        // [v0.28] 问题 18：「⚙ 执行设置」tab —— 目标级执行设置（Agent 预设/技能/模型/上下文长度/预设提示词）；
        // goalData 供预填（详情已知值），onSaved 保存成功后重载详情。
        const execTab = [
          h(GoalExecSettings, { key: "exec", goalId: props.id, goalData: d, onSaved: load }),
        ];
        const activityTab = (() => {
          const meaningful = (d.events ?? []).filter((e) => MEANINGFUL.has(e.event));
          if (!meaningful.length) {
            return [h("div", { key: "empty", style: S.meta }, dgT("section.noActivity"))];
          }
          // 简单筛选：按事件类型过滤；排序：按 ts 升/降
          const filtered = logFilter ? meaningful.filter((e) => e.event === logFilter) : meaningful;
          const sorted = [...filtered].sort((a, b) =>
            logSort === "asc" ? String(a.ts).localeCompare(String(b.ts))
                              : String(b.ts).localeCompare(String(a.ts)));
          const typeOptions = [...MEANINGFUL].map((ev) =>
            h("option", { key: ev, value: ev }, EVENT_LABEL[ev] ?? ev));
          const th = { textAlign: "left", padding: "4px 8px", fontWeight: 700,
                       borderBottom: "1px solid rgba(128,128,128,.45)", fontSize: 12 };
          const td = { padding: "3px 8px", borderBottom: "1px solid rgba(128,128,128,.12)", fontSize: 12 };
          return [
            // 排序 / 筛选工具条
            h("div", { key: "tools", style: { display: "flex", gap: 8, alignItems: "center", marginBottom: 6 } },
              h("span", { style: { ...S.meta, fontSize: 11 } }, dgT("activity.total", { count: sorted.length })),
              h("select", {
                value: logFilter,
                onChange: (e) => setLogFilter(e.target.value),
                style: S.select,
                className: "dg-select",
              },
                h("option", { value: "" }, dgT("activity.allTypes")), ...typeOptions),
              h("button", {
                onClick: () => setLogSort(logSort === "asc" ? "desc" : "asc"),
                style: { ...S.btn },
                className: "dg-btn",
              }, logSort === "asc" ? dgT("activity.timeAsc") : dgT("activity.timeDesc"))),
            // 事件日志表格：时间 / 事件 / 执行者
            h("table", { key: "tbl", style: { width: "100%", borderCollapse: "collapse" } },
              h("thead", null, h("tr", null,
                h("th", { style: th }, dgT("activity.colTime")),
                h("th", { style: th }, dgT("activity.colEvent")),
                h("th", { style: th }, dgT("activity.colActor")))),
              h("tbody", null,
                sorted.map((e, i) => {
                  const { when, what, who } = eventParts(e);
                  return h("tr", { key: i, style: i % 2 ? { background: "rgba(128,128,128,.05)" } : undefined },
                    h("td", { style: { ...td, whiteSpace: "nowrap", opacity: 0.85 } }, when),
                    h("td", { style: td }, what),
                    h("td", { style: { ...td, whiteSpace: "nowrap", opacity: 0.7 } }, who));
                }))),
          ];
        })();

        content = [
          // g-a92e1406：tab 切换栏（页签式——选中页签与下方面板同底色、无下边框、下移覆盖分隔线，
          // 从面板"长出"形成视觉关联；未选中页签扁平透明，区别于普通按钮）
          h("div", {
            key: "tabs",
            style: { display: "flex", gap: 4, marginTop: 12, alignItems: "flex-end",
                     borderBottom: "1px solid rgba(128,128,128,.35)" },
            className: "dg-tab",
          },
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "detail" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "detail" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "detail" ? 700 : 400,
                color: tab === "detail" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "detail" ? 1 : 0.7,
              },
              onClick: () => setTab("detail"),
            }, dgT("tab.detail")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "worktree" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "worktree" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "worktree" ? 700 : 400,
                color: tab === "worktree" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "worktree" ? 1 : 0.7,
              },
              onClick: () => setTab("worktree"),
            }, dgT("tab.worktree")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "results" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "results" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "results" ? 700 : 400,
                color: tab === "results" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "results" ? 1 : 0.7,
              },
              onClick: () => setTab("results"),
            }, dgT("tab.results")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "activity" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "activity" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "activity" ? 700 : 400,
                color: tab === "activity" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "activity" ? 1 : 0.7,
              },
              onClick: () => setTab("activity"),
            }, dgT("tab.activity")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "context" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "context" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "context" ? 700 : 400,
                color: tab === "context" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "context" ? 1 : 0.7,
              },
              onClick: () => setTab("context"),
            }, dgT("tab.context")),
            // [v0.28] 问题 18：「⚙ 执行设置」tab（与「📌 执行上下文」同样式的页签，紧邻其右）
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "exec" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "exec" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "exec" ? 700 : 400,
                color: tab === "exec" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "exec" ? 1 : 0.7,
              },
              onClick: () => setTab("exec"),
            // i18n-keep(category-a)：本处新增的用户可见 UI 文案按要求直接使用中文（不新增 i18n 词条）。
            }, "⚙ 执行设置"),
            // g-129: goal.md 链接放在 tab 行右侧
            d.goalFile
              ? h("div", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: 4, marginBottom: 1 } },
                  h("span", { style: { fontSize: 11, opacity: 0.7 } }, "📄 goal.md"),
                  h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                    className: "dg-btn",
                    title: dgT("tab.openFile"),
                    onClick: async (e) => {
                      e.stopPropagation();
                      // g-222：统一走共享 openHostPath（0.1.2+ session.openWorkspacePath 优先），
                      // 失败透出可理解错误（C3/C4），不再静默回退为"路径已复制"
                      const r = await openHostPath(d.goalFile);
                      if (r.opened) { showToast(dgT("tab.fileOpened")); return; }
                      await copyText(d.goalFile);
                      if (r.error) { showToast(dgT("tab.openFailed") + openErrorText(r.error)); }
                      else { showToast(dgT("tab.pathCopiedNoOpen")); }
                    },
                  }, dgT("tab.openFile")),
                  h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                    className: "dg-btn",
                    title: dgT("tab.copyPath"),
                    onClick: async (e) => { e.stopPropagation(); const ok = await copyText(d.goalFile); if (ok) showToast(dgT("tab.pathCopied")); },
                  }, dgT("tab.copyPath")))
              : null),
          // 面板容器：与页签一体（上边框由 tab 栏分隔线承接），包住当前 tab 内容
          h("div", {
            key: "panel",
            style: { border: "1px solid rgba(128,128,128,.35)", borderTop: "none",
                     borderRadius: "0 6px 6px 6px", padding: "10px 12px",
                     background: "rgba(128,128,128,.06)" },
          }, tab === "detail" ? detailTab : tab === "worktree" ? worktreeTab : tab === "results" ? resultsTab : tab === "context" ? contextTab : tab === "exec" ? execTab : activityTab),
        ];
      }

      const doRename = async () => {
        const t = newTitle.trim();
        if (!t) { setRenameNote(dgT("goal.renameEmpty")); return; }
        if (t === (props.title ?? props.id)) { setRenaming(false); return; }
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/rename-goal"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id, title: t }),
          });
          const data = await r.json();
          if (data.ok) {
            setRenaming(false);
            setRenameNote(null);
            // 刷新详情数据
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
            // 触发父组件刷新看板
            if (props.onRenamed) props.onRenamed(props.id, t);
          } else {
            setRenameNote(dgT("goal.renameFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setRenameNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-158：设置目标类型（只改 type，不改变量生命周期语义）
      const doSetType = async (newType) => {
        setTypeNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-goal-type"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id, type: newType }),
          });
          const data = await r.json();
          if (data.ok) {
            setTypeEditing(false);
            setTypeNote(null);
            // 刷新详情数据
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
            if (props.onRenamed) props.onRenamed(); // 刷新看板
          } else {
            setTypeNote(dgT("goal.typeSetFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setTypeNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-110: 归档/取消归档操作
      const [archiveNote, setArchiveNote] = React.useState(null);
      const isArchived = state.data?.meta?.archived === true;
      const canArchive = ["draft", "planning", "delivered"].includes(state.data?.meta?.status);
      // g-138：暂缓操作（仅版本/standalone 目标，二次确认）
      const [postponeConfirm, setPostponeConfirm] = React.useState(false);
      const [postponeNote, setPostponeNote] = React.useState(null);
      const goalFile = String(state.data?.goalFile ?? "");
      const isBacklogGoal = goalFile.includes("/backlog/") || goalFile.includes("\\\\backlog\\\\");
      // g-352：独立目标 = 不在 backlog、也不属于任何版本（meta.version 为空）。
      // 用于把「独立目标」从排期选项里去掉（已在独立目标上再选独立目标是空操作）。
      const isStandaloneGoal = !isArchived && !isBacklogGoal && !state.data?.meta?.version;
      const canPostpone = !isArchived && !isBacklogGoal && Boolean(state.data?.meta?.status);
      // g-287：历史遗留的「非 backlog draft」转入规划入口。
      // 该状态在 g-287 之后不再由自然路径产生（独立/版本目标创建即 planning），此入口纯为
      // 兼容旧看板数据（旧版本创建的独立目标 status=draft）。复用既有 transition（状态机
      // draft→planning 本就允许，无需改核心）。backlog 下的 draft 绝不显示该入口——否则会出现
      // 「状态 planning 却位于 backlog/」的不自洽状态；backlog 卡片的正确路径是「排期」。
      const [planEntryNote, setPlanEntryNote] = React.useState(null);
      const [planEntryBusy, setPlanEntryBusy] = React.useState(false);
      const canEnterPlanning = !isArchived && !isBacklogGoal && state.data?.meta?.status === "draft";
      // g-140: 删除操作（仅已归档目标可删除，二次确认）
      const [deleteConfirm, setDeleteConfirm] = React.useState(false);
      const [deleteNote, setDeleteNote] = React.useState(null);

      const doArchive = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/archive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setArchiveNote(dgT("goal.archivedSuccess"));
            showToast(dgT("goal.archivedSuccess"));
            props.onArchived?.(); // 刷新看板：归档后卡片立即消失
            // 刷新详情
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
          } else {
            setArchiveNote(dgT("goal.archiveFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setArchiveNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-287：把历史遗留的非 backlog 草稿目标转入规划（复用既有 transition 端点）。
      // 成功后刷新详情与看板卡片，使卡片即时显示「规划中」且可派发执行。
      const doEnterPlanning = async () => {
        if (planEntryBusy) return;
        setPlanEntryBusy(true);
        setPlanEntryNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/transition"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id, to: "planning", reason: dgT("goal.planEntryReason") }),
          });
          const data = await r.json();
          if (data.ok) {
            setPlanEntryNote(dgT("goal.planEntrySuccess"));
            showToast(dgT("goal.planEntrySuccess"));
            await load();
            props.onArchived?.();
          } else {
            setPlanEntryNote(dgT("goal.planEntryFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setPlanEntryNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setPlanEntryBusy(false);
      };

      // g-138：二次确认后调用单向暂缓接口，成功后关闭详情并刷新看板
      const doPostpone = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/postpone"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setPostponeNote(dgT("goal.postponeSuccess"));
            showToast(dgT("goal.postponeSuccessMsg"));
            setPostponeConfirm(false);
            props.onArchived?.();
            props.onClose?.();
          } else {
            setPostponeNote(dgT("goal.postponeFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setPostponeNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      const doUnarchive = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/unarchive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setArchiveNote(dgT("goal.unarchivedSuccess"));
            showToast(dgT("goal.unarchivedSuccess"));
            props.onArchived?.(); // 刷新看板：取消归档后卡片回到看板
            // 刷新详情
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
          } else {
            setArchiveNote(dgT("goal.unarchiveFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setArchiveNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-140: 删除已归档目标（仅已归档目标可删除，二次确认）
      const doDelete = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/delete"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setDeleteNote(dgT("goal.deleteSuccess"));
            showToast(dgT("goal.deleteSuccessMsg"));
            props.onArchived?.(); // 刷新看板：删除后卡片立即消失
            setDeleteConfirm(false);
          } else {
            setDeleteNote(dgT("goal.deleteFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setDeleteNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-158：当前目标类型（从 state.data.meta.type 读取，回退 task）与类型色
      const currentType = normalizeGoalType(state.data?.meta?.type);
      const currentTypeColor = goalTypeColor(currentType);

      const titleEl = renaming
        ? h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginTop: 4 } },
            h("span", null, "🎯"),
            h("input", {
              style: { ...S.promptInput, flex: 1, fontSize: 15, fontWeight: 700 },
              value: newTitle,
              onChange: (e) => setNewTitle(e.target.value),
              onKeyDown: (e) => { if (e.key === "Enter") doRename(); if (e.key === "Escape") setRenaming(false); },
              autoFocus: true,
            }),
            h("button", {
              style: { ...S.btn, padding: "2px 10px" }, className: "dg-btn",
              onClick: doRename,
            }, dgT("common.confirm")),
            h("button", {
              style: { ...S.btn, padding: "2px 10px" }, className: "dg-btn",
              onClick: () => { setRenaming(false); setRenameNote(null); },
            }, dgT("common.cancel")),
            renameNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, renameNote) : null)
        : h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
            // g-158：类型标记 badge（标题最左侧，颜色与弹窗顶部边框、卡片左栏同源）
            h("span", {
              style: {
                display: "inline-flex", alignItems: "center", justifyContent: "center",
                width: 20, height: 20, lineHeight: "20px", borderRadius: 4, fontSize: 12, fontWeight: 700,
                background: currentTypeColor, color: "#fff", cursor: "pointer", flexShrink: 0,
              },
              title: dgT("goal.typeLabel", { type: GOAL_TYPE_LABELS[currentType] }),
              onClick: (e) => { e.stopPropagation(); setTypeEditing(!typeEditing); setTypeNote(null); },
            }, GOAL_TYPE_ABBREV[currentType]),
            // g-158：类型选择器弹出（点击 badge 展开）
            typeEditing
              ? h("div", { style: { display: "inline-flex", gap: 4, alignItems: "center", verticalAlign: "middle" } },
                  ...GOAL_TYPES.map((t) =>
                    h("button", {
                      key: t,
                      style: {
                        width: 20,
                        height: 20,
                        boxSizing: "border-box",
                        padding: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        fontSize: 11,
                        fontWeight: 700,
                        lineHeight: 1,
                        borderRadius: 4,
                        border: "1px solid " + (t === currentType ? goalTypeColor(t) : goalTypeColor(t) + "66"),
                        background: t === currentType ? goalTypeColor(t) : goalTypeColor(t) + "18",
                        color: t === currentType ? "#fff" : goalTypeColor(t),
                        boxShadow: t !== currentType ? "inset 0 0 4px " + goalTypeColor(t) + "22" : "none",
                        flexShrink: 0,
                      },
                      className: "dg-btn",
                      title: GOAL_TYPE_LABELS[t],
                      onClick: () => doSetType(t),
                    }, GOAL_TYPE_ABBREV[t])),
                  h("button", {
                    style: {
                      width: 20,
                      height: 20,
                      boxSizing: "border-box",
                      padding: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      fontSize: 11,
                      lineHeight: 1,
                      borderRadius: 4,
                      border: "1px solid rgba(128,128,128,.35)",
                      background: "rgba(128,128,128,.15)",
                      color: "inherit",
                      opacity: 0.7,
                      flexShrink: 0,
                    },
                    className: "dg-btn",
                    title: dgT("goal.closeSelector"),
                    onClick: () => { setTypeEditing(false); setTypeNote(null); },
                  }, "✕"))
              : null,
            h("span", { style: { fontWeight: 700, fontSize: 15 } }, `🎯 ${props.title ?? props.id}`),
            h("button", {
              style: { ...S.btn, fontSize: 11, padding: "1px 6px", opacity: 0.7 }, className: "dg-btn",
              title: dgT("goal.renameTitle"),
              onClick: (e) => { e.stopPropagation(); setNewTitle(props.title ?? props.id); setRenaming(true); setRenameNote(null); },
            }, "✏️"),
            // g-287：历史遗留「非 backlog 草稿」→「转入规划」入口（backlog 卡不显示）
            canEnterPlanning
              ? h("button", {
                  style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(76,141,255,.22)" }, className: "dg-btn",
                  title: dgT("goal.planEntryTooltip"),
                  disabled: planEntryBusy,
                  onClick: (e) => { e.stopPropagation(); doEnterPlanning(); },
                }, dgT("goal.planEntry"))
              : null,
            // g-110: 归档/取消归档按钮
            isArchived
              ? h("button", {
                  style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(58,166,117,.2)" }, className: "dg-btn",
                  title: dgT("goal.unarchiveTooltip"),
                  onClick: doUnarchive,
                }, dgT("goal.unarchive"))
              : canArchive
                ? h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(128,128,128,.2)" }, className: "dg-btn",
                    title: dgT("goal.archiveTooltip"),
                    onClick: doArchive,
                  }, dgT("goal.archive"))
                : null,
            // g-138：暂缓按钮位于归档按钮右侧，点击后要求二次确认
            canPostpone
              ? (postponeConfirm
                ? h("span", { style: { display: "inline-flex", alignItems: "center", gap: 4, marginLeft: 2 } },
                    h("span", { style: { ...S.meta, fontSize: 11, color: "var(--dsw-alias-state-error-primary, #d66)" } }, dgT("goal.postponeConfirm")),
                    h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(224,165,58,.2)" }, className: "dg-btn",
                      title: dgT("goal.postponeConfirmed"),
                      onClick: doPostpone,
                    }, dgT("goal.postpone")),
                    h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
                      onClick: () => { setPostponeConfirm(false); setPostponeNote(null); },
                    }, dgT("common.cancel")))
                : h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(224,165,58,.2)" }, className: "dg-btn",
                    title: dgT("goal.postponeTooltip"),
                    onClick: () => { setPostponeConfirm(true); setPostponeNote(null); },
                  }, dgT("goal.postpone")))
              : null,
            // g-306：目标「排期」按钮（与暂缓按钮位置对应），点击弹出版本选择器。
            // g-352：从「仅 backlog 目标」放开到**任意非归档目标**（判据 4）——
            // backlog → 版本/独立目标 = 排期（draft→planning）；版本↔版本 / 版本↔独立目标 =
            // 归属变更、生命周期状态保持（语义均由 core moveGoal 决定，客户端只发同一请求）。
            // 反直觉项定策：不往每张看板卡片标题栏再加「排期」按钮（那会与「窄宽度收窄工具条」目标相悖）；
            // 排期入口保持在本详情弹窗的动作条里，卡片本身不再新增按钮。
            !isArchived
              ? h(VersionSelectorButton, {
                  goalId: props.id,
                  goalVersion: state.data?.meta?.version ?? null,
                  activeVersions: props.activeVersions ?? [],
                  allowStandalone: !isStandaloneGoal,
                  onScheduled: () => { load(); props.onArchived?.(); },
                })
              : null,
            // g-140: 删除按钮（仅已归档目标显示，二次确认）
            isArchived
              ? (deleteConfirm
                ? h("span", { style: { display: "inline-flex", alignItems: "center", gap: 4, marginLeft: 2 } },
                    h("span", { style: { ...S.meta, fontSize: 11, color: "var(--dsw-alias-state-error-primary, #d66)" } }, dgT("goal.deleteConfirm")),
                    h("button", {
                      style: { ...S.btnDanger, fontSize: 11, padding: "1px 6px" }, className: "dg-btn-danger",
                      title: dgT("goal.deleteConfirmed"),
                      onClick: doDelete,
                    }, dgT("goal.delete")),
                    h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
                      onClick: () => { setDeleteConfirm(false); setDeleteNote(null); },
                    }, dgT("common.cancel")))
                : h("button", {
                    style: { ...S.btnDanger, fontSize: 11, padding: "1px 6px" }, className: "dg-btn-danger",
                    title: dgT("goal.deleteTooltip"),
                    onClick: () => { setDeleteConfirm(true); setDeleteNote(null); },
                  }, dgT("goal.delete")))
              : null,
            archiveNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, archiveNote) : null,
            postponeNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, postponeNote) : null,
            deleteNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, deleteNote) : null,
            typeNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, typeNote) : null,
            planEntryNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, planEntryNote) : null);

      return h(React.Fragment, null,
        dgOverlay(
          { style: S.overlay, ...backdropGuard },
          // g-158：弹窗顶部边框使用类型色（与卡片左侧色条、标题 badge 同色）
          h("div", { style: { ...S.modal, borderTop: `3px solid ${currentTypeColor}` }, onClick: (e) => e.stopPropagation() },
            h("span", { style: S.close, onClick: props.onClose }, "✕"),
            titleEl,
            headMeta,
            livePanel,
            content),
        ),
        // g-170：判据编辑弹窗（详情内「质量判据」标题处入口打开）——保存后刷新详情
        criteriaOpen
          ? h(CriteriaModal, { goalId: props.id, onClose: () => setCriteriaOpen(false), onSaved: () => { setCriteriaOpen(false); load(); } })
          : null,
      );
    }

    // g-77647351：回退询问理由弹窗（后→前方向拖动时）
    // 判据 4：有子代理 → 作为子代理消息补充（send_message）；无子代理 → 补充给主管
