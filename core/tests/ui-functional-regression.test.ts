import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const client = new URL('../../dsh-graph-host/lib/client/', import.meta.url);
test('托管面板版本列表使用宿主已注册的看板端点', () => {
  const host = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const routes = new Set([...host.matchAll(/path:\s*["']([^"']+)["']/g)].map(m => m[1]));
  const block = source('autopilot').split('fetch(').find(part => part.includes('const vs = [];'));
  const endpoint = block?.match(/^"([^"]+)\?workspace="/)?.[1];
  assert(endpoint, 'version list fetch must exist');
  assert(routes.has(endpoint), 'version list endpoint must be registered: ' + endpoint);
});
function source(module: string) { return readFileSync(new URL(module + '.js', client), 'utf8'); }
function declaration(module: string, name: string) {
  const text = source(module);
  const ast = ts.createSourceFile(module + '.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert(found, name + ' must exist');
  return found.getText(ast);
}

function harness(code: string, component: string, initialProps: any, extra: any = {}) {
  const slots: any[] = [], effects: (() => void)[] = [], requests: any[] = [];
  const storage = new Map<string, string>();
  let cursor = 0, props = initialProps;
  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter(x => x != null && x !== false) });
  const React = {
    useState(initial: any) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (next: any) => slots[i] = typeof next === 'function' ? next(slots[i]) : next];
    },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useCallback(fn: any, deps: any[]) {
      const i = cursor++;
      if (!slots[i] || deps.some((x, j) => x !== slots[i].deps[j])) slots[i] = { fn, deps };
      return slots[i].fn;
    },
    useEffect(fn: any, deps?: any[]) {
      const i = cursor++, old = slots[i];
      if (!old || !deps || deps.some((x, j) => x !== old.deps[j])) {
        slots[i] = { deps, cleanup: old?.cleanup };
        effects.push(() => { old?.cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const env: any = {
    React, h, S: {}, dgOverlay: (p: any, ...c: any[]) => h('overlay', p, ...c),
    dgT: (key: string) => key, useLocaleRevision: () => {}, useBackdropClose: () => ({}),
    useBoundSession: () => ({ session: null }), showToast: () => {},
    formatWorktreeReason: (x: string) => x, currentWorkspace: () => 'A',
    graphUrl: (p: string, _params?: any, ws?: string) => p + '?workspace=' + (ws ?? 'A'),
    window: { confirm: () => true, dispatchEvent: () => {} }, Event: class {},
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) },
    setInterval: () => 0, clearInterval: () => {},
    fetch: (url: any, options: any) => new Promise((resolve, reject) => requests.push({
      url, body: options?.body ? JSON.parse(options.body) : null,
      resolve: (data: any, status = 200) => resolve({ ok: status < 400, status, json: async () => data }), reject,
    })), ...extra,
  };
  const Component = new Function(...Object.keys(env), code + '\nreturn ' + component + ';')(...Object.values(env));
  const render = (next = props) => {
    props = next; cursor = 0; const tree = Component(props);
    while (effects.length) effects.shift()!();
    return tree;
  };
  const nodes = (tree: any): any[] => !tree || typeof tree !== 'object' ? [] : [tree, ...(tree.children ?? []).flatMap(nodes)];
  const text = (tree: any): string => typeof tree === 'string' ? tree : (tree?.children ?? []).map(text).join('');
  return { render, requests, storage, nodes, text, settle: () => new Promise(resolve => setImmediate(resolve)) };
}

test('Windows drive cwd resolves without a workspace mapping', () => {
  const resolve = new Function('sessionsRt', 'workspacesRt', 'appCtx', 'viewedSessionId',
    'let lastGoodWorkspace=null;function setLastGoodWorkspace(ws){lastGoodWorkspace=ws;}function catalogParentIndex(){return new Map();}' +
    declaration('plugin', 'resolveWorkspaceOfSession') + ';return resolveWorkspaceOfSession;')(
      { list: { getSnapshot: () => ({ byId: { s: { cwd: 'D:\\Work' } } }) } }, null, null, null);
  assert.equal(resolve('s'), 'D:/Work');
  assert.equal(resolve('unknown'), null);
});

test('Windows child worktree resolves to the longest matching workspace root', () => {
  const resolve = new Function('sessionsRt', 'workspacesRt', 'appCtx', 'viewedSessionId',
    'function setLastGoodWorkspace(){}function catalogParentIndex(){return new Map();}' + declaration('plugin', 'resolveWorkspaceOfSession') + ';return resolveWorkspaceOfSession;')(
      { list: { getSnapshot: () => ({ byId: { c: { parentId: 'p', cwd: 'd:\\Work\\nested\\.worktrees\\attempt' } } }) } },
      { list: { getSnapshot: () => ({ items: [{ path: 'D:/Work' }, { path: 'D:/Work/nested' }] }) } }, null, null);
  assert.equal(resolve('c'), 'D:/Work/nested');
});

test('UNC session cwd is normalized while relative Windows paths remain untrusted', () => {
  const snap: any = { byId: { s: { cwd: '\\\\server\\share\\project\\' } } };
  const resolve = new Function('sessionsRt', 'workspacesRt', 'appCtx', 'viewedSessionId',
    'function setLastGoodWorkspace(){}function catalogParentIndex(){return new Map();}' + declaration('plugin', 'resolveWorkspaceOfSession') + ';return resolveWorkspaceOfSession;')(
      { list: { getSnapshot: () => snap } }, null, null, null);
  assert.equal(resolve('s'), '//server/share/project');
  snap.byId.s.cwd = 'D:relative'; assert.equal(resolve('s'), null);
});

const checklistProps = { goalId: 'g-001', crit: '1. checked', status: 'review', workspace: 'B' };
test('criteria synchronization uses its own workspace and waits before requesting review', async () => {
  const a = harness(source('goal-actions'), 'CriteriaChecklist', checklistProps);
  a.nodes(a.render()).find(n => n.type === 'input' && n.props.type === 'checkbox').props.onChange();
  await a.settle();
  assert.equal(a.requests.length, 1, 'accept must wait for successful synchronization');
  assert.equal(new URL(a.requests[0].url, 'http://test').searchParams.get('workspace'), 'B');
  a.requests[0].resolve({ ok: true }); await a.settle();
  assert.equal(a.requests.length, 2);
  a.requests[1].resolve({ pending: true, goal: 'g-001' }); await a.settle();
  assert(a.text(a.render()).includes('等待主管复核'));
  assert(!a.text(a.render()).includes('进入交付'));
});

test('failed criteria synchronization does not trigger review and is visible', async () => {
  const a = harness(source('goal-actions'), 'CriteriaChecklist', checklistProps);
  a.nodes(a.render()).find(n => n.type === 'input').props.onChange(); await a.settle();
  a.requests[0].resolve({ error: 'storage unavailable' }, 500); await a.settle();
  assert.equal(a.requests.length, 1);
  assert(a.text(a.render()).includes('storage unavailable'));
});

test('malformed saved checklist data does not crash rendering', () => {
  const a = harness(source('goal-actions'), 'CriteriaChecklist', checklistProps);
  a.storage.set('dsh-graph.crit.g-001', '{}');
  assert.doesNotThrow(() => a.render());
});

test('criteria modal ignores replies belonging to a previous goal', async () => {
  const a = harness(source('criteria-modal'), 'CriteriaModal', { goalId: 'one' });
  a.render(); a.render({ goalId: 'two' });
  a.requests[1].resolve({ criteria_items: ['1. new'], meta: { title: 'two' } }); await a.settle();
  a.requests[0].resolve({ criteria_items: ['1. stale'], meta: { title: 'one' } }); await a.settle();
  assert.equal(a.nodes(a.render()).find(n => n.type === 'input').props.value, 'new');
});

test('criteria modal blocks editing and closing while a save is pending', async () => {
  let closed = 0;
  const props = { goalId: 'one', onClose: () => closed++ };
  const a = harness(source('criteria-modal'), 'CriteriaModal', props);
  a.render(); a.requests[0].resolve({ criteria_items: ['1. old'], meta: {} }); await a.settle();
  a.nodes(a.render()).find(n => n.type === 'button' && a.text(n) === 'criteria.saveBtn').props.onClick();
  const tree = a.render();
  assert(a.nodes(tree).filter(n => n.type === 'input').every(n => n.props.disabled));
  a.nodes(tree).find(n => n.props.className === 'dg-close').props.onClick();
  assert.equal(closed, 0);
  a.requests[1].resolve({ ok: true }); await a.settle(); assert.equal(closed, 1);
});

test('goal modal cannot replace the current goal with an old polling reply', async () => {
  const body = declaration('goal-modal', 'GoalModal');
  const prefix = body.slice(0, body.indexOf('// g-219：删除卡片后')) + 'return state;}';
  const a = harness(prefix, 'GoalModal', { id: 'one' });
  a.render(); a.render({ id: 'two' });
  a.requests[1].resolve({ meta: {}, title: 'new' }); await a.settle();
  a.requests[0].resolve({ meta: {}, title: 'stale' }); await a.settle();
  assert.equal(a.render().data.title, 'new');
});

test('worktree cleanup handles a rejected network request and reports it', async () => {
  const a = harness(declaration('goal-modal', 'WorktreeCandidates'), 'WorktreeCandidates', { goalId: 'g-001' });
  a.render(); a.requests[0].resolve({ worktrees: [{ id: 'w', status: 'candidate', path: 'temp' }] }); await a.settle();
  const pending = a.nodes(a.render()).find(n => n.type === 'button').props.onClick();
  a.requests[1].reject(new Error('network down'));
  await assert.doesNotReject(async () => { await pending; }); await a.settle();
  assert(a.text(a.render()).includes('network down'));
});

test('batch accept rejects an HTTP error even when the body claims success', async () => {
  const run = new Function('fetch', 'graphUrl', declaration('batch-accept', 'runBatchAccept') + ';return runBatchAccept;')(
    async () => ({ ok: false, status: 500, json: async () => ({ ok: true }) }), (p: string) => p);
  const result = await run(['g-001']);
  assert.equal(result.ok.length, 0); assert.equal(result.failed.length, 1);
});

test('batch accept deduplicates goals and rejects an invalid concurrency setting', async () => {
  let calls = 0;
  const run = new Function('fetch', 'graphUrl', declaration('batch-accept', 'runBatchAccept') + ';return runBatchAccept;')(
    async () => { calls++; return { ok: true, status: 200, json: async () => ({ pending: true }) }; }, (p: string) => p);
  const result = await run(['g-001', 'g-001']); assert.equal(result.ok.length, 1); assert.equal(calls, 1);
  await assert.rejects(() => run(['g-002'], { concurrency: NaN }));
});

test('settings reads the explicit workspace and ignores an older workspace response', async () => {
  const body = declaration('settings-modal', 'SettingsModal');
  const prefix = body.slice(0, body.indexOf('const backdropGuard = useBackdropClose(requestClose);')) + 'return {form,mgr,loading};}';
  const a = harness(prefix, 'SettingsModal', { workspace: 'B' }, {
    settingsModalModeInstanceSeq: 0, getRefreshInterval: () => 15, useLiveDisplayEnabled: () => false,
    loadHostCatalog: async () => ({}), gConnectionApi: {}, normalizeSettingsDraft: (x: any) => x,
  });
  a.render();
  const first = a.requests.find(x => x.url.includes('/settings'));
  assert.equal(new URL(first.url, 'http://test').searchParams.get('workspace'), 'B');
  a.render({ workspace: 'C' });
  const newer = a.requests.filter(x => x.url.includes('/settings'))[1];
  assert(newer, 'workspace changes must reload settings');
  newer.resolve({ executor: { model: 'new-C' } }); await a.settle();
  first.resolve({ executor: { model: 'old-B' } }); await a.settle();
  assert.equal(a.render().form.executor.model, 'new-C');
});

test('shared card creation cannot submit twice before the first response', () => {
  const a = harness(source('shared-panel'), 'SharedCardsModal', { goals: [], sharedCards: [] });
  const tree = a.render();
  a.nodes(tree).find(n => n.type === 'input' && n.props.onChange).props.onChange({ target: { value: 'new card' } });
  const button = a.nodes(a.render()).find(n => n.type === 'button' && a.text(n) === 'shared.createBtn');
  assert(button, 'create button exists'); button.props.onClick(); button.props.onClick();
  assert.equal(a.requests.length, 1);
});
