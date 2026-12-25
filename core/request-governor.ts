import { AsyncLocalStorage } from 'node:async_hooks';

/** Abort controllers owned by a Graph workspace, without retaining prompts or credentials. */
export function createAbortRegistry<K>() {
  const entries = new Map<K, Set<AbortController>>();
  const add = (key: K, controller: AbortController) => {
    const set = entries.get(key) ?? new Set<AbortController>();
    set.add(controller);
    entries.set(key, set);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      set.delete(controller);
      if (!set.size) entries.delete(key);
    };
  };
  const abort = (key: K, reason: unknown = new Error('Graph shutdown')) => {
    const set = entries.get(key);
    if (!set) return 0;
    const controllers = [...set];
    for (const controller of controllers) {
      try { controller.abort(reason); } catch { /* already aborted */ }
    }
    return controllers.length;
  };
  return { add, abort, size: (key: K) => entries.get(key)?.size ?? 0, clear: () => entries.clear() };
}

/** Only Graph-created children and their descendants share the host-wide queue.
 * Session identity comes from the host, never model names or workspace paths.
 * Creation context covers the first stream before the child receipt is returned.
 */
export function createGraphRequestScope(deps: {
  parent: (sessionId: string) => string | null | undefined;
  known?: (sessionId: string) => boolean;
}) {
  const children = new Set<string>();
  const creation = new AsyncLocalStorage<string>();
  const remember = (id: unknown) => { if (typeof id === 'string' && id) children.add(id); };
  const managed = (id: unknown): boolean => {
    if (typeof id !== 'string' || !id) return false;
    const seen = new Set<string>();
    let current: string | null | undefined = id;
    try {
      while (current && !seen.has(current)) {
        seen.add(current);
        if (children.has(current) || deps.known?.(current)) return true;
        const parent = deps.parent(current);
        // A main conversation is never enrolled by its own Graph activation.
        if (!parent) return false;
        if (parent === creation.getStore()) { remember(current); return true; }
        current = parent;
      }
    } catch { /* Unknown identity must not throttle an ordinary conversation. */ }
    return false;
  };
  return {
    remember,
    managed,
    async run<T extends { childId?: string }>(parentId: string, start: () => Promise<T>): Promise<T> {
      return creation.run(parentId, async () => {
        const receipt = await start();
        remember(receipt.childId);
        return receipt;
      });
    },
    stream<T>(governor: { stream: (options: any, next: () => AsyncIterable<T>) => AsyncIterable<T> }, options: { sessionId?: unknown }, next: () => AsyncIterable<T>): AsyncIterable<T> {
      return managed(options.sessionId) ? governor.stream(options, next) : next();
    },
    dispose() { children.clear(); creation.disable(); },
  };
}

/** Host-wide queue for managed Graph work only; ordinary calls bypass it. */
export function createRequestGovernor({ limit = 6, startIntervalMs = 3000, firstResponseTimeoutMs = 180000, responseIdleTimeoutMs = 300000 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || !Number.isFinite(startIntervalMs) || startIntervalMs < 0 || !Number.isFinite(firstResponseTimeoutMs) || firstResponseTimeoutMs < 1000 || !Number.isFinite(responseIdleTimeoutMs) || responseIdleTimeoutMs < 1000) throw new Error('Invalid request queue limits');
  type Options = { signal?: AbortSignal; provider?: string; model?: string; backend?: string };
  type Detail = { provider?: string; model?: string; backend?: string; phase: 'waiting-response' | 'receiving' | 'external' | 'active' };
  type Active = Detail & { startedAt: number; lastResponseAt?: number; firstResponseMs?: number; timedOut?: boolean };
  type Waiter = { signal?: AbortSignal; queuedAt: number; detail: Detail; resolve: (release: () => void) => void; reject: (error: unknown) => void; abort: () => void };
  const queue: Waiter[] = [];
  const requests = new Map<() => void, Active>();
  // Select public routing identity explicitly: never retain prompts, options or credentials.
  const publicName = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : undefined;
  const detailOf = (options: Options, phase: Detail['phase']): Detail => ({
    provider: publicName(options.provider, 128), model: publicName(options.model, 256), backend: publicName(options.backend, 32), phase,
  });
  let active = 0, nextStartAt = 0, closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelled = () => new DOMException('Request queue cancelled', 'AbortError');
  const pump = () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (closed || active >= limit || queue.length === 0) return;
    const delay = nextStartAt - Date.now();
    if (delay > 0) { timer = setTimeout(pump, delay); return; }
    const waiter = queue.shift()!;
    waiter.signal?.removeEventListener('abort', waiter.abort);
    active++;
    nextStartAt = Date.now() + startIntervalMs;
    let released = false;
    const release = () => { if (released) return; released = true; requests.delete(release); active--; pump(); };
    requests.set(release, { ...waiter.detail, startedAt: Date.now() });
    waiter.resolve(release);
    pump();
  };
  const acquire = (signal?: AbortSignal, detail: Detail = { phase: 'active' }): Promise<() => void> => new Promise((resolve, reject) => {
    if (closed || signal?.aborted) { reject(signal?.reason ?? cancelled()); return; }
    const waiter: Waiter = { signal, queuedAt: Date.now(), detail, resolve, reject, abort: () => {
      const index = queue.indexOf(waiter);
      if (index < 0) return;
      queue.splice(index, 1);
      signal?.removeEventListener('abort', waiter.abort);
      reject(signal?.reason ?? cancelled());
      pump();
    } };
    queue.push(waiter);
    signal?.addEventListener('abort', waiter.abort, { once: true });
    pump();
  });
  return {
    acquire,
    configure(update: { limit: number }) {
      if (!Number.isInteger(update.limit) || update.limit < 1) throw new Error('Invalid request queue limits');
      if (closed || update.limit === limit) return;
      limit = update.limit;
      // Lowering capacity never cancels existing work. Raising it wakes the
      // same FIFO, preserving both occupied permits and the start interval.
      pump();
    },
    async start<T extends { result?: PromiseLike<unknown> }>(options: Options, next: () => Promise<T>): Promise<T> {
      const release = await acquire(options.signal, detailOf(options, 'external'));
      let released = false;
      let removeAbort: (() => void) | undefined;
      const finish = () => {
        if (released) return;
        released = true;
        removeAbort?.();
        release();
      };
      try {
        if (options.signal?.aborted) throw options.signal.reason ?? cancelled();
        if (options.signal) {
          const onAbort = () => finish();
          options.signal.addEventListener('abort', onAbort, { once: true });
          removeAbort = () => options.signal?.removeEventListener('abort', onAbort);
          // The signal may have been aborted between the check above and the
          // listener registration.  Release the slot in that race as well.
          if (options.signal.aborted) { finish(); throw options.signal.reason ?? cancelled(); }
        }
        const receipt = await next();
        if (receipt.result && typeof receipt.result.then === 'function') void Promise.resolve(receipt.result).then(finish, finish);
        else finish(); // Legacy hosts without a result promise retain their native admission limits.
        return receipt;
      } catch (error) { finish(); throw error; }
    },
    async *stream<T>(options: Options, next: () => AsyncIterable<T>): AsyncGenerator<T> {
      const release = await acquire(options.signal, detailOf(options, 'waiting-response'));
      const controller = new AbortController();
      const originalSignal = options.signal;
      let combinedSignal: AbortSignal = controller.signal;
      let removeOriginalAbort: (() => void) | undefined;
      if (originalSignal) {
        const anySignal = (AbortSignal as any).any?.([originalSignal, controller.signal]);
        if (anySignal) combinedSignal = anySignal;
        else {
          const forwardOriginalAbort = () => controller.abort(originalSignal.reason);
          if (originalSignal.aborted) forwardOriginalAbort();
          else { originalSignal.addEventListener('abort', forwardOriginalAbort, { once: true }); removeOriginalAbort = () => originalSignal.removeEventListener('abort', forwardOriginalAbort); }
        }
      }
      // The host's waterfall next() closes over this options object. Temporarily
      // replacing signal lets a managed request abort the actual provider call;
      // ordinary requests never enter this method and are untouched.
      let signalReplaced = false;
      const hadOwnSignal = Object.hasOwn(options, 'signal');
      let sawResponse = false;
      // Cancellation must settle our wait even if an adapter ignores its signal.
      // Keep rejection handlers attached to late provider results as well.
      const waitForProvider = <R>(operation: () => PromiseLike<R>): Promise<R> => new Promise((resolve, reject) => {
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        const cleanup = () => {
          if (idleTimer) clearTimeout(idleTimer);
          combinedSignal.removeEventListener('abort', abort);
        };
        const abort = () => { cleanup(); reject(combinedSignal.reason ?? cancelled()); };
        if (combinedSignal.aborted) { abort(); return; }
        combinedSignal.addEventListener('abort', abort, { once: true });
        // Only time pending provider operations. A consumer may legitimately
        // spend minutes processing a yielded chunk; that is not upstream silence.
        if (sawResponse) idleTimer = setTimeout(() => {
          const request = requests.get(release);
          if (request) request.timedOut = true;
          // i18n-keep(category-a): managed stream timeout diagnostic.
          controller.abort(Object.assign(new Error(`托管模型响应中断超过 ${Math.round(responseIdleTimeoutMs / 1000)} 秒`), { code: 'GRAPH_RESPONSE_IDLE_TIMEOUT' }));
        }, responseIdleTimeoutMs);
        Promise.resolve().then(() => {
          if (combinedSignal.aborted) throw combinedSignal.reason ?? cancelled();
          return operation();
        }).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
      });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        // Some hosts freeze request options. Never leak admission if forwarding
        // the cancellation signal is unavailable; the local watchdog still works.
        signalReplaced = Reflect.set(options, 'signal', combinedSignal);
        if (combinedSignal.aborted) throw combinedSignal.reason ?? cancelled();
        timeout = setTimeout(() => {
          const request = requests.get(release);
          if (!request || sawResponse) return;
          request.timedOut = true;
          controller.abort(new Error(`托管模型首响应超过 ${Math.round(firstResponseTimeoutMs / 1000)} 秒`));
        }, firstResponseTimeoutMs);
        // Arm before invoking next(): adapter setup itself can stall before it
        // returns an AsyncIterable. The watchdog must cover that phase too.
        const source = next()[Symbol.asyncIterator]();
        const observe = (result: IteratorResult<T>) => {
          const request = requests.get(release);
          if (request && !result.done) { sawResponse = true; if (timeout) { clearTimeout(timeout); timeout = undefined; } request.firstResponseMs ??= Math.max(0, Date.now() - request.startedAt); request.lastResponseAt = Date.now(); request.phase = 'receiving'; }
          return result;
        };
        // Delegate the complete iterator protocol, including consumer throw/return.
        const monitored: AsyncIterableIterator<T> = {
          [Symbol.asyncIterator]() { return this; },
          next: async (...args: [] | [unknown]) => observe(await waitForProvider(() => source.next(...args))),
          ...(source.return ? { return: async (value?: unknown) => waitForProvider(() => source.return!(value)) } : {}),
          ...(source.throw ? { throw: async (error?: unknown) => observe(await waitForProvider(() => source.throw!(error))) } : {}),
        };
        yield* monitored;
      }
      finally {
        if (timeout) clearTimeout(timeout);
        removeOriginalAbort?.();
        try {
          if (signalReplaced) {
            if (hadOwnSignal) Reflect.set(options, 'signal', originalSignal);
            else Reflect.deleteProperty(options, 'signal');
          }
        } finally { release(); }
      }
    },
    snapshot: () => {
      const now = Date.now();
      const activeRequests = [...requests.values()].map(request => ({
        provider: request.provider, model: request.model, backend: request.backend, phase: request.phase,
        ageMs: Math.max(0, now - request.startedAt), firstResponseMs: request.firstResponseMs ?? null, timedOut: request.timedOut === true,
        quietMs: Math.max(0, now - (request.lastResponseAt ?? request.startedAt)),
      }));
      const waiting = activeRequests.filter(request => request.phase === 'waiting-response');
      return { limit, active, queued: queue.length, startIntervalMs, firstResponseTimeoutMs, responseIdleTimeoutMs, nextStartAt: queue.length ? nextStartAt : null,
        activeRequests, waitingResponse: waiting.length, longestResponseWaitMs: Math.max(0, ...waiting.map(request => request.ageMs)),
        oldestQueuedMs: queue.length ? Math.max(0, now - queue[0].queuedAt) : 0 };
    },
    dispose() {
      closed = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      for (const waiter of queue.splice(0)) { waiter.signal?.removeEventListener('abort', waiter.abort); waiter.reject(cancelled()); }
    },
  };
}
