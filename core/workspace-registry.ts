import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { atomicWrite, withTx } from './transaction.ts';

/** Only explicitly managed boards are enrolled. Loading never creates a board or enables a mode. */
export function workspaceRegistryDir(home = process.env.DSH_HOME || join(homedir(), '.dsh')): string {
  if (!isAbsolute(home)) throw new Error('DSH_HOME must be absolute for workspace recovery');
  return join(home, 'graph-recovery');
}

function readRegistry(dir: string): string[] {
  const file = join(dir, 'workspaces.json');
  let raw: string;
  try { raw = readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw new Error(`Graph recovery registry unreadable (original preserved): ${file}: ${String(error)}`);
  }
  let value: any;
  try { value = JSON.parse(raw); }
  catch (error) { throw new Error(`Graph recovery registry unreadable (original preserved): ${file}: ${String(error)}`); }
  if (value?.schema !== 1 || !Array.isArray(value.roots) || value.roots.length > 256 ||
      value.roots.some((root: unknown) => typeof root !== 'string' || !isAbsolute(root))) {
    throw new Error(`Invalid Graph recovery registry (original preserved): ${file}`);
  }
  return value.roots;
}

/** Never create or change a board while probing its recovery eligibility. */
export function resolveManagedWorkspace(root: string): string | null {
  try {
    if (!statSync(root).isDirectory()) return null;
    statSync(join(root, 'index.json'));
    statSync(join(root, 'events.jsonl'));
    return realpathSync(root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

type UnavailableHandler = (root: string, error: unknown | null) => void;

export function loadManagedWorkspaces(dir = workspaceRegistryDir(), onUnavailable?: UnavailableHandler): string[] {
  const roots = new Set<string>();
  for (const root of readRegistry(dir)) {
    try {
      const canonical = resolveManagedWorkspace(root);
      if (canonical) roots.add(canonical);
      else onUnavailable?.(root, null);
    } catch (error) {
      if (onUnavailable) onUnavailable(root, error);
      else process.stderr.write(`[dsh-graph-recovery] ${root}: ${String(error).slice(0, 300)}\n`);
    }
  }
  return [...roots];
}

export function registerManagedWorkspace(root: string, dir = workspaceRegistryDir()): void {
  if (!isAbsolute(root)) throw new Error('Recovery enrollment requires an existing absolute Graph board');
  const canonical = resolveManagedWorkspace(resolve(root));
  if (!canonical) throw new Error('Recovery enrollment requires an existing absolute Graph board');
  mkdirSync(dir, { recursive: true });
  const result = withTx({ root: dir, actor: 'system:graph-recovery' }, { lockName: 'workspace-registry' }, () => {
    const roots = readRegistry(dir);
    if (!roots.includes(canonical)) {
      if (roots.length >= 256) throw new Error('Graph recovery registry is full (256 workspaces)');
      roots.push(canonical);
      atomicWrite(join(dir, 'workspaces.json'), JSON.stringify({ schema: 1, roots }, null, 2) + '\n');
    }
    return { value: null, events: [] };
  });
  if (!result.ok) throw new Error(`Graph recovery enrollment failed: ${result.error}`);
}

type RecoveryQueueOptions = {
  now?: () => number;
  delayMs?: number;
  maxDelayMs?: number;
  maxPerTick?: number;
  probe?: (root: string) => string | null;
  onDiagnostic?: (root: string, kind: 'unavailable' | 'recovered', error: unknown | null) => void;
};

/** Retry unavailable entries without erasing them or blocking healthy boards. */
export function createWorkspaceRecoveryQueue(options: RecoveryQueueOptions = {}) {
  const now = options.now ?? Date.now;
  const delayMs = Math.max(1, options.delayMs ?? 60_000);
  const maxDelayMs = Math.max(delayMs, options.maxDelayMs ?? 30 * 60_000);
  const maxPerTick = Math.max(1, Math.floor(options.maxPerTick ?? 5));
  const probe = options.probe ?? resolveManagedWorkspace;
  const pending = new Map<string, { retryAt: number; attempts: number; lastIssue: string }>();
  const issueKey = (error: unknown | null) => error === null ? 'missing' : String(error).slice(0, 300);
  const report = (root: string, kind: 'unavailable' | 'recovered', error: unknown | null) => {
    try { options.onDiagnostic?.(root, kind, error); } catch { /* diagnostics cannot block recovery */ }
  };
  const remember: UnavailableHandler = (root, error) => {
    if (pending.has(root)) return;
    pending.set(root, { retryAt: now() + delayMs, attempts: 0, lastIssue: issueKey(error) });
    report(root, 'unavailable', error);
  };
  const retry = (onRecovered: (root: string) => void) => {
    let attempted = 0;
    let recovered = 0;
    const time = now();
    for (const [root, record] of pending) {
      if (record.retryAt > time) continue;
      if (attempted >= maxPerTick) break;
      attempted++;
      let error: unknown | null = null;
      try {
        const canonical = probe(root);
        if (canonical) {
          onRecovered(canonical);
          pending.delete(root);
          recovered++;
          report(root, 'recovered', null);
          continue;
        }
      } catch (caught) { error = caught; }
      const issue = issueKey(error);
      if (issue !== record.lastIssue) {
        record.lastIssue = issue;
        report(root, 'unavailable', error);
      }
      record.attempts++;
      record.retryAt = time + Math.min(maxDelayMs, delayMs * 2 ** Math.min(record.attempts, 16));
    }
    return { attempted, recovered, pending: pending.size };
  };
  return { remember, retry, size: () => pending.size };
}

/** Rotate bounded timer batches so the sixth workspace is not starved forever. */
export function nextWorkspaceBatch(roots: Set<string>, cursor: number, limit = 5): { roots: string[]; cursor: number } {
  const items = [...roots];
  if (!items.length) return { roots: [], cursor: 0 };
  const start = cursor % items.length;
  const count = Math.min(limit, items.length);
  return { roots: Array.from({ length: count }, (_, index) => items[(start + index) % items.length]), cursor: (start + count) % items.length };
}
