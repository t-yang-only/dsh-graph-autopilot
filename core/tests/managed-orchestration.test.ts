import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, countAutoAdoptedGoals } from '../../dist/index.js';
import { init, claimSupervisor, readSupervisorSession, createGoal, findGoalFile, loadGoal, saveGoal, setCriteria, transition } from '../ops.ts';
import { saveRecommendations, adoptRecommendations, writeAutopilotState, readAutopilotState, readRecommendations, scanRecommendations, matchLaneForText, applyManagerResult, listLinks, ensureDependencyLinks, selfHealCriteriaGaps, ensureDerivedLinks, extractManagerPayload, buildManagerPrompt, listBlockedGoals } from '../autopilot.ts';
import { readEvents } from '../events.ts';

test('blocked goals are skipped before dispatch so stale retry suppression cannot be bypassed', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  assert.match(source, /candidateStatus\s*=\s*String\(loadGoal\(findGoalFile\(root, candidate\)\)\.meta\?\.status/);
  assert.match(source, /event:\s*"autopilot\.blocked_goal_skipped"/);
  assert.match(source, /goal-is-blocked/);
});

test('active execution lease prevents a second dispatch through the HTTP run route', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-lease-admission-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  saveRecommendations(root, [{ title: 'Lease guarded task', type: 'task', description: 'Verify the execution lease admission.', criteria: ['Only one execution starts'], reason: 'test', score: 1 }], { actor: 'test' });
  const { created } = adoptRecommendations(root, [1], { version: 'V0.1', actor: 'test' });
  writeFileSync(join(root, 'autopilot-leases.json'), JSON.stringify({ leases: [{ goalId: created[0].id, state: 'active', childId: 'live-executor' }] }));
  const routes = new Map<string, any>();
  const disposers: any[] = [];
  let starts = 0;
  apply({
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => id === 'live-executor' ? { id, running: true } : undefined };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return { list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }), startContinuable: async () => { starts++; return { childId: 'duplicate' }; } };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  try {
    const listeners: Record<string, Function> = {};
    let status = 0, body: any;
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/run').handler(req, res);
    listeners.data(JSON.stringify({ version: 'V0.1' })); listeners.end();
    await done;
    assert.equal(status, 400, JSON.stringify(body));
    assert.match(body.error, /已有活动执行占位/);
    assert.equal(starts, 0);
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
  }
});

test('manager requests share an in-flight start, reuse live child and retry a disappeared child', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-admission-'));
  const root = join(workspace, '.dsh-graph');
  init(root); claimSupervisor(root, 'supervisor', 'test');
  const routes = new Map<string, any>();
  const live = new Map<string, any>([['supervisor', { id: 'supervisor' }]]);
  let starts = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const disposers: any[] = [];
  apply({
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => live.get(id) };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return {
        list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }),
        async startContinuable() {
          const id = 'manager-' + ++starts; started(); await gate;
          live.set(id, { id, running: true }); return { childId: id };
        },
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  const invoke = () => {
    const listeners: Record<string, Function> = {};
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    let status = 0, body: any;
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/manager').handler(req, res);
    listeners.data(JSON.stringify({ action: 'run' })); listeners.end();
    return Promise.resolve(done).then(() => { assert.equal(status, 200, JSON.stringify(body)); return body; });
  };
  try {
    const first = invoke(); await entered;
    const second = invoke(); release();
    const results = await Promise.all([first, second]);
    assert.equal(starts, 1);
    assert.equal(results[0].child_id, results[1].child_id);
    assert.equal((await invoke()).child_id, results[0].child_id);
    assert.equal(starts, 1);
    live.delete(results[0].child_id);
    assert.equal((await invoke()).child_id, 'manager-2');
    assert.equal(starts, 2);
  } finally {
    release(); for (const disposer of disposers) if (typeof disposer === 'function') disposer();
  }
});

test('manager recovery rebinds a stale supervisor to a live root agent in the same workspace', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-rebind-'));
  const root = join(workspace, '.dsh-graph');
  init(root); claimSupervisor(root, 'old-supervisor', 'test');
  const routes = new Map<string, any>();
  const live = new Map<string, any>([['new-supervisor', {
    id: 'new-supervisor',
    session: { id: 'new-supervisor', header: { cwd: workspace } },
    running: true,
  }]]);
  let starts = 0;
  const disposers: any[] = [];
  apply({
    get(name: string) {
      if (name === 'agents') return {
        get: (id: string) => live.get(id),
        list: () => [...live.values()],
        roots: () => [...live.values()],
      };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return {
        list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async ({ request }: any) => {
          assert.equal(request?.parent?.id, 'new-supervisor');
          starts++;
          const id = 'manager-' + starts;
          live.set(id, { id, running: true });
          return { childId: id };
        },
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  try {
    const listeners: Record<string, Function> = {};
    let status = 0, body: any;
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/manager').handler(req, res);
    listeners.data(JSON.stringify({ action: 'run' })); listeners.end();
    await done;
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.child_id, 'manager-1');
    assert.equal(readSupervisorSession(root), 'new-supervisor');
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
  }
});

test('manager recovery resumes a persisted supervisor after DSH restart before scanning live roots', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-resume-'));
  const root = join(workspace, '.dsh-graph');
  init(root); claimSupervisor(root, 'persisted-supervisor', 'test');
  writeFileSync(join(root, 'project.yaml'), [
    'executor:',
    '  provider: test-provider',
    '  model: test-model',
    '  reasoning_effort: high',
    'supervisor:',
    '  session: persisted-supervisor',
    '',
  ].join('\n'));
  const routes = new Map<string, any>();
  const live = new Map<string, any>();
  const resumedAgent = {
    id: 'persisted-supervisor',
    session: { id: 'persisted-supervisor', header: { cwd: workspace } },
    running: true,
  };
  let resumeCalls = 0;
  let resumeOptions: any = null;
  let starts = 0;
  let disposed = 0;
  const disposers: any[] = [];
  apply({
    get(name: string) {
      if (name === 'agents') return {
        get: (id: string) => live.get(id),
        list: () => [...live.values()],
        roots: () => [],
        resume: async (options: any) => {
          const { resumeSessionId } = options;
          resumeCalls++;
          resumeOptions = options;
          assert.equal(resumeSessionId, 'persisted-supervisor');
          live.set(resumeSessionId, resumedAgent);
          return { agent: resumedAgent, dispose: async () => { disposed++; live.delete(resumeSessionId); } };
        },
      };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return {
        list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async ({ request }: any) => {
          assert.equal(request?.parent?.id, 'persisted-supervisor');
          const id = 'manager-' + ++starts;
          live.set(id, { id, running: true });
          return { childId: id };
        },
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  try {
    const listeners: Record<string, Function> = {};
    let status = 0, body: any;
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/manager').handler(req, res);
    listeners.data(JSON.stringify({ action: 'run' })); listeners.end();
    await done;
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.child_id, 'manager-1');
    assert.equal(resumeCalls, 1);
    assert.deepEqual(resumeOptions?.agentOptions, {
      provider: 'test-provider',
      model: 'test-model',
      reasoningEffort: 'high',
    });
    assert.equal(readSupervisorSession(root), 'persisted-supervisor');
    assert.ok(readFileSync(join(root, 'events.jsonl'), 'utf8').includes('supervisor.resumed'));
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(disposed, 1);
  }
});

for (const mode of ['workspace', 'default'] as const) test(`manager recovery resolves ${mode} model routing before resuming the supervisor`, async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-resume-'));
  const root = join(workspace, '.dsh-graph');
  init(root); claimSupervisor(root, 'persisted-supervisor', 'test');
  if (mode !== 'default') writeAutopilotState(root, { modelRoutes: { execution: mode === 'workspace' ? { backend: 'host', provider: 'test-provider', model: 'test-model', reasoning_effort: 'high' } : { backend: 'codex', model: 'external-model' } } });
  const routes = new Map<string, any>();
  const live = new Map<string, any>();
  const resumedAgent = {
    id: 'persisted-supervisor',
    session: { id: 'persisted-supervisor', header: { cwd: workspace } },
    running: true,
  };
  let resumeCalls = 0;
  let resumeOptions: any = null;
  let starts = 0;
  let disposed = 0;
  const disposers: any[] = [];
  apply({
    get(name: string) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test-provider', model: 'test-model', reasoningEffort: 'high' }) }; 
      if (name === 'llm') return { listProviders: () => [{id:'test-provider'}], listModels: async () => [{id:'test-model'}], resolveModelInfo: async () => ({reasoning:{efforts:[{id:'high',name:'High'}]}}) }; 
      if (name === 'agents') return {
        get: (id: string) => live.get(id),
        list: () => [...live.values()],
        roots: () => [],
        resume: async (options: any) => {
          const { resumeSessionId } = options;
          resumeCalls++;
          resumeOptions = options;
          assert.equal(resumeSessionId, 'persisted-supervisor');
          live.set(resumeSessionId, resumedAgent);
          return { agent: resumedAgent, dispose: async () => { disposed++; live.delete(resumeSessionId); } };
        },
      };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return {
        list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async ({ request }: any) => {
          assert.equal(request?.parent?.id, 'persisted-supervisor');
          const id = 'manager-' + ++starts;
          live.set(id, { id, running: true });
          return { childId: id };
        },
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  try {
    const listeners: Record<string, Function> = {};
    let status = 0, body: any;
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/manager').handler(req, res);
    listeners.data(JSON.stringify({ action: 'run' })); listeners.end();
    await done;
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.child_id, 'manager-1');
    assert.equal(resumeCalls, 1);
    assert.deepEqual(resumeOptions?.agentOptions, {
      provider: 'test-provider',
      model: 'test-model',
      reasoningEffort: 'high',
    });
    assert.equal(readSupervisorSession(root), 'persisted-supervisor');
    assert.ok(readFileSync(join(root, 'events.jsonl'), 'utf8').includes('supervisor.resumed'));
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(disposed, 1);
  }
});

test('manager wakeup uses the supervisor capability profile instead of the read-only PM profile', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-tool-filter-'));
  const root = join(workspace, '.dsh-graph');
  init(root); claimSupervisor(root, 'supervisor', 'test');
  const routes = new Map<string, any>();
  const parent = { id: 'supervisor', session: { id: 'supervisor', header: { cwd: workspace } } };
  const disposers: any[] = [];
  let request: any = null;
  apply({
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => id === 'supervisor' ? parent : undefined };
      if (name === 'tools') return { view: () => ({ restrictableNames: new Set(['graph_memory_recall']) }) };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return {
        list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async (spec: any) => {
          request = spec.request;
          return { childId: 'manager-filtered' };
        },
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  try {
    const listeners: Record<string, Function> = {};
    let status = 0;
    let body: any;
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/manager').handler(req, res);
    listeners.data(JSON.stringify({ action: 'run' })); listeners.end();
    await done;
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.child_id, 'manager-filtered');
    assert.deepEqual(request?.toolFilter, { allow: ['graph_memory_recall'] });
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
  }
});

test('manager admission rejection preserves its tool restriction and does not retry', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-filter-retry-'));
  const root = join(workspace, '.dsh-graph');
  init(root); claimSupervisor(root, 'supervisor', 'test');
  const routes = new Map<string, any>();
  const parent = { id: 'supervisor', session: { id: 'supervisor', header: { cwd: workspace } } };
  const disposers: any[] = [];
  const requests: any[] = [];
  let starts = 0;
  apply({
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => id === 'supervisor' ? parent : undefined };
      if (name === 'tools') return { view: () => ({ restrictableNames: new Set(['graph_memory_recall']) }) };
      if (name === 'webServer') return { register: (route: any) => { routes.set(route.path, route); return () => {}; } };
      if (name === 'subagents') return {
        list: () => ['spawn'], getProvider: () => ({ prepareContinuable() {} }),
        startContinuable: async (spec: any) => {
          requests.push(spec.request);
          starts += 1;
          if (starts === 1) throw new Error('tools.restrict() names unknown global tools "read", "glob"');
          return { childId: 'manager-filter-retry' };
        },
      };
    },
    effect(fn: any) { const disposer = fn(); disposers.push(disposer); return disposer; },
    tools: { register: () => () => {}, get: () => ({}) },
  } as any, { root });
  try {
    const listeners: Record<string, Function> = {};
    let status = 0;
    let body: any;
    const req: any = { method: 'POST', url: '?workspace=' + encodeURIComponent(workspace), on: (name: string, fn: Function) => { listeners[name] = fn; } };
    const res = { writeHead(code: number) { status = code; }, end(value: string) { body = JSON.parse(value); } };
    const done = routes.get('/api/dsh-graph-autopilot/manager').handler(req, res);
    listeners.data(JSON.stringify({ action: 'run' })); listeners.end();
    await done;
    assert.equal(status, 500, JSON.stringify(body));
    assert.match(body.error, /unknown global tools/);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]?.toolFilter, { allow: ['graph_memory_recall'] });
    assert.doesNotMatch(readFileSync(join(root, 'events.jsonl'), 'utf8'), /manager_filter_compat_retry/);
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
  }
});

test('scheduler observability retires stale manager wakeup errors after a successful recovery', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  assert.match(source, /event:\s*"autopilot\.manager_wakeup_started"/);
  assert.match(source, /lastManagerRecoveryIndex/);
  assert.match(source, /eventIndex <= lastManagerRecoveryIndex/);
});

test('repeated stuck-lane observations re-plan three times then suppress the same blocker', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  assert.match(source, /const replan = recovery\.count >= 3/);
  assert.match(source, /retrySuppressed: false/);
  assert.match(source, /event:\s*"autopilot\.advance_recovery_suppressed"/);
  assert.match(source, /same_blocker_budget/);
  assert.match(source, /const recoverMechanicalBlockedGoals = \(root\)/);
  assert.match(source, /event:\s*"autopilot\.blocked_goal_recovered"/);
});

test('manager apply persists related-task links idempotently', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-links-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  // [v0.65.56] 连线端点必须是真实目标：先建两个目标，再让主管把它们的 id 连起来。
  const a = createGoal(root, { title: '协作甲', type: 'task', description: '协作甲。', version: 'V0.1', actor: 'test' });
  const b = createGoal(root, { title: '协作乙', type: 'task', description: '协作乙。', version: 'V0.1', actor: 'test' });
  const first = applyManagerResult(root, {
    recommendations: [],
    links: [{ from: a, to: b, kind: 'start_to_start', note: '并行协作' }],
  }, 'manager:test');
  assert.equal(first.linksAdded, 1);
  assert.deepEqual(listLinks(root).map((link) => ({ from: link.from, to: link.to, kind: link.kind })), [{ from: a, to: b, kind: 'start_to_start' }]);
  const second = applyManagerResult(root, { links: [{ from: a, to: b, kind: 'start_to_start' }] }, 'manager:test');
  assert.equal(second.linksAdded, 0);
  assert.deepEqual(second.linkErrors, []);
});

test('explicit depends_on metadata is synchronized into finish-to-start links', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-dependency-links-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const from = createGoal(root, { title: '前置任务', type: 'task', description: '先完成前置工作。', actor: 'test', version: 'V0.1' });
  const to = createGoal(root, { title: '后续任务', type: 'task', description: '依赖前置任务。', actor: 'test', version: 'V0.1' });
  const file = findGoalFile(root, to);
  const doc = loadGoal(file);
  doc.meta.depends_on = [from];
  saveGoal(file, doc);
  const synced = ensureDependencyLinks(root, 'manager:test');
  assert.equal(synced.added, 1);
  assert.deepEqual(listLinks(root).map(link => ({ from: link.from, to: link.to, kind: link.kind })), [{ from, to, kind: 'end' }]);
  assert.equal(ensureDependencyLinks(root, 'manager:test').added, 0);
});


test('concurrencyLimit supports up to 16 and clamps safely', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-concurrency-16-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  
  const st16 = writeAutopilotState(root, { concurrencyLimit: 16 }, { actor: 'test' });
  assert.equal(st16.concurrencyLimit, 16);
  assert.equal(readAutopilotState(root).concurrencyLimit, 16);
  const stClamped = writeAutopilotState(root, { concurrencyLimit: 99 }, { actor: 'test' });
  assert.equal(stClamped.concurrencyLimit, 16);
});

test('scanRecommendations injects prompt-driven recommendation when scanPrompt is provided', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-scan-prompt-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  
  const recs = scanRecommendations(root, { scanPrompt: '实现多任务协同与实时连线' });
  const promptRec = recs.find(r => r.title.includes('【提示驱动】'));
  assert.ok(promptRec, '应当包含提示驱动推荐条目');
  assert.match(promptRec.description, /实现多任务协同与实时连线/);
  assert.equal(promptRec.score, 12);
});

test('matchLaneForText intelligently matches lane based on lanePrompts and tags', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-lane-match-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  
  mkdirSync(join(root, 'versions', 'interaction', 'goals'), { recursive: true });
  mkdirSync(join(root, 'versions', 'deploy-test', 'goals'), { recursive: true });
  mkdirSync(join(root, 'versions', 'backend', 'goals'), { recursive: true });
  
  writeAutopilotState(root, {
    lanePrompts: {
      interaction: '负责用户交互、页面设计、前端UI与组件',
      backend: '负责服务端API、数据库、中枢接口',
      'deploy-test': '负责构建、发布、测试与部署流水线',
    },
  }, { actor: 'test' });
  assert.equal(matchLaneForText(root, '优化前端看板网格布局与拖拽交互'), 'interaction');
  assert.equal(matchLaneForText(root, '修复中枢数据库备份与REST服务端API'), 'backend');
  assert.equal(matchLaneForText(root, 'CI自动化构建与部署发布冒烟验证'), 'deploy-test');
});

test('v0.65.48 判据缺口自愈：描述可推导则补判据并确认，不可推导只登记不伪造', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-criteria-heal-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const derivable = createGoal(root, {
    title: '归档卡样式',
    type: 'feature',
    description: '归档卡描述摘要要显示两行。样式需与模板卡保持一致。',
    version: 'V0.1',
    actor: 'test',
  });
  const underivable = createGoal(root, {
    title: '无描述目标',
    type: 'feature',
    description: '（待登记；先补写描述）',
    version: 'V0.1',
    actor: 'test',
  });
  for (const id of [derivable, underivable]) {
    const f = findGoalFile(root, id);
    const d = loadGoal(f);
    d.meta.status = 'collecting';
    saveGoal(f, d);
  }
  // 未开启任何自动化模式时不得代填（用户没要求托管就不动他的目标）
  assert.deepEqual(selfHealCriteriaGaps(root, { actor: 'test' }).healed, []);

  writeAutopilotState(root, { steward: { enabled: true } }, { actor: 'test' });
  const res = selfHealCriteriaGaps(root, { actor: 'test' });
  assert.deepEqual(res.healed.map((h) => h.goal), [derivable]);
  assert.equal(res.healed[0].source, 'description');
  assert.deepEqual(res.skipped, [underivable]);

  const events = readEvents(root);
  assert.ok(
    events.some((e) => e.goal === derivable && e.event === 'criteria.confirmed'),
    '从描述推导出的判据必须真正写入并确认（否则目标永远出不了 collecting）',
  );
  assert.equal(
    events.filter((e) => e.goal === underivable && e.event === 'criteria.confirmed').length,
    0,
    '不可推导时绝不伪造判据',
  );
  assert.equal(
    events.filter((e) => e.goal === underivable && e.event === 'autopilot.criteria_autofill_skipped').length,
    1,
    '不可推导只登记一次诊断事件，避免每轮刷屏',
  );
  // 幂等：已确认的目标第二轮不再处理
  assert.deepEqual(selfHealCriteriaGaps(root, { actor: 'test' }).healed, []);
});

test('v0.65.48 自行连线：正文显式点名目标 id 时按语义补线，且幂等', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-derived-links-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const base = createGoal(root, { title: '前置任务', type: 'task', description: '先完成基础能力。', version: 'V0.1', actor: 'test' });
  const dependent = createGoal(root, { title: '后置任务', type: 'task', description: `本任务依赖 ${base}，完成后才能开始。`, version: 'V0.1', actor: 'test' });
  const partner = createGoal(root, { title: '协作任务', type: 'task', description: `与 ${base} 实时协作，同步接口约定。`, version: 'V0.1', actor: 'test' });

  const res = ensureDerivedLinks(root, 'test');
  assert.equal(res.added, 2);
  const links = listLinks(root).map((l) => ({ from: l.from, to: l.to, kind: l.kind }));
  assert.ok(
    links.some((l) => l.from === base && l.to === dependent && l.kind === 'end'),
    '依赖语义应补出一条结束→开始连线',
  );
  assert.ok(
    links.some((l) => l.from === partner && l.to === base && l.kind === 'mid'),
    '协作语义应补出一条实时协作连线',
  );
  assert.equal(ensureDerivedLinks(root, 'test').added, 0, '重复调用必须幂等（不能每轮重复建线）');
  assert.ok(partner && dependent, '两个派生目标都应存在');
});

test('v0.65.50 环境阻塞与机械阻塞分离：环境失败不得污染 stale 重试预算', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  assert.match(source, /const dispatchEnvironmentReason = \(errText\)/, '必须有环境级失败分类器');
  assert.match(source, /event:\s*"autopilot\.environment_blocked"/, '环境阻塞必须留可诊断事件');
  assert.match(
    source,
    /reap_reason = envReason \? "env-blocked-no-dispatch" : "child-error-no-child"/,
    '环境失败的孤儿 attempt 不能记成 stale-attempt-reaped（否则累计 3 次把目标判成「子代理连续消失」）',
  );
  assert.match(
    source,
    /const envReason = dispatchEnvironmentReason\(res\?\.child_error\)/,
    '派发失败分支必须先分类再决定收尾路径',
  );
  assert.match(source, /ENV_RETRY_BACKOFF_MS/, '环境阻塞必须有退避，避免每分钟空转');
  assert.match(source, /const envAvailable = dispatchEnvLooksAvailable\(root\)/, '环境未恢复时不得放行阻塞目标');
  // 真 panne 修复：resolveSpawnParent 已经拿到 error，却直到 dispatch 之后才被发现，
  // 于是「无调用 agent」分支（child_error 恒 null）把环境失败伪装成子代理消失。
  assert.match(source, /if \(!parent\) \{/, '拿不到 parent Agent 时必须在创建 attempt 之前拦截');
  assert.match(source, /source:\s*"resolveSpawnParent"/, '环境阻塞事件必须标明来源便于排障');
  assert.match(source, /autoLogEnvBlockedOnce/, '同一环境原因只记一次日志，避免长期不可用时刷屏');
  // 冷恢复失败必须留痕：否则「宿主有 resume() API」会被当成「一定恢复得回来」，
  // 于是每分钟「放行→派发失败→再阻塞」空转。
  assert.match(source, /supervisorResumeErrors\.set\(supervisorResumeKey\(rootForReq,\s*supervisorId\)/, '冷恢复失败必须按工作区和主管会话记录时间与原因');
  assert.match(source, /SUPERVISOR_RESUME_ERROR_TTL_MS/, '冷恢复失败必须在 TTL 内阻止再次放行');
});

test('v0.65.52 执行租约写入必须走 Windows 安全替换并在失败时清理临时文件', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('const writeExecutionLeases'), source.indexOf('const setExecutionLease'));
  assert.match(block, /replaceFileAtomic\(tmp, file\)/, '覆盖写必须走 replaceFileAtomic（Windows 上 renameSync 覆盖会 EPERM）');
  assert.doesNotMatch(block, /renameSync\(tmp, file\)/, '不得再直接 renameSync 覆盖');
  assert.match(block, /finally \{[\s\S]*rmSync\(tmp, \{ force: true \}\)/, '写入失败必须清理临时文件，否则 .tmp-* 无限累积');
  assert.match(source, /import \{ replaceFileAtomic \} from "\.\/core\/platform\.js"/, '必须真正导入 replaceFileAtomic');
});

test('v0.65.53 主管最终回复的 JSON 兜底：围栏/正文/嵌套花括号都能抽出来，抽不到返回 null', () => {
  // 围栏代码块
  const fenced = extractManagerPayload('分析完成。\n```json\n{"links":[{"from":"g-001","to":"g-002","kind":"end"}],"notes":"n"}\n```\n以上。');
  assert.deepEqual(fenced?.links, [{ from: 'g-001', to: 'g-002', kind: 'end' }]);
  // 正文里裸 JSON（前后有说明文字）
  const bare = extractManagerPayload('结论如下 {"recommendations":[],"globalGoal":"收口"} 结束');
  assert.equal(bare?.globalGoal, '收口');
  // 字符串里含花括号也不能截断
  const tricky = extractManagerPayload('note {"notes":"a } b { c","links":[]} tail');
  assert.equal(tricky?.notes, 'a } b { c');
  assert.equal(Array.isArray(tricky?.links), true);
  // 抽不到就是 null —— 绝不猜、不伪造
  assert.equal(extractManagerPayload('我读完了看板，但这次没有要落库的东西。'), null);
  assert.equal(extractManagerPayload('[1,2,3]'), null);
  assert.equal(extractManagerPayload(''), null);
});

test('v0.65.53 主管文本落库端到端：抽取出的 links 会真的变成连线', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-text-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const a = createGoal(root, { title: '前置', type: 'task', description: '先做前置。', version: 'V0.1', actor: 'test' });
  const b = createGoal(root, { title: '后继', type: 'task', description: '前置完成后开始。', version: 'V0.1', actor: 'test' });
  const text = `主管结论：\n\`\`\`json\n${JSON.stringify({
    recommendations: [{ title: '补一条回归', type: 'task', description: '给解析器补一条边界回归。', criteria: ['边界用例覆盖'], reason: '实测 293 次唤醒 0 次回写' }],
    links: [{ from: a, to: b, kind: 'end' }],
    notes: '来自最终回复',
  })}\n\`\`\``;
  const payload = extractManagerPayload(text);
  assert.ok(payload, '必须能从最终回复里抽出 JSON');
  const applied = applyManagerResult(root, payload!, 'system:autopilot');
  assert.equal(applied.linksAdded, 1);
  assert.ok(
    listLinks(root).some((l) => l.from === a && l.to === b && l.kind === 'end'),
    '抽取出的连线必须真的落库',
  );
});

test('v0.65.55 主管 JSON 抽取优先选带 schema 键的对象（模型常包一层 wrapper）', () => {
  // 实测：主管回 13KB JSON，外层对象没有 recommendations/links，解析后 recommendations=0/linksAdded=0，
  // 真正的结果在嵌套层里 —— 抽取必须优先选带 schema 键的那个对象。
  const wrapped = extractManagerPayload(JSON.stringify({
    analysis: '已核对看板与仓库',
    result: { links: [{ from: 'g-001', to: 'g-002', kind: 'end' }], notes: 'nested' },
  }));
  assert.deepEqual(wrapped?.links, [{ from: 'g-001', to: 'g-002', kind: 'end' }]);
  assert.equal(wrapped?.notes, 'nested');
  // 外层就带 schema 键时仍取外层，不被内层抢走
  const outer = extractManagerPayload(JSON.stringify({
    links: [{ from: 'g-003', to: 'g-004', kind: 'mid' }],
    extra: { links: [{ from: 'g-009', to: 'g-010', kind: 'end' }] },
  }));
  assert.deepEqual(outer?.links, [{ from: 'g-003', to: 'g-004', kind: 'mid' }]);
});

test('v0.65.55 空 recommendations 不得清空既有推荐（主管只做分析时不抹掉待办）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-emptyrecs-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  saveRecommendations(root, [
    { title: '既有推荐甲', type: 'task', description: '甲', criteria: ['甲可验'], reason: '负责人待处理', score: 3 },
    { title: '既有推荐乙', type: 'task', description: '乙', criteria: ['乙可验'], reason: '负责人待处理', score: 2 },
  ], { actor: 'test' });
  assert.equal(readRecommendations(root).length, 2);
  // 主管最终回复里 recommendations: [] → 应视为无操作
  applyManagerResult(root, { recommendations: [], notes: '本轮无新增' }, 'system:autopilot');
  assert.equal(readRecommendations(root).length, 2, '空数组不能清空既有推荐');
  // 非空数组仍然是「整表替换」语义
  applyManagerResult(root, { recommendations: [{ title: '新推荐', type: 'task', description: '新', criteria: ['可验'], reason: '主管新增' }] }, 'system:autopilot');
  const after = readRecommendations(root);
  assert.equal(after.length, 1);
  assert.equal(after[0].title, '新推荐');
});

test('v0.65.56 主管把推荐标题当端点时必须跳过并记错，不得落库死线', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-badlink-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const realGoal = createGoal(root, { title: '真实目标', type: 'task', description: '真实目标。', version: 'V0.1', actor: 'test' });
  const applied = applyManagerResult(root, {
    recommendations: [],
    // 实测形态：一端是推荐标题（还没被采纳成目标），另一端才是真实目标 id。
    links: [{ from: '备份保留策略与纳管方案（只出方案，不实施）', to: realGoal, kind: 'end' }],
  }, 'system:autopilot');
  assert.equal(applied.linksAdded, 0, '端点不是真实目标 id 时不得建线');
  assert.equal(applied.linksSkippedUnknown, 1);
  assert.match(applied.linkErrors.join('\n'), /不是真实目标 id/);
  assert.deepEqual(listLinks(root), [], '绝不能留下挂不上卡片的死线');
});

test('v0.65.57 主管提示词必须列出阻塞目标并要求逐条处置', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-manager-blocked-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const goal = createGoal(root, { title: '被阻塞的目标', type: 'task', description: '需要主管重新规划。', version: 'V0.1', actor: 'test' });
  setCriteria(root, goal, ['可验证'], 'test');
  transition(root, goal, 'in_progress', { actor: 'test', force: true });
  transition(root, goal, 'blocked', { actor: 'test', reason: '同一验收失败已连续 3 次；停止原样重试，交由主管重新规划' });

  // 阻塞清单必须带「可回状态」，否则主管无法按状态机放行
  const blocked = listBlockedGoals(root);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].blocked_from, 'in_progress');

  const prompt = buildManagerPrompt(root, workspace);
  assert.match(prompt, /当前阻塞目标/, '提示词必须包含阻塞清单小节');
  assert.match(prompt, new RegExp(goal), '必须点名具体阻塞目标 id');
  assert.match(prompt, /可回状态=in_progress/, '必须给出可回状态，否则状态机会拒绝放行');
  assert.match(prompt, /处置契约/, '必须写明处置契约');
  assert.match(prompt, /goal_transition/, '必须给出放行用的具体工具与参数');
  assert.match(prompt, /goal_archive/, '必须给出归档用的具体工具与参数');
  assert.match(prompt, /不允许既不放行、不归档、也不说明/, '必须堵死「原样留着」这条路');
});

test('v0.65.58 自动采纳目标池：blocked 不得占用可推进存量名额（否则死锁）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-adopt-pool-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  // 三个由托管创建的目标：一个在跑、一个阻塞、一个已交付
  const running = createGoal(root, { title: '在跑', type: 'task', description: '在跑。', version: 'V0.1', actor: 'system:autopilot' });
  const stuck = createGoal(root, { title: '阻塞', type: 'task', description: '阻塞。', version: 'V0.1', actor: 'system:autopilot' });
  const done = createGoal(root, { title: '已交付', type: 'task', description: '已交付。', version: 'V0.1', actor: 'system:autopilot' });
  setCriteria(root, running, ['可验'], 'test');
  transition(root, running, 'in_progress', { actor: 'test', force: true });
  setCriteria(root, stuck, ['可验'], 'test');
  transition(root, stuck, 'in_progress', { actor: 'test', force: true });
  transition(root, stuck, 'blocked', { actor: 'test', reason: '同一验收失败已连续 3 次' });
  setCriteria(root, done, ['可验'], 'test');
  transition(root, done, 'in_progress', { actor: 'test', force: true });
  const doneFile = findGoalFile(root, done);
  const doneDoc = loadGoal(doneFile);
  doneDoc.meta.status = 'delivered';
  saveGoal(doneFile, doneDoc);

  const counted = countAutoAdoptedGoals(root);
  assert.equal(counted.open, 1, '只有真正可推进的目标算工作池存量');
  assert.equal(counted.blocked, 1, 'blocked 单独计数，不占工作池名额');

  // 源码契约：采纳闸门必须用两个独立计数，且阻塞天花板必须显著高于工作池上限
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  assert.match(source, /const \{ open: autoAdoptedOpen, blocked: autoAdoptedBlocked \} = countAutoAdoptedGoals\(r\)/);
  assert.match(source, /const autoAdoptBlockedCap = Math\.max\(autoAdoptLimit, 32\)/, '阻塞天花板不得等于工作池上限，否则 17 个阻塞目标会把托管钉死');
  assert.match(source, /reason: "blocked-pool-saturated"/);
});


