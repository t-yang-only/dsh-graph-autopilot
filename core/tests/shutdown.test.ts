import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { init, createGoal, findGoalFile, loadGoal, saveGoal } from '../ops.ts';
import { readAutopilotState, writeAutopilotState, adoptRecommendations } from '../autopilot.ts';
import { createGraphChildLifecycle, shutdownAllows } from '../shutdown.ts';

test('关闭托管在事务内捕获在途目标，不包含未开工队列；重启仍保留收尾', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-drain-')); init(root);
  const active = createGoal(root, { title: 'active', version: 'v1', actor: 'test' });
  const queued = createGoal(root, { title: 'queued', version: 'v1', actor: 'test' });
  const file = findGoalFile(root, active), doc = loadGoal(file); doc.meta.status = 'in_progress'; saveGoal(file, doc);
  writeAutopilotState(root, { steward: { enabled: true }, schedulerPaused: true });
  writeAutopilotState(root, { steward: { enabled: false } });
  const state = readAutopilotState(root);
  assert.equal(state.shutdown?.phase, 'draining');
  assert.deepEqual(state.shutdown?.goalIds, [active]);
  assert.equal(state.schedulerPaused, false);
  assert.equal(shutdownAllows(state, active), true);
  assert.equal(shutdownAllows(state, queued), false);
  assert.equal(shutdownAllows(state), false);
  assert.throws(() => adoptRecommendations(root, [1], { actor: 'test' }), /收尾/);
  writeAutopilotState(root, { globalPrompt: 'keep', steward: { lastScanAt: 'saved' } });
  assert.deepEqual(readAutopilotState(root).shutdown, state.shutdown);
  writeAutopilotState(root, { advanceMode: true });
  assert.equal(readAutopilotState(root).shutdown, null);
  assert.equal(readAutopilotState(root).globalPrompt, 'keep');
});

test('尚未释放的强停不允许重新开启', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-force-')); init(root);
  writeAutopilotState(root, { shutdown: { phase: 'forcing', requestedAt: 'now', goalIds: [] } });
  assert.throws(() => writeAutopilotState(root, { steward: { enabled: true } }), /强制停止/);
});

test('释放阶段禁止抢先恢复，停止完成后允许再次开启托管', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-finalizing-')); init(root);
  writeAutopilotState(root, { shutdown: { phase: 'draining', requestedAt: 'now', goalIds: [], finalizing: true } });
  assert.throws(() => writeAutopilotState(root, { advanceMode: true }));
  assert.equal(shutdownAllows(readAutopilotState(root), 'g1'), false);
  writeAutopilotState(root, { shutdown: { phase: 'stopped', requestedAt: 'now', goalIds: [], finalizing: true } });
  writeAutopilotState(root, { steward: { enabled: true } });
  assert.equal(readAutopilotState(root).shutdown, null);
  assert.equal(readAutopilotState(root).steward?.enabled, true);
});

function runtime() {
  const states: Record<string, any> = { a: {}, b: {} }, rows: Record<string, any[]> = { a: [], b: [] };
  const released: string[] = [], parent = { id: 'real-parent' };
  let finish: (result: any) => void = () => {};
  const service = { async drainChildren(actual: any, ids: string[]) { assert.equal(actual, parent); released.push(...ids); } };
  const lifecycle = createGraphChildLifecycle({
    state: root => states[root], read: root => rows[root], write: (root, value) => { rows[root] = value; },
    parent: () => parent,
    start: async () => new Promise(resolve => { finish = resolve; }),
  });
  return { states, rows, released, service, lifecycle, spec: { request: { parent } }, finish: (value: any) => finish(value) };
}

test('强停等待迟到的创建请求，释放真实父代理下的目标，不误停其他工作区', async () => {
  const h = runtime();
  h.rows.b = [{ childId: 'unrelated', parentId: 'real-parent' }];
  const started = h.lifecycle.start('a', h.service, h.spec, 'g1');
  const observed = assert.rejects(started, /迟到子代理/);
  h.states.a.shutdown = { phase: 'forcing', requestedAt: 'cutoff', goalIds: ['g1'] };
  const stopped = h.lifecycle.force('a', h.service);
  h.finish({ childId: 'late' });
  await observed; await stopped;
  assert.ok(h.released.includes('late'));
  assert.ok(!h.released.includes('unrelated'));
  assert.equal(h.rows.b.length, 1);
  assert.equal(h.lifecycle.pending('a'), 0);
});

test('收尾允许捕获目标创建评审或返工，但拒绝推荐和新目标', async () => {
  const h = runtime(); h.states.a.shutdown = { phase: 'draining', requestedAt: 'now', goalIds: ['g1'] };
  await assert.rejects(h.lifecycle.start('a', h.service, h.spec, 'new'), /拒绝/);
  await assert.rejects(h.lifecycle.start('a', h.service, h.spec), /拒绝/);
  const review = h.lifecycle.start('a', h.service, h.spec, 'g1');
  h.finish({ childId: 'review' }); assert.equal((await review).childId, 'review');
});

test('强停期间宿主权限拒绝必须保留错误和子代理目录，不能伪报完成', async () => {
  const h = runtime(); h.rows.a = [{ childId: 'busy', parentId: 'real-parent' }];
  const denied = { async drainChildren() { throw new Error('UNAUTHORIZED fixture'); } };
  await assert.rejects(h.lifecycle.force('a', denied), /UNAUTHORIZED/);
  assert.equal(h.rows.a.length, 1);
});

test('重启后的持久化目录可释放主管、评审及执行器，并去重', async () => {
  const h = runtime(); h.rows.a = ['manager', 'review', 'executor'].map(childId => ({ childId, parentId: 'real-parent' }));
  const result = await h.lifecycle.force('a', h.service, [h.rows.a[0]]);
  assert.equal(result.released, 3); assert.equal(h.rows.a.length, 0);
  assert.deepEqual(h.released, ['manager', 'review', 'executor']);
});
