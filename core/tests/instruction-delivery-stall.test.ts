import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isPromptReceiptAccepted, instructionRetryReason} from '../autopilot.ts';
import {shutdownAllows} from '../shutdown.ts';

const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
function harness(interrupt = false) {
  const originalStart = source.indexOf('  const injectTaskInstruction =');
  const guardStart = source.indexOf('  const instructionDeliveries =');
  const start = guardStart >= 0 ? guardStart : originalStart;
  const end = source.indexOf('  // [v0.44]', start);
  assert.ok(start >= 0 && end > start);
  const records = ['g-001', 'g-001', 'g-002'].map((goal, i) => ({id: `i-${i}`, goal, text: 'guidance', delivery: 'guide', status: 'queued', attempts: 0, createdAt: '2020-01-01'}));
  const calls: any[] = [], events: any[] = [];
  let resolve!: (receipt: any) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise((yes, no) => {resolve = yes; reject = no;});
  if (interrupt) records[0].delivery = 'interrupt';
  const deps = {
    listInstructions: () => records,
    readGoalBinding: (_root: string, goal: string) => ({child_id: goal, parent_session_id: 'parent', goal: {meta: {status: 'in_progress'}}}),
    readAutopilotState: () => ({}), shutdownAllows, instructionRetryReason,
    loadGoal: () => ({meta: {status: 'in_progress'}}), findGoalFile: () => '',
    postCollab: () => ({entry: {text: 'guidance'}}), enqueueInstruction: () => {throw Error('recovery must not enqueue');},
    readCollab: () => [], childLiveState: () => 'running', readSupervisorSession: () => 'parent',
    ctx: {get: (name: string) => name === 'agents' ? {get: () => ({session: {header: {parentSession: 'parent'}}})} : {
      interruptByParent: () => pending,
      prompt: (request: any) => {calls.push(request); return !interrupt && request.childSessionId === 'g-001' && calls.filter(c => c.childSessionId === 'g-001').length === 1 ? pending : Promise.resolve({messageId: 'accepted'});},
    }},
    markInstructionDelivered: (_root: string, id: string, options: any) => {
      const row = records.find(r => r.id === id)!;
      if (options.delivered) row.status = 'delivered';
      if (options.attempted !== false) row.attempts++;
    },
    appendEvent: (_root: string, event: any) => events.push(event),
    randomUUID: () => 'request', isPromptReceiptAccepted, performance: {now: () => 0},
    setTimeout: (callback: () => void, _ms: number) => setTimeout(callback, 5), clearTimeout,
  };
  const api = new Function(...Object.keys(deps), source.slice(start, end) + 'return {retry: retryQueuedInstructions, inject: injectTaskInstruction};')(...Object.values(deps));
  return {api, records, calls, events, resolve, reject};
}

test('an unresolved host receipt cannot block unrelated goals or duplicate an in-flight instruction', async () => {
  const h = harness();
  try {
    const result = await Promise.race([h.api.retry('root').then(() => 'finished'), new Promise(resolve => setTimeout(() => resolve('stalled'), 100))]);
    assert.equal(result, 'finished', 'workspace recovery must release its scan while preserving the unresolved send');
    assert.deepEqual(h.calls.map(c => c.childSessionId), ['g-001', 'g-002']);
    assert.equal(h.records[0].status, 'queued', 'no receipt means no fabricated delivery');
    assert.equal(h.records[1].status, 'queued', 'same-goal guidance remains ordered');
    await h.api.retry('root');
    assert.equal(h.calls.length, 2, 'later timer rounds must not replay the unresolved send');
    h.resolve({messageId: 'late-accepted'});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.records[0].status, 'delivered', 'late receipts must still be recorded');
    await h.api.retry('root');
    assert.equal(h.records[1].status, 'delivered');
    assert.equal(h.calls.length, 3);
  } finally {h.resolve({messageId: 'cleanup'});}
});

test('late host rejection releases the goal guard and retains a retryable instruction', async () => {
  const h = harness();
  try {
    await Promise.race([h.api.retry('root'), new Promise(resolve => setTimeout(resolve, 100))]);
    h.reject(Error('host unavailable'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.records[0].status, 'queued');
    assert.equal(h.records[0].attempts, 1);
    await h.api.retry('root');
    assert.equal(h.records[0].status, 'delivered');
    assert.ok(h.events.some(e => e.details?.error === 'host unavailable'));
  } finally {h.resolve({messageId: 'cleanup'});}
});

test('manual retries share the unresolved delivery without consuming another attempt', async () => {
  const h = harness();
  try {
    const first = h.api.inject('root', 'g-001', 'guidance', 'guide', null, 'i-0');
    const again = await h.api.inject('root', 'g-001', 'guidance', 'guide', null, 'i-0');
    assert.equal(again.waiting, true);
    assert.equal(h.calls.length, 1);
    assert.equal(h.records[0].attempts, 0);
    h.resolve({messageId: 'accepted'});
    assert.equal((await first).delivered, true);
    assert.equal(h.records[0].attempts, 1);
  } finally { h.resolve({messageId: 'cleanup'}); }
});

test('an unresolved interrupt request also leaves unrelated goals dispatchable', async () => {
  const h = harness(true);
  try {
    const result = await Promise.race([h.api.retry('root').then(() => 'finished'), new Promise(resolve => setTimeout(() => resolve('stalled'), 100))]);
    assert.equal(result, 'finished');
    assert.deepEqual(h.calls.map(c => c.childSessionId), ['g-002']);
    assert.equal(h.records[0].status, 'queued');
    h.resolve({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.records[0].status, 'delivered');
  } finally {h.resolve({});}
});
