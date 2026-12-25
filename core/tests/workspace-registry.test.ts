import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { registerManagedWorkspace, loadManagedWorkspaces, nextWorkspaceBatch, workspaceRegistryDir } from '../workspace-registry.ts';
import { init } from '../ops.ts';

const exec = promisify(execFile);
const hostSource = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
function terminalPredicate() {
  const start = hostSource.indexOf('  const terminalManagedState = ');
  const end = hostSource.indexOf('\n  try {', start);
  assert.ok(start >= 0 && end > start);
  return new Function(hostSource.slice(start, end) + '\nreturn terminalManagedState;')();
}
test('显式登记跨真实进程恢复，并发登记不丢失；不修改工作区模式', async () => {
  const base = mkdtempSync(join(tmpdir(), 'graph-registry-'));
  try {
    const registry = join(base, 'registry');
    const roots = Array.from({ length: 6 }, (_, index) => join(base, String(index), '.dsh-graph'));
    for (const root of roots) { init(root); writeFileSync(join(root, 'project.yaml'), 'paused: true\n'); }
    const module = pathToFileURL(join(import.meta.dirname, '..', 'workspace-registry.ts')).href;
    await Promise.all(roots.map(root => exec(process.execPath, ['--input-type=module', '-e',
      `import {registerManagedWorkspace} from ${JSON.stringify(module)}; registerManagedWorkspace(${JSON.stringify(root)},${JSON.stringify(registry)});`])));
    registerManagedWorkspace(roots[0], registry);
    const restored = await exec(process.execPath, ['--input-type=module', '-e',
      `import {loadManagedWorkspaces} from ${JSON.stringify(module)};console.log(JSON.stringify(loadManagedWorkspaces(${JSON.stringify(registry)})));`]);
    assert.deepEqual(JSON.parse(restored.stdout).sort(), roots.map(root => realpathSync(root)).sort());
    assert.equal(JSON.parse(readFileSync(join(registry, 'workspaces.json'), 'utf8')).roots.length, 6);
    for (const root of roots) assert.equal(readFileSync(join(root, 'project.yaml'), 'utf8'), 'paused: true\n');
    rmSync(roots[1], { recursive: true });
    assert.equal(loadManagedWorkspaces(registry).length, 5, 'missing boards are skipped, never initialized');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('损坏名单明确诊断并保留原文件；新工作区与其他DSH_HOME隔离', () => {
  const base = mkdtempSync(join(tmpdir(), 'graph-registry-corrupt-'));
  try {
    assert.deepEqual(loadManagedWorkspaces(join(base, 'other-home')), []);
    assert.equal(workspaceRegistryDir(base), join(base, 'graph-recovery'));
    const root = join(base, 'board'); init(root);
    for (const text of ['{bad', '{"schema":2,"roots":[]}', '{"schema":1,"roots":["relative"]}']) {
      writeFileSync(join(base, 'workspaces.json'), text);
      assert.throws(() => loadManagedWorkspaces(base), /original preserved/);
      assert.throws(() => registerManagedWorkspace(root, base), /original preserved/);
      assert.equal(readFileSync(join(base, 'workspaces.json'), 'utf8'), text);
    }
    assert.throws(() => registerManagedWorkspace(join(base, 'not-a-board'), base), /existing absolute/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('超过五个工作区轮转处理；暂停工作区在恢复和自愈前退出', () => {
  const roots = new Set(Array.from({ length: 12 }, (_, index) => String(index)));
  let cursor = 0; const visited = new Set<string>();
  for (let i = 0; i < 3; i++) { const batch = nextWorkspaceBatch(roots, cursor); cursor = batch.cursor; batch.roots.forEach(root => visited.add(root)); }
  assert.equal(visited.size, 12);
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('      const recoveryBatch = nextWorkspaceBatch(');
  const end = source.indexOf('          try { flushManagerTurns', start);
  assert.ok(start > 0 && end > start);
  const tickPrefix = source.slice(start, end);
  const seen: string[] = [];
  new Function('env', 'with(env){' + tickPrefix + 'seen.push(r); } catch(error){throw error;} }}')({
    nextWorkspaceBatch, apKnownRoots: new Set(['paused', 'active']), recoveryCursor: 0, seen,
    terminalManagedState: terminalPredicate(),
    readAutopilotState: (root: string) => ({ schedulerPaused: root === 'paused' }),
  });
  assert.deepEqual(seen, ['active']);
  assert.match(source, /loadManagedWorkspaces\(undefined, unavailableWorkspaceRecovery\.remember\)/);
  assert.match(source, /function autopilotStart\([\s\S]*?registerManagedWorkspace\(root\)/);
});

test('恢复启动保留损坏状态诊断，终态退出；显式启用重新进入轮询', () => {
  const terminalManagedState = terminalPredicate();
  for (const phase of ['stopped', 'forced']) {
    assert.equal(terminalManagedState({ shutdown: { phase }, managerEnabled: false }), true);
  }
  for (const phase of ['draining', 'forcing', undefined]) {
    assert.equal(terminalManagedState({ shutdown: { phase } }), false);
  }
  // A legacy managerEnabled=true value is stale persistence and must not
  // reopen a terminal shutdown. Only an explicit mode opt-in can do that.
  assert.equal(terminalManagedState({ shutdown: { phase: 'stopped' }, managerEnabled: true }), true);
  for (const flags of [{ advanceMode: true }, { steward: { enabled: true } }]) {
    assert.equal(terminalManagedState({ shutdown: { phase: 'stopped' }, ...flags }), false);
  }
  const apKnownRoots = new Set<string>();
  const enrolledRoots = new Set<string>();
  const states: Record<string, any> = {
    stopped: { shutdown: { phase: 'stopped' } },
    active: { advanceMode: true },
    draining: { shutdown: { phase: 'draining' } },
  };
  const start = hostSource.indexOf('    for (const root of loadManagedWorkspaces(undefined, unavailableWorkspaceRecovery.remember))');
  const end = hostSource.indexOf('\n  } catch (error)', start);
  assert.ok(start >= 0 && end > start);
  new Function('env', 'with(env){' + hostSource.slice(start, end) + '}')({
    apKnownRoots, enrolledRoots, terminalManagedState, unavailableWorkspaceRecovery: { remember: () => {} },
    loadManagedWorkspaces: () => ['stopped', 'active', 'draining', 'corrupt'],
    readAutopilotState: (root: string) => { if (root === 'corrupt') throw Error('unreadable'); return states[root]; },
  });
  assert.deepEqual([...apKnownRoots], ['active', 'draining', 'corrupt']);

  const enableStart = hostSource.indexOf('  const enrollManagedRoot = ');
  const enableEnd = hostSource.indexOf('\n  const managerChildren', enableStart);
  assert.ok(enableStart >= 0 && enableEnd > enableStart);
  const registered: string[] = [];
  const enable = new Function('env', 'with(env){' + hostSource.slice(enableStart, enableEnd) + '\nreturn writeAutopilotState;}')({
    apKnownRoots, enrolledRoots,
    registerManagedWorkspace: (root: string) => registered.push(root),
    persistAutopilotState: (root: string, patch: any) => Object.assign(states[root], patch),
  });
  enable('stopped', { advanceMode: true, shutdown: null });
  assert.equal(apKnownRoots.has('stopped'), true);
  assert.deepEqual(registered, ['stopped']);
  assert.equal(terminalManagedState(states.stopped), false);
});
