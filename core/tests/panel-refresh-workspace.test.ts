import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.DSH_GRAPH_PANEL_SOURCE ?? new URL('../../dsh-graph-host/lib/client/autopilot.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('function apUseRequestScope('), source.indexOf('function apLoadLaneData('));
const panel = source.slice(source.indexOf('function AutopilotPanel('), source.indexOf('  React.useEffect(() => { load(); }, [load]);')) + '\nreturn {load};\n}';

function harness() {
  const slots: any[] = [], effects: Function[] = [], requests: any[] = [], timers: Function[] = [];
  let cursor = 0;
  const changed = (a: any[], b: any[]) => a.length !== b.length || a.some((value, index) => value !== b[index]);
  const React = {
    useRef(initial: any) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useState(initial: any) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next: any) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useMemo(make: Function, deps: any[]) {
      const index = cursor++;
      if (!slots[index] || changed(deps, slots[index].deps)) slots[index] = { value: make(), deps };
      return slots[index].value;
    },
    useCallback(fn: Function, deps: any[]) { return this.useMemo(() => fn, deps); },
    useEffect(fn: Function, deps: any[]) {
      const index = cursor++, previous = slots[index];
      if (!previous || changed(deps, previous.deps)) {
        const record = slots[index] = { deps, cleanup: undefined };
        effects.push(() => { previous?.cleanup?.(); record.cleanup = fn(); });
      }
    },
  };
  const fetch = (url: string, options: any) => new Promise(resolve => requests.push({
    url, workspace: new URL(url, 'http://test').searchParams.get('workspace') ?? JSON.parse(options?.body ?? '{}').workspace,
    resolve: () => resolve({ ok: true, json: async () => ({ ok: true, agents: [], state: {} }) }),
  }));
  const create = new Function('React', 'fetch', 'document', 'setInterval', 'clearInterval', 'setTimeout',
    'let apPanelWorkspace=null,apNoticeSink=null; const apUsePersistedState=(key,initial)=>React.useState(initial);\n' + helpers + panel + ';return AutopilotPanel;')(
    React, fetch, { visibilityState: 'visible' }, () => 1, () => {}, (fn: Function) => { timers.push(fn); return timers.length; });
  const render = (workspace: string | null) => {
    cursor = 0;
    const value = create({ workspace });
    while (effects.length) effects.shift()!();
    return value;
  };
  const reads = () => requests.filter(request => !request.url.startsWith('/api/dsh-graph/agents'));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { render, requests, reads, settle, flushTimers() { const current = timers.splice(0); current.forEach(fn => fn()); } };
}

test('a pending workspace refresh cannot prevent the next workspace loading', () => {
  const h = harness();
  h.render('A').load();
  assert.equal(h.reads().length, 5);
  h.render('B').load();
  assert.equal(h.reads().filter(request => request.workspace === 'B').length, 5);
});

test('settling an obsolete workspace cannot strand the new refresh gate', async () => {
  const h = harness();
  h.render('A').load();
  const oldRequests = [...h.requests];
  const b = h.render('B');
  oldRequests.forEach(request => request.resolve());
  await h.settle();
  b.load();
  assert.equal(h.reads().filter(request => request.workspace === 'B').length, 5);
});

test('an obsolete queued callback cannot dispatch requests into its old workspace', async () => {
  const h = harness();
  const a = h.render('A');
  a.load(); a.load();
  h.requests.forEach(request => request.resolve());
  await h.settle();
  h.render('B');
  h.flushTimers();
  assert.equal(h.reads().filter(request => request.workspace === 'A').length, 5);
});

test('repeated refreshes in one workspace still coalesce into one follow-up', async () => {
  const h = harness();
  const a = h.render('A');
  a.load(); a.load(); a.load();
  assert.equal(h.reads().length, 5);
  h.requests.forEach(request => request.resolve());
  await h.settle(); h.flushTimers();
  assert.equal(h.reads().length, 10);
});

test('agent statistics for the next workspace do not wait for the previous poll', () => {
  const h = harness();
  h.render('A'); h.render('B');
  assert.deepEqual(h.requests.map(request => request.workspace), ['A', 'B']);
});

test('a late old completion cannot release the new workspace request slot', async () => {
  const h = harness();
  h.render('A').load();
  const oldRequests = [...h.requests];
  const b = h.render('B'); b.load();
  oldRequests.forEach(request => request.resolve());
  await h.settle(); b.load();
  assert.equal(h.reads().filter(request => request.workspace === 'B').length, 5);
  h.requests.filter(request => request.workspace === 'B').forEach(request => request.resolve());
  await h.settle(); h.flushTimers();
  assert.equal(h.reads().filter(request => request.workspace === 'B').length, 10);
});

test('returning to a workspace creates a fresh gate while its old request is pending', () => {
  const h = harness();
  h.render('A').load(); h.render('B').load(); h.render('A').load();
  assert.equal(h.reads().filter(request => request.workspace === 'A').length, 10);
  assert.equal(h.reads().filter(request => request.workspace === 'B').length, 5);
});
