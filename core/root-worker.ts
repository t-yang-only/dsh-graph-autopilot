import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { runWorktreeWorker } from './worktree-worker.ts';
import { DEFAULT_CANONICAL_CACHE_TTL_MS, resolveCanonicalRoot, resolveRoot } from './root.ts';
import type { CanonicalRootOptions, CanonicalRootResult } from './root.ts';

type Entry = { value: CanonicalRootResult; at: number; stamp: number | null };
/** Each host owns its cache. Slow Git discovery never occupies its event loop. */
export function createCanonicalRootResolver(options: {
  run?: (config: {root?: string} | null | undefined, workspace: string, signal: AbortSignal) => Promise<CanonicalRootResult>;
} = {}) {
  const cache = new Map<string, Entry>();
  const pending = new Map<string, Promise<CanonicalRootResult>>();
  const waiting: Array<() => void> = [];
  const lifetime = new AbortController();
  let active = 0, closed = false;
  const stamp = (workspace: string) => { try { return statSync(resolve(workspace, '.git')).mtimeMs; } catch { return null; } };
  const run = options.run ?? ((config, workspace, signal) => runWorktreeWorker(
    new URL(import.meta.url.endsWith('.ts') ? './root.ts' : './root.js', import.meta.url).href,
    'resolveCanonicalRoot', [config, workspace, {ttlMs: 0}], {signal, timeoutMs: 25_000},
  ));
  const next = () => {
    while (active < 2 && waiting.length) waiting.shift()!();
  };
  const resolveAsync = async (config?: {root?: string} | null, workspaceRoot = process.cwd(), opts?: CanonicalRootOptions): Promise<CanonicalRootResult> => {
    if (closed) throw new Error('Graph root resolver disposed');
    const workspace = resolve(workspaceRoot);
    // An explicit absolute root requires no Git process.
    if (config?.root && isAbsolute(config.root)) return resolveCanonicalRoot(config, workspace);
    const ttl = opts?.ttlMs ?? DEFAULT_CANONICAL_CACHE_TTL_MS;
    const key = JSON.stringify([workspace, config?.root ?? '.dsh-graph']);
    const cached = cache.get(key);
    if (ttl > 0 && cached && Date.now() - cached.at <= ttl && cached.stamp === stamp(workspace)) {
      resolveRoot({root: cached.value.root}, workspace);
      cache.delete(key); cache.set(key, cached);
      return cached.value;
    }
    const existing = pending.get(key);
    if (existing) return existing;
    if (pending.size >= 128) throw new Error('Graph root discovery queue full; retry later');
    const operation = new Promise<CanonicalRootResult>((ok, fail) => {
      waiting.push(() => {
        active++;
        void (async () => {
          if (closed) throw new Error('Graph root resolver disposed');
          for (let attempt = 0; attempt < 2; attempt++) {
            const before = stamp(workspace);
            const result = await run(config ? {root: config.root} : config, workspace, lifetime.signal);
            if (closed) throw new Error('Graph root resolver disposed');
            if (before !== stamp(workspace)) continue;
            resolveRoot({root: result.root}, workspace);
            if (ttl > 0) {
              cache.delete(key); cache.set(key, {value: result, at: Date.now(), stamp: before});
              while (cache.size > 128) cache.delete(cache.keys().next().value!);
            }
            return result;
          }
          throw new Error('Git workspace changed during root discovery; retry');
        })().then(ok, fail).finally(() => { active--; next(); });
      });
    });
    pending.set(key, operation);
    next();
    try { return await operation; }
    finally { if (pending.get(key) === operation) pending.delete(key); }
  };
  return { resolve: resolveAsync, dispose() { closed = true; lifetime.abort(); cache.clear(); next(); } };
}
