import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { apply } from '../../dist/index.js';
import { init } from '../ops.ts';

test('UI feature routes operate over real HTTP in isolated workspaces', async t => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ui-functional-'));
  const workspace = join(base, 'a'), other = join(base, 'b'), home = join(base, 'home');
  for (const p of [workspace, other, home]) mkdirSync(p);
  const root = join(workspace, '.dsh-graph'); init(root); init(join(other, '.dsh-graph'));
  const previousHome = process.env.USERPROFILE; process.env.USERPROFILE = home;
  const routes = new Map<string, any>(), disposers: any[] = [];
  const ctx: any = {
    get: (name: string) => name === 'webServer' ? { register: (route: any) => { routes.set(route.path, route); return () => {}; } }
      : name === 'sandboxPolicy' ? { workspaceRoot: workspace } : undefined,
    effect: (fn: any) => { const dispose = fn(); disposers.push(dispose); return dispose; },
    tools: { get: () => ({}), register: () => () => {} },
  };
  const server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    const route = routes.get(path);
    if (!route) { res.writeHead(404); res.end('{}'); return; }
    Promise.resolve(route.handler(req, res)).catch(error => { res.writeHead(500); res.end(JSON.stringify({ error: String(error) })); });
  });
  let goal: string, second: string;
  try {
    apply(ctx, {});
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    async function request(path: string, body?: any, status = 200, ws = workspace) {
      const url = new URL(path, 'http://127.0.0.1:' + port); url.searchParams.set('workspace', ws);
      const response = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data: any = await response.json(); assert.equal(response.status, status, path + ': ' + JSON.stringify(data)); return data;
    }
    await t.test('versions, goal creation, metadata, criteria and human review request', async () => {
      await request('/api/dsh-graph/create-version', { slug: 'ui-audit', name: 'UI Audit' });
      goal = (await request('/api/dsh-graph/create-goal', { title: 'HTTP goal', version: 'ui-audit', description: 'Original', type: 'feature' })).goal;
      second = (await request('/api/dsh-graph/create-goal', { title: 'Second', version: 'ui-audit' })).goal;
      await request('/api/dsh-graph/rename-goal', { goal, title: 'Renamed' });
      await request('/api/dsh-graph/set-description', { goal, description: 'Updated body' });
      await request('/api/dsh-graph/set-directive', { goal, directive: 'Read this first' });
      await request('/api/dsh-graph/add-comment', { goal, text: 'Audit comment' });
      await request('/api/dsh-graph/set-goal-tags', { goal, tags: ['audit'] });
      await request('/api/dsh-graph/set-criteria', { goal, items: ['API works'], base_items: [], force: true });
      await request('/api/dsh-graph/criteria-checked', { goal, checked: ['1. API works'] });
      const beforeReview = await request('/api/dsh-graph/goal?id=' + goal);
      const review = await request('/api/dsh-graph/accept', { goal }); assert.equal(review.pending, true);
      const detail = await request('/api/dsh-graph/goal?id=' + goal);
      assert.equal(detail.meta.title, 'Renamed'); assert.equal(detail.meta.status, beforeReview.meta.status);
      assert(detail.body.includes('Updated body')); assert(detail.body.includes('Audit comment'));
      assert(detail.events.some((e: any) => e.event === 'review.requested'));
    });
    await t.test('shared cards create, attach, read, reject referenced deletion, detach and delete', async () => {
      const card = (await request('/api/dsh-graph/create-shared-card', { title: 'Shared API note' })).card;
      await request('/api/dsh-graph/attach-shared-card', { goal, card });
      assert.equal((await request('/api/dsh-graph/card?id=' + card)).card.title, 'Shared API note');
      await request('/api/dsh-graph/delete-shared-card', { card }, 400);
      await request('/api/dsh-graph/unreference-shared-card', { goal, card });
      await request('/api/dsh-graph/delete-shared-card', { card });
      assert.equal((await request('/api/dsh-graph/shared-cards')).cards.length, 0);
    });
    await t.test('global template round trip, cross-workspace reuse and explicit deletion', async () => {
      const endpoint = '/api/dsh-graph-autopilot/templates';
      const tpl = (await request(endpoint, { action: 'create', scope: 'global', title: 'Shared template', description: 'Reusable', criteria: ['Check'] })).template;
      const list = await request(endpoint, { action: 'list' }, 200, other);
      assert.equal(list.templates[0].id, tpl.id); assert.equal(list.templates[0].scope, 'global');
      const applied = await request('/api/dsh-graph-autopilot/template-apply', { template: tpl.id }, 200, other); assert(applied.created[0].id);
      await request(endpoint, { action: 'update', scope: 'global', id: tpl.id, title: 'Updated template' });
      await request(endpoint, { action: 'delete', scope: 'workspace', id: tpl.id }, 400);
      await request(endpoint, { action: 'delete', scope: 'global', id: tpl.id });
      assert.equal((await request(endpoint, { action: 'list' }, 200, other)).templates.length, 0);
    });
    await t.test('links and collaboration messages persist and can be read', async () => {
      const endpoint = '/api/dsh-graph-autopilot/links';
      const linked = await request(endpoint, { action: 'add', from: goal, to: second, kind: 'start' });
      assert.equal(linked.links.length, 1);
      await request(endpoint, { action: 'remove', id: linked.links[0].id });
      assert.equal((await request(endpoint, { action: 'list' })).links.length, 0);
      await request('/api/dsh-graph-autopilot/collab', { action: 'post', goal, text: 'Isolated collaboration test' });
      assert((await request('/api/dsh-graph-autopilot/collab', { action: 'list' })).messages.some((x: any) => x.text === 'Isolated collaboration test'));
      const instruction = await request('/api/dsh-graph-autopilot/collab', { action: 'instruction', goal, text: 'Durable guide test', delivery: 'guide' });
      assert.equal(instruction.queued, true);
      const pending = await request('/api/dsh-graph-autopilot/collab', { action: 'instructions_read', pending: true });
      assert.equal(pending.instructions.length, 1);
      assert.equal((await request('/api/dsh-graph-autopilot/collab', { action: 'instruction_ack', instruction_id: pending.instructions[0].id })).instruction.status, 'acked');
    });
    await t.test('project settings and manager settings round trip without starting agents', async () => {
      await request('/api/dsh-graph/settings', { executor: { provider: 'test-provider', model: 'test-model' } });
      assert.equal((await request('/api/dsh-graph/settings')).executor.model, 'test-model');
      await request('/api/dsh-graph-autopilot/manager', { action: 'set', reviewMode: 'human', concurrencyLimit: 99, schedulerPaused: true, orchestrationMode: 'throughput', tokenPolicy: { perGoalBudget: 120000, maxAutoAdopt: 99 }, laneModels: { '*': { provider: 'test-provider', model: 'test-model' } } });
      const manager = await request('/api/dsh-graph-autopilot/manager', { action: 'get' });
      assert.equal(manager.reviewMode, 'human'); assert.equal(manager.laneModels['*'].model, 'test-model');
      assert.equal(manager.steward.enabled, false);
      assert.equal(manager.concurrencyLimit, 16); assert.equal(manager.schedulerPaused, true);
      assert.equal(manager.orchestrationMode, 'throughput');
      assert.equal(manager.tokenPolicy.perGoalBudget, 120000);
      assert.equal(manager.tokenPolicy.maxAutoAdopt, 16);
      const paused = await request('/api/dsh-graph-autopilot/state');
      assert.equal(paused.scheduler.paused, true);
      assert.equal(paused.supervisor_runtime.status, 'unconfigured');
      assert.equal(paused.supervisor_runtime.recovery_available, false);
      assert.equal(paused.scheduler.queued, 0);
      assert.equal(paused.scheduler.runnerCount, 0);
      assert.equal(paused.scheduler.instructions.queued, 0);
      assert.deepEqual(paused.scheduler.activeGoals, []);
      await request('/api/dsh-graph-autopilot/manager', { action: 'set', schedulerPaused: false, concurrencyLimit: 2 });
      const resumed = await request('/api/dsh-graph-autopilot/state');
      assert.equal(resumed.scheduler.paused, false);
      assert.equal(resumed.scheduler.limit, 2);
      assert.equal(resumed.scheduler.available, 2);
    });
    await t.test('memory management add, search and delete', async () => {
      const item = await request('/api/dsh-graph/memory/add', { text: 'Isolated searchable UI audit', kind: 'project', scope: 'on_demand' });
      assert.equal((await request('/api/dsh-graph/memory/list?query=searchable')).memory.length, 1);
      await request('/api/dsh-graph/memory/delete', { id: item.id });
      assert.equal((await request('/api/dsh-graph/memory/list?query=searchable')).memory.length, 0);
    });
    await t.test('archive deletion is recoverable and does not affect another workspace', async () => {
      await request('/api/dsh-graph/archive', { goal });
      await request('/api/dsh-graph-autopilot/trash', { action: 'move-goal-to-trash', goal });
      const trash = await request('/api/dsh-graph-autopilot/trash', { action: 'list' }); assert(trash.goals.some((x: any) => x.id === goal));
      const elsewhere = await request('/api/dsh-graph-autopilot/trash', { action: 'list' }, 200, other); assert.equal(elsewhere.goals.length, 0);
      await request('/api/dsh-graph-autopilot/trash', { action: 'restore-goal', goal });
      assert(!(await request('/api/dsh-graph-autopilot/trash', { action: 'list' })).goals.some((x: any) => x.id === goal));
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const dispose of disposers) if (typeof dispose === 'function') dispose();
    if (previousHome === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousHome;
  }
});
