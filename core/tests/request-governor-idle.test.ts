import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequestGovernor, createGraphRequestScope } from '../request-governor.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('a managed stream stalled after its first chunk fails and admits the next queued request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const governor = createRequestGovernor({ limit: 1, startIntervalMs: 0 });
  const options: any = {};
  let calls = 0;
  const stream = governor.stream(options, () => ({
    [Symbol.asyncIterator]() { return this; },
    next: () => ++calls === 1 ? Promise.resolve({ value: 'first', done: false }) : new Promise<IteratorResult<string>>(() => {}),
  }));
  assert.equal((await stream.next()).value, 'first');
  const signal = options.signal;
  let failure: any;
  const waitingResponse = stream.next().catch(error => { failure = error; });
  let admitted = false;
  const queued = governor.acquire().then(release => { admitted = true; release(); });
  await tick();
  t.mock.timers.tick(299999); await tick();
  assert.equal(failure, undefined);
  assert.equal(admitted, false);
  t.mock.timers.tick(1); await tick();
  assert.equal(failure?.code, 'GRAPH_RESPONSE_IDLE_TIMEOUT');
  assert.equal(signal.aborted, true);
  await Promise.all([waitingResponse, queued]);
  assert.equal(governor.snapshot().active, 0);
  assert.equal(Object.hasOwn(options, 'signal'), false);
  governor.dispose();
});

test('managed response inactivity measures pending upstream reads, not consumer processing time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const governor = createRequestGovernor({ startIntervalMs: 0 });
  const options: any = {};
  const stream = governor.stream(options, async function* () { yield 'one'; yield 'two'; });
  assert.equal((await stream.next()).value, 'one');
  t.mock.timers.tick(600000); await tick();
  assert.equal(options.signal.aborted, false);
  assert.equal((await stream.next()).value, 'two');
  assert.equal((await stream.next()).done, true);
  assert.equal(governor.snapshot().active, 0);
  governor.dispose();
});

test('each upstream chunk gets a fresh inactivity budget and normal completion removes its timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const governor = createRequestGovernor({ startIntervalMs: 0 });
  const options: any = {};
  let deliver!: (value: IteratorResult<string>) => void;
  const stream = governor.stream(options, () => ({
    [Symbol.asyncIterator]() { return this; },
    next: () => new Promise<IteratorResult<string>>(resolve => { deliver = resolve; }),
  }));
  let pending = stream.next(); await tick(); deliver({ value: 'first', done: false }); await pending;
  const signal = options.signal;
  for (let i = 0; i < 3; i++) {
    pending = stream.next(); await tick(); t.mock.timers.tick(299999); await tick();
    assert.equal(signal.aborted, false);
    deliver({ value: String(i), done: false }); await pending;
  }
  pending = stream.next(); await tick(); deliver({ value: undefined, done: true }); await pending;
  t.mock.timers.tick(600000); await tick();
  assert.equal(signal.aborted, false);
  assert.equal(governor.snapshot().active, 0);
  governor.dispose();
});

test('ordinary and supervisor conversations bypass the managed stream watchdog', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const governor = createRequestGovernor({ startIntervalMs: 0 });
  const scope = createGraphRequestScope({ parent: () => null });
  const source = (async function* () { yield 'ordinary'; })();
  const returned = scope.stream(governor, { sessionId: 'supervisor' }, () => source);
  assert.equal(returned, source);
  t.mock.timers.tick(600000);
  assert.equal(governor.snapshot().active, 0);
  assert.equal((await source.next()).value, 'ordinary');
  await source.return(undefined);
  governor.dispose(); scope.dispose();
});

test('idle watchdog handles immutable options and late provider rejection without leaking admission', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const governor = createRequestGovernor({ limit: 1, startIntervalMs: 0, responseIdleTimeoutMs: 1000 });
  const caller = new AbortController(), options = Object.freeze({ signal: caller.signal });
  let rejectLate!: (error: Error) => void, calls = 0;
  const stream = governor.stream(options, () => ({
    [Symbol.asyncIterator]() { return this; },
    next: () => ++calls === 1 ? Promise.resolve({ value: 'first', done: false }) : new Promise<IteratorResult<string>>((_, reject) => { rejectLate = reject; }),
  }));
  await stream.next();
  const failure = assert.rejects(stream.next(), { code: 'GRAPH_RESPONSE_IDLE_TIMEOUT' });
  await tick(); t.mock.timers.tick(1000); await failure;
  assert.equal(options.signal, caller.signal); assert.equal(caller.signal.aborted, false);
  assert.equal(governor.snapshot().active, 0);
  rejectLate(new Error('late upstream failure')); await tick();
  const release = await governor.acquire(); release(); governor.dispose();
});

test('invalid inactivity timeout settings are rejected', () => {
  for (const value of [0, -1, 999, NaN, Infinity]) assert.throws(() => createRequestGovernor({ responseIdleTimeoutMs: value }), /Invalid request queue limits/);
});
