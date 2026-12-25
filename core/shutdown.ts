/** One cutoff shared by automatic, manual, review and late child admissions. */
export function shutdownAllows(state: any, goal?: string | null): boolean {
  const stop = state.shutdown;
  return !stop || (stop.phase === "draining" && !stop.finalizing && !!goal && stop.goalIds.includes(goal));
}

export function createGraphChildLifecycle(deps: {
  state: (root: string) => any;
  read: (root: string) => any[];
  write: (root: string, rows: any[]) => void;
  start: (service: any, spec: any) => Promise<any>;
  parent: (id: string) => any;
  live?: (id: string) => string;
}) {
  const pending = new Map<string, Set<{ controller: AbortController; done: Promise<void> }>>();
  const release = async (service: any, row: any) => {
    const parent = deps.parent(row.parentId);
    if (!parent && deps.live?.(row.childId) === "gone") return;
    if (!parent) throw new Error(`无法释放 ${row.childId}：真实父代理 ${row.parentId} 不在线`);
    if (!service || !("drainChildren" in service)) throw new Error("宿主没有注册 drainChildren，不能证明子代理已停止");
    await service.drainChildren(parent, [row.childId]);
  };
  return {
    pending(root: string) { return pending.get(root)?.size ?? 0; },
    async start(root: string, service: any, spec: any, goal?: string | null) {
      if (!shutdownAllows(deps.state(root), goal)) throw new Error("Graph 正在收尾或已停止，拒绝新任务派发");
      const initialCutoff = deps.state(root).shutdown?.requestedAt;
      const controller = new AbortController();
      const forward = () => controller.abort(spec.signal?.reason);
      if (spec.signal?.aborted) forward();
      spec.signal?.addEventListener("abort", forward, { once: true });
      let done!: () => void;
      const item = { controller, done: new Promise<void>(resolve => { done = resolve; }) };
      const set = pending.get(root) ?? new Set();
      set.add(item); pending.set(root, set);
      try {
        const started = await deps.start(service, { ...spec, signal: controller.signal });
        const row = { childId: started.childId, parentId: spec.request.parent.id ?? spec.request.parent.session?.id, goal: goal ?? null };
        // Keep a durable catalog: result completion does not release a resident
        // child. It may still own descendants when Force Stop is requested.
        try { deps.write(root, [...deps.read(root).filter(x => x.childId !== row.childId), row]); }
        catch (error) { await release(service, row); throw error; }
        const current = deps.state(root);
        if (!shutdownAllows(current, goal) ||
          (current.shutdown?.phase !== "draining" && initialCutoff !== current.shutdown?.requestedAt)) {
          await release(service, row);
          throw new Error("创建期间收到停止请求，迟到子代理已释放");
        }
        return started;
      } finally {
        spec.signal?.removeEventListener("abort", forward);
        set.delete(item); if (!set.size) pending.delete(root); done();
      }
    },
    async force(root: string, service: any, additional: any[] = []) {
      const waiting = [...(pending.get(root) ?? [])];
      for (const item of waiting) item.controller.abort(new Error("Graph force stop"));
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all(waiting.map(x => x.done)),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("仍有子代理创建请求未结束，请重试强制停止")), 10000); }),
        ]);
      } finally { if (timer) clearTimeout(timer); }
      const rows = new Map([...deps.read(root), ...additional].filter(x => x.childId && x.parentId).map(x => [x.childId, x]));
      const errors: string[] = [];
      for (const row of rows.values()) {
        try { await release(service, row); }
        catch (error) { errors.push(String((error as Error)?.message ?? error)); }
      }
      if (errors.length) throw new Error(errors.join("; "));
      deps.write(root, []);
      return { released: rows.size };
    },
  };
}
