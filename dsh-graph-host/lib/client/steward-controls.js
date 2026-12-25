    function graphComposerSession() {
      const snap = sessionsRt?.list?.getSnapshot?.() ?? {};
      const items = Array.isArray(snap.items) ? snap.items : Object.values(snap.byId ?? {});
      const active = items.find(item => (item?.retainedBy?.mainView ?? 0) > 0);
      return active?.sessionId ?? active?.id ?? snap.currentAddress?.sessionId ?? snap.current?.sessionId ?? null;
    }

    function StewardComposerControls({ sessionId: scopedSessionId } = {}) {
      const [identity, setIdentity] = React.useState({ sessionId: null, workspace: null });
      const [open, setOpen] = React.useState(false);
      const [catalog, setCatalog] = React.useState(null);
      const [routes, setRoutes] = React.useState({});
      const [enabled, setEnabled] = React.useState(false);
      const [supervisorSession, setSupervisorSession] = React.useState(null);
      const [managedStatus, setManagedStatus] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState("");
      const requestSeq = React.useRef(0);
      const statusSeq = React.useRef(0);
      React.useEffect(() => {
        const refresh = () => {
          const sessionId = scopedSessionId ?? graphComposerSession();
          const workspace = sessionId ? resolveWorkspaceOfSession(sessionId) : null;
          setIdentity(previous => previous.sessionId === sessionId && previous.workspace === workspace ? previous : { sessionId, workspace });
        };
        refresh();
        const timer = setInterval(refresh, 700);
        return () => clearInterval(timer);
      }, [scopedSessionId]);
      const workspace = identity.workspace, sessionId = identity.sessionId;
      const endpoint = "/api/dsh-graph/model-routing?workspace=" + encodeURIComponent(workspace ?? "");
      // Keep the workspace in both URL and body so legacy host routers and
      // request traces cannot accidentally lose the conversation scope.
      const managerEndpoint = workspace => "/api/dsh-graph-autopilot/manager?workspace=" + encodeURIComponent(workspace ?? "");
      const loadManagedStatus = async () => {
        if (!workspace) return;
        const seq = ++statusSeq.current;
        try {
          const res = await fetch(managerEndpoint(workspace), {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspace, sessionId, action: "get" }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? res.statusText);
          if (seq !== statusSeq.current) return;
          setManagedStatus(data);
          const active = data.steward?.enabled === true || data.enabled === true;
          setEnabled(active);
        } catch (e) {
          // 状态轮询失败不应让对话输入区消失；下次轮询继续恢复。
          if (seq === statusSeq.current && !catalog) setError(String(e.message ?? e));
        }
      };
      const load = async () => {
        if (!workspace) return;
        const seq = ++requestSeq.current;
        try {
          const res = await fetch(endpoint, { credentials: "same-origin" });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? res.statusText);
          if (seq !== requestSeq.current) return;
          setCatalog(data); setRoutes(data.routes ?? {}); setEnabled(data.enabled === true); setSupervisorSession(data.supervisorSession ?? null); setError("");
          void loadManagedStatus();
        } catch (e) { if (seq === requestSeq.current) setError(String(e.message ?? e)); }
      };
      React.useEffect(() => {
        setCatalog(null); setEnabled(false); setSupervisorSession(null); setManagedStatus(null); setError(""); setOpen(false);
        void load();
        const statusTimer = setInterval(() => void loadManagedStatus(), 1800);
        return () => { requestSeq.current++; statusSeq.current++; clearInterval(statusTimer); };
      }, [workspace, sessionId]);
      React.useEffect(() => {
        const changed = event => { if (!event.detail?.workspace || event.detail.workspace === workspace) void load(); };
        window.addEventListener("dsh-graph:steward-changed", changed);
        return () => window.removeEventListener("dsh-graph:steward-changed", changed);
      }, [workspace, sessionId]);
      React.useEffect(() => () => { statusSeq.current++; }, [workspace, sessionId]);
      const save = async (enable) => {
        if (!workspace || !sessionId || busy) return;
        setBusy(true); setError("");
        const seq = requestSeq.current;
        try {
          const res = await fetch(endpoint, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace, sessionId, ...(enable ? (enabled ? { takeover: true } : { enable: true }) : { routes: { recommendation: routes.recommendation ?? null, review: routes.review ?? null } }) }) });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? res.statusText);
          if (seq !== requestSeq.current) return;
          setEnabled(data.enabled === true); setRoutes(data.routes ?? {}); setSupervisorSession(data.supervisorSession ?? null);
          window.dispatchEvent(new CustomEvent("dsh-graph:steward-changed", { detail: { workspace } }));
          if (!enable) setOpen(false);
        } catch (e) { if (seq === requestSeq.current) { setError(String(e.message ?? e)); setOpen(true); } }
        finally { setBusy(false); }
      };
      const managedAction = async (action) => {
        if (!workspace || busy) return;
        setBusy(action);
        setError("");
        try {
          const res = await fetch(managerEndpoint(workspace), {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspace, sessionId, action }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? res.statusText);
          setManagedStatus(previous => ({ ...(previous ?? {}), ...data }));
          window.dispatchEvent(new CustomEvent("dsh-graph:steward-changed", { detail: { workspace } }));
          await loadManagedStatus();
        } catch (e) {
          setError(String(e.message ?? e));
        } finally {
          setBusy(false);
        }
      };
      const retryRoutes = async () => {
        if (!workspace || busy) return;
        setBusy(true);
        const seq = requestSeq.current;
        try {
          const res = await fetch(endpoint, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace, retryRoutes: true }) });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? res.statusText);
          if (seq === requestSeq.current) { setCatalog(data); setError(""); }
        } catch (e) { if (seq === requestSeq.current) setError(String(e.message ?? e)); }
        finally { setBusy(false); }
      };
      const choices = [{ value: "", label: dgT("steward.inherit") }];
      for (const group of catalog?.modelGroups ?? []) for (const model of group.models ?? []) {
        choices.push({ value: JSON.stringify({ backend: "host", provider: group.id, model: model.id }), label: group.name + " / " + model.name });
      }
      for (const [backend, group] of Object.entries(catalog?.external ?? {})) for (const model of group.models ?? []) {
        choices.push({ value: JSON.stringify({ backend, model: model.id }), label: backend + " / " + model.name, disabled: !group.available });
      }
      const selector = (role) => {
        const route = routes[role];
        const value = route ? JSON.stringify({ backend: route.backend, ...(route.provider ? { provider: route.provider } : {}), model: route.model }) : "";
        const selected = catalog?.modelGroups?.find(group => group.id === route?.provider)?.models?.find(model => model.id === route?.model);
        const efforts = selected?.reasoning?.efforts ?? [];
        return h("label", { style: { display: "grid", gap: 7 } }, dgT("steward." + role),
          h("select", { "aria-label": dgT("steward." + role), value, disabled: busy || !catalog, style: { ...S.input, width: "100%", minWidth: 0 }, onChange: e => {
            const next = e.target.value ? JSON.parse(e.target.value) : null;
            setRoutes(previous => { const result = { ...previous }; if (next) result[role] = next; else delete result[role]; return result; });
          } }, !choices.some(choice => choice.value === value) ? h("option", { value, disabled: true }, dgT("steward.unavailable") + " " + route?.model) : null,
            choices.map(choice => h("option", { key: choice.value, value: choice.value, disabled: choice.disabled }, choice.label))),
          efforts.length ? h("select", { "aria-label": dgT("steward.effort"), value: route?.reasoning_effort ?? "", style: { ...S.input, width: "100%" }, disabled: busy, onChange: e => setRoutes(previous => ({ ...previous, [role]: { ...previous[role], reasoning_effort: e.target.value || undefined } })) },
            h("option", { value: "" }, dgT("steward.defaultEffort")), efforts.map(e => h("option", { key: e.id, value: e.id }, e.name ?? e.id))) : null);
      };
      const dialog = open && ReactDOM.createPortal(h("div", { style: { position: "fixed", boxSizing: "border-box", inset: 0, zIndex: 2147483000, display: "grid", placeItems: "center", padding: 12, background: "rgba(0,0,0,.48)" }, onClick: e => { if (e.target === e.currentTarget && !busy) setOpen(false); } },
        h("section", { role: "dialog", "aria-modal": true, "aria-label": dgT("steward.settings"), style: { boxSizing: "border-box", minWidth: 0, width: "min(520px,100%)", maxHeight: "85vh", overflowY: "auto", display: "grid", gap: 16, padding: 20, borderRadius: 16, border: "1px solid #596878", background: "var(--dsw-alias-background-primary,#202731)", color: "var(--dsw-alias-label-primary,#eef3f9)", boxShadow: "0 18px 70px #0008" } },
          h("strong", null, dgT("steward.settings")),
          h("small", null, dgT("steward.defaultRoute")), selector("recommendation"), selector("review"),
          h("small", { style: { opacity: .8, overflowWrap: "anywhere" } }, Object.entries(catalog?.external ?? {}).map(([backend, group]) => backend + ": " + (group.available ? group.source : group.diagnostic)).join(" · ")),
          h("small", null, dgT("steward.catalogNotice")),
          (catalog?.storageRecovery ?? []).map(warning => h("div", { key: warning.file, role: "alert", style: { color: "#ffcf91", overflowWrap: "anywhere" } }, dgT("steward.storageRecovered") + " " + warning.file + " ← " + warning.source)),
          catalog?.instructionRecoveryMissing > 0 ? h("div", { role: "alert", style: { color: "#ffcf91" } }, dgT("steward.missingInstructions", { n: catalog.instructionRecoveryMissing })) : null,
          Object.entries(catalog?.routeHealth ?? {}).filter(([, failure]) => failure).map(([role, failure]) => h("div", { key: role, role: "status", style: { padding: 10, borderRadius: 8, background: "#e8a14b18", overflowWrap: "anywhere" } },
            dgT("steward." + role) + ": " + dgT(failure.code === "account-model-unsupported" ? "steward.accountModelUnsupported" : failure.code === "access-policy" ? "steward.accessPolicy" : "steward.routeFailed") + " · " + dgT("steward.retryAt") + " " + new Date(failure.retryAt).toLocaleString())),
          error ? h("div", { role: "alert", style: { color: "#ffb6aa", overflowWrap: "anywhere" } }, error) : null,
          h("div", { style: { display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" } },
            Object.values(catalog?.routeHealth ?? {}).some(Boolean) ? h("button", { style: S.btn, disabled: busy, onClick: () => void retryRoutes() }, dgT("steward.retryRoutes")) : null,
            h("button", { style: S.btn, disabled: busy, onClick: () => void load() }, dgT("steward.scan")),
            h("button", { style: S.btn, disabled: busy, onClick: () => setOpen(false) }, dgT("common.close")),
            h("button", { style: S.btn, disabled: busy || !catalog, onClick: () => void save(false) }, dgT("common.save"))))), document.body);
      const shutdownPhase = managedStatus?.shutdown?.phase ?? null;
      const gracefulStopping = shutdownPhase === "draining";
      const forceStopping = shutdownPhase === "forcing";
      const finishedStopping = shutdownPhase === "stopped" || shutdownPhase === "forced";
      const ownedByOtherSession = enabled && supervisorSession && supervisorSession !== sessionId;
      // i18n-keep(category-a)：对话栏托管按钮按「开启 → 已开启 → 收尾 → 强停 → 全局托管」状态机显示。
      const composerLabel = busy === "shutdown" ? "收尾阶段"
        : busy === "force_stop" ? "强制停止"
          : gracefulStopping ? "收尾阶段"
            : forceStopping ? "强制停止"
              : finishedStopping || !enabled ? dgT("steward.enable")
                : dgT("steward.enabled");
      const composerAction = () => {
        if (gracefulStopping || forceStopping) return void managedAction("force_stop");
        // A completed graceful/forced stop leaves the persisted shutdown
        // record in place so the UI can report what happened.  The composer
        // button is still the one-click re-entry point: once the workspace is
        // fully stopped, clicking "全局托管" must clear the stop state and
        // enable stewardship again instead of only polling the old snapshot.
        if (finishedStopping) return void save(true);
        if (ownedByOtherSession) return void save(true);
        if (enabled) return void managedAction("shutdown");
        return void save(true);
      };
      return h(React.Fragment, null, h("span", { className: "dg-steward-composer", style: { display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 } },
        // The visible label remains the shared workspace state; only the
        // accessible action name changes when another conversation owns it.
        // i18n-keep(category-a)：收尾与强制停止提示按产品约定直接显示中文。
        h("button", { type: "button", disabled: busy || !workspace || !sessionId, title: ownedByOtherSession ? dgT("steward.takeover") : gracefulStopping ? "停止新派发并等待在途任务完成；再次点击将强制停止" : forceStopping ? "正在强制停止当前工作区任务和子代理" : enabled ? "点击进入收尾阶段；再次点击强制停止" : dgT("steward.defaultRoute"), "aria-label": ownedByOtherSession ? dgT("steward.takeover") : composerLabel, onClick: composerAction, style: { ...S.btn, minHeight: 30, whiteSpace: "nowrap", borderRadius: 9, padding: "4px 8px", color: enabled ? "#91dbc4" : "inherit" } }, composerLabel),
        h("button", { type: "button", disabled: !workspace || busy, title: dgT("steward.settings"), "aria-label": dgT("steward.settings"), style: { ...S.btn, minWidth: 28, minHeight: 30 }, onClick: () => { setOpen(true); void load(); } }, "⚙")), dialog);
    }
