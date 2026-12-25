import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as registry from '../workspace-registry.ts';

function fixture() {
  const tempRoot = fs.realpathSync(tmpdir());
  const base = fs.mkdtempSync(join(tempRoot, 'graph-registry-retry-'));
  assert.equal(dirname(base), tempRoot);
  const dir = join(base, 'registry');
  const bad = join(base, 'bad', '.dsh-graph');
  const good = join(base, 'good', '.dsh-graph');
  for (const root of [bad, good]) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(join(root, 'index.json'), '{}\n');
    fs.writeFileSync(join(root, 'events.jsonl'), '');
  }
  fs.mkdirSync(dir);
  const serialized = JSON.stringify({ schema: 1, roots: [bad, good] }) + '\n';
  fs.writeFileSync(join(dir, 'workspaces.json'), serialized);
  return { base, dir, bad, good, serialized };
}

test('one inaccessible registered board does not block a healthy board or alter the registry', () => {
  const { base, dir, bad, good, serialized } = fixture();
  const original = fs.realpathSync;
  const issues: Array<{ root: string; error: unknown }> = [];
  try {
    fs.realpathSync = ((file: fs.PathLike, ...args: any[]) => {
      if (resolve(String(file)) === resolve(bad)) {
        throw Object.assign(new Error('simulated access denial'), { code: 'EACCES' });
      }
      return (original as any)(file, ...args);
    }) as typeof fs.realpathSync;
    syncBuiltinESMExports();
    const loaded = (registry.loadManagedWorkspaces as any)(dir, (root: string, error: unknown) => issues.push({ root, error }));
    assert.deepEqual(loaded, [original(good)]);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].root, bad);
    assert.equal((issues[0].error as NodeJS.ErrnoException).code, 'EACCES');
    assert.equal(fs.readFileSync(join(dir, 'workspaces.json'), 'utf8'), serialized);
  } finally {
    fs.realpathSync = original;
    syncBuiltinESMExports();
    assert.equal(dirname(base), fs.realpathSync(tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('missing boards remain registered and are offered for recovery retry', () => {
  const { base, dir, bad, good, serialized } = fixture();
  const issues: Array<{ root: string; error: unknown }> = [];
  try {
    fs.unlinkSync(join(bad, 'index.json'));
    const loaded = (registry.loadManagedWorkspaces as any)(dir, (root: string, error: unknown) => issues.push({ root, error }));
    assert.deepEqual(loaded, [fs.realpathSync(good)]);
    assert.deepEqual(issues, [{ root: bad, error: null }]);
    assert.equal(fs.readFileSync(join(dir, 'workspaces.json'), 'utf8'), serialized);
  } finally {
    assert.equal(dirname(base), fs.realpathSync(tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('unavailable boards retry with bounded backoff and are restored when accessible', () => {
  let clock = 0;
  const attempts: string[] = [];
  const recovered: string[] = [];
  const diagnostics: Array<{ root: string; kind: string }> = [];
  const available = new Set<string>();
  const queue = (registry as any).createWorkspaceRecoveryQueue({
    now: () => clock,
    delayMs: 60,
    maxDelayMs: 240,
    maxPerTick: 2,
    probe: (root: string) => { attempts.push(root); return available.has(root) ? `${root}-canonical` : null; },
    onDiagnostic: (root: string, kind: string) => diagnostics.push({ root, kind }),
  });
  for (const root of ['a', 'b', 'c']) queue.remember(root, null);
  assert.equal(queue.size(), 3);
  assert.equal(queue.retry((root: string) => recovered.push(root)).attempted, 0);
  clock = 60;
  assert.equal(queue.retry((root: string) => recovered.push(root)).attempted, 2);
  assert.deepEqual(attempts, ['a', 'b']);
  clock = 61;
  assert.equal(queue.retry((root: string) => recovered.push(root)).attempted, 1);
  available.add('a');
  clock = 179;
  assert.equal(queue.retry((root: string) => recovered.push(root)).attempted, 0);
  clock = 180;
  assert.equal(queue.retry((root: string) => recovered.push(root)).recovered, 1);
  assert.deepEqual(recovered, ['a-canonical']);
  assert.equal(queue.size(), 2);
  assert.equal(diagnostics.filter(x => x.root === 'a' && x.kind === 'recovered').length, 1);
});

test('an unreadable registry is diagnosed and never silently treated as empty', () => {
  const { base, dir, serialized } = fixture();
  const file = join(dir, 'workspaces.json');
  const oldExists = fs.existsSync;
  const oldRead = fs.readFileSync;
  try {
    fs.existsSync = ((value: fs.PathLike) => resolve(String(value)) === resolve(file) ? false : oldExists(value)) as typeof fs.existsSync;
    fs.readFileSync = ((value: fs.PathOrFileDescriptor, ...args: any[]) => {
      if (typeof value === 'string' && resolve(value) === resolve(file)) {
        throw Object.assign(new Error('simulated registry access denial'), { code: 'EACCES' });
      }
      return (oldRead as any)(value, ...args);
    }) as typeof fs.readFileSync;
    syncBuiltinESMExports();
    assert.throws(() => registry.loadManagedWorkspaces(dir), /registry unreadable \(original preserved\).*EACCES|registry unreadable \(original preserved\).*access denial/);
  } finally {
    fs.existsSync = oldExists;
    fs.readFileSync = oldRead;
    syncBuiltinESMExports();
    assert.equal(fs.readFileSync(file, 'utf8'), serialized);
    assert.equal(dirname(base), fs.realpathSync(tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('host recovery restores healthy and unreadable-state boards, but preserves stopped state', () => {
  const source = fs.readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('  const apKnownRoots = new Set();');
  const end = source.indexOf('  const enrollManagedRoot = (root) => {', start);
  assert.ok(start >= 0 && end > start);
  const issues: string[] = [];
  const later = ['restored', 'stopped', 'corrupt'];
  const env = {
    createWorkspaceRecoveryQueue: () => ({
      remember: (root: string) => issues.push(root),
      retry: (onRecovered: (root: string) => void) => later.forEach(onRecovered),
    }),
    loadManagedWorkspaces: (_dir: unknown, onUnavailable: (root: string, error: unknown) => void) => {
      onUnavailable('temporarily-missing', null);
      return ['healthy', 'stopped', 'corrupt'];
    },
    readAutopilotState: (root: string) => {
      if (root === 'corrupt') throw new Error('state unreadable');
      if (root === 'stopped') return { shutdown: { phase: 'stopped' } };
      return { advanceMode: true };
    },
    process: { stderr: { write: () => {} } },
  };
  const run = new Function('env', `with(env){${source.slice(start, end)}\nreturn {apKnownRoots, enrolledRoots, retryUnavailableManagedRoots};}`);
  const result = run(env);
  assert.deepEqual([...result.apKnownRoots], ['healthy', 'corrupt']);
  assert.deepEqual(issues, ['temporarily-missing']);
  result.retryUnavailableManagedRoots();
  assert.deepEqual([...result.apKnownRoots], ['healthy', 'corrupt', 'restored']);
  assert.deepEqual([...result.enrolledRoots], ['healthy', 'corrupt', 'restored']);
  const timer = source.indexOf('const autopilotManagerTimer = setInterval(() => {');
  const batch = source.indexOf('const recoveryBatch = nextWorkspaceBatch(', timer);
  assert.ok(timer >= 0 && batch > timer);
  assert.match(source.slice(timer, batch), /retryUnavailableManagedRoots\(\)/);
});

test('a physically missing board is recovered after its files return', () => {
  const { base, bad } = fixture();
  let clock = 0;
  const recovered: string[] = [];
  try {
    fs.unlinkSync(join(bad, 'index.json'));
    const queue = (registry as any).createWorkspaceRecoveryQueue({ now: () => clock, delayMs: 1, maxDelayMs: 4 });
    queue.remember(bad, null);
    clock = 1;
    assert.equal(queue.retry((root: string) => recovered.push(root)).recovered, 0);
    assert.equal(queue.size(), 1);
    fs.writeFileSync(join(bad, 'index.json'), '{}\n');
    clock = 3;
    assert.equal(queue.retry((root: string) => recovered.push(root)).recovered, 1);
    assert.deepEqual(recovered, [fs.realpathSync(bad)]);
    assert.equal(queue.size(), 0);
  } finally {
    assert.equal(dirname(base), fs.realpathSync(tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('built host timer keeps healthy boards running and revisits a recovered board', async () => {
  const tempRoot = fs.realpathSync(tmpdir());
  const base = fs.mkdtempSync(join(tempRoot, 'graph-host-retry-'));
  assert.equal(dirname(base), tempRoot);
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = join(base, 'home');
  const { init } = await import('../../dist/core/ops.js');
  const { writeAutopilotState } = await import('../../dist/core/autopilot.js');
  const { apply } = await import('../../dist/index.js');
  const bad = join(base, 'bad', '.dsh-graph');
  const good = join(base, 'good', '.dsh-graph');
  for (const root of [bad, good]) {
    init(root);
    writeAutopilotState(root, { schedulerPaused: true }, { actor: 'test:fixture' });
  }
  const registryDir = join(process.env.DSH_HOME, 'graph-recovery');
  fs.mkdirSync(registryDir, { recursive: true });
  const registryFile = join(registryDir, 'workspaces.json');
  const savedRegistry = JSON.stringify({ schema: 1, roots: [bad, good] }) + '\n';
  fs.writeFileSync(registryFile, savedRegistry);
  const oldRealpath = fs.realpathSync;
  const oldRead = fs.readFileSync;
  const oldSetInterval = globalThis.setInterval;
  const oldClearInterval = globalThis.clearInterval;
  const oldNow = Date.now;
  let accessDenied = true;
  let clock = oldNow();
  let goodReads = 0;
  let badReads = 0;
  const intervals: Array<{ source: string; ms: number; fn: () => void; unref: () => void }> = [];
  const disposers: Array<() => void> = [];
  try {
    fs.realpathSync = ((value: fs.PathLike, ...args: any[]) => {
      if (accessDenied && resolve(String(value)) === resolve(bad)) {
        throw Object.assign(new Error('simulated EACCES'), { code: 'EACCES' });
      }
      return (oldRealpath as any)(value, ...args);
    }) as typeof fs.realpathSync;
    fs.readFileSync = ((value: fs.PathOrFileDescriptor, ...args: any[]) => {
      if (typeof value === 'string' && resolve(value) === resolve(join(good, 'autopilot.json'))) goodReads++;
      if (typeof value === 'string' && resolve(value) === resolve(join(bad, 'autopilot.json'))) badReads++;
      return (oldRead as any)(value, ...args);
    }) as typeof fs.readFileSync;
    syncBuiltinESMExports();
    Date.now = () => clock;
    globalThis.setInterval = ((fn: Function, ms: number, ...args: any[]) => {
      const timer = { source: String(fn), ms, fn: () => fn(...args), unref: () => {} };
      intervals.push(timer);
      return timer;
    }) as any;
    globalThis.clearInterval = (() => {}) as any;
    const ctx: any = {
      get: () => undefined,
      effect: (fn: Function) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose; },
      tools: { register: () => () => {}, get: () => ({}) },
    };
    apply(ctx, { root: good });
    const timers = intervals.filter(timer => timer.source.includes('const recoveryBatch = nextWorkspaceBatch'));
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 60_000);
    goodReads = 0; badReads = 0;
    timers[0].fn();
    assert.ok(goodReads > 0);
    assert.equal(badReads, 0);
    accessDenied = false;
    clock += 60_001;
    goodReads = 0; badReads = 0;
    timers[0].fn();
    assert.ok(badReads > 0);
    assert.equal(fs.readFileSync(registryFile, 'utf8'), savedRegistry);
  } finally {
    for (const dispose of disposers.reverse()) { try { dispose(); } catch {} }
    Date.now = oldNow;
    globalThis.setInterval = oldSetInterval;
    globalThis.clearInterval = oldClearInterval;
    fs.realpathSync = oldRealpath;
    fs.readFileSync = oldRead;
    syncBuiltinESMExports();
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    assert.equal(dirname(base), fs.realpathSync(tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  }
});
