import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
const start = source.indexOf('              if (recommendationScanDue(r, nowMs)) {');
const end = source.indexOf('              // b) ', start);
assert.ok(start >= 0 && end > start, 'cannot find the recommendation scan timer');
const runScan = new Function(
  'r', 'st', 'nowMs', 'recommendationScanDue', 'recommendationReviewContext', 'dirname',
  'scheduleSchedulerTask', 'spawnManagedManager', 'buildDeepScanPrompt', 'writeAutopilotState',
  'scanRecommendations', 'saveRecommendations', 'appendEvent', 'autopilotLog',
  `let recs = [{ title: 'previous recommendation' }]; ${source.slice(start, end)} return recs;`,
);

function fixture(options: { failState?: boolean; failEvent?: boolean } = {}) {
  const events: any[] = [];
  const writes: any[] = [];
  const logs: string[] = [];
  let settle!: (value: any) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise((resolve, rejectPromise) => { settle = resolve; reject = rejectPromise; });
  let flight: Promise<unknown> | undefined;
  const schedule = (_root: string, _operation: string, task: () => Promise<unknown>) => {
    if (!flight) flight = Promise.resolve().then(task).finally(() => { flight = undefined; });
    return flight;
  };
  const run = (local = false) => runScan(
    'workspace', { steward: { enabled: true }, modelRoutes: { recommendation: local ? null : {} } }, Date.now(),
    () => true, () => 'context', () => 'workspace', schedule, () => pending, () => 'scan prompt',
    (_root: string, value: any) => {
      if (options.failState) throw new Error('state write failed');
      writes.push(value);
    },
    () => [{ title: 'local result' }], () => {},
    (_root: string, event: any) => {
      if (options.failEvent) throw new Error('event write failed');
      events.push(event);
    }, (message: string) => logs.push(message),
  );
  return { events, writes, logs, settle, reject, run, flush: () => new Promise(resolve => setImmediate(resolve)) };
}

test('pending external scan is not recorded as successful before it has started', async () => {
  const h = fixture();
  h.run();
  h.run();
  assert.equal(h.events.some(event => event.details?.kind === 'scan' && event.details?.ok === true), false);
  h.settle({ childId: 'child-1' });
  await h.flush();
  assert.equal(h.writes.length, 1, 'overlapping timer ticks share one state update');
  assert.equal(h.events.length, 1, 'overlapping timer ticks share one dispatch event');
  assert.equal(h.events[0].details.kind, 'scan_dispatch');
  assert.equal(h.events[0].details.ok, true);
  assert.equal(h.events[0].details.child_id, 'child-1');
});

test('refused and rejected external scan dispatches record a failure instead of success', async () => {
  for (const outcome of ['refused', 'rejected']) {
    const h = fixture();
    h.run();
    if (outcome === 'refused') h.settle({ childId: null, error: 'fixture unavailable' });
    else h.reject(new Error('fixture unavailable'));
    await h.flush();
    assert.equal(h.writes.length, 0);
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].details.kind, 'scan_dispatch');
    assert.equal(h.events[0].details.ok, false);
    assert.match(h.events[0].details.error, /fixture unavailable/);
  }
});

test('local scan still records its completed result immediately', () => {
  const h = fixture();
  const results = h.run(true);
  assert.equal(results[0].title, 'local result');
  assert.equal(h.writes.length, 1);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].details.kind, 'scan');
  assert.equal(h.events[0].details.ok, true);
  assert.equal(h.events[0].details.count, 1);
});

test('a started scan remains recorded as started when saving scan state fails', async () => {
  const h = fixture({ failState: true });
  h.run();
  h.settle({ childId: 'child-2' });
  await h.flush();
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].details.ok, true);
  assert.match(h.events[0].details.state_error, /state write failed/);
});

test('a diagnostic write failure does not turn a started scan into a second dispatch failure', async () => {
  const h = fixture({ failEvent: true });
  h.run();
  h.settle({ childId: 'child-3' });
  await h.flush();
  assert.equal(h.writes.length, 1);
  assert.equal(h.events.length, 0);
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0], /event write failed/);
});
