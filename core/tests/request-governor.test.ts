import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAbortRegistry,createRequestGovernor} from '../request-governor.ts';
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('live global capacity changes preserve active work and unblock queued work on increase',async()=>{
  const g=createRequestGovernor({limit:2,startIntervalMs:0});
  const a=await g.acquire(),b=await g.acquire();
  let admitted=false;const pending=g.acquire().then(release=>{admitted=true;return release;});
  g.configure({limit:1});await tick();assert.equal(g.snapshot().active,2);assert.equal(g.snapshot().limit,1);
  a();await tick();assert.equal(admitted,false,'lowering capacity drains without cancelling active work');
  g.configure({limit:3});const c=await pending;assert.equal(g.snapshot().active,2);
  b();c();g.dispose();
});

test('invalid live settings are rejected without changing capacity or dropping waiters',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0}),a=await g.acquire();
  const pending=g.acquire();
  for(const limit of [0,-1,1.5,NaN,Infinity])assert.throws(()=>g.configure({limit}),/Invalid request queue limits/);
  assert.equal(g.snapshot().queued,1);assert.equal(g.snapshot().limit,1);
  a();const b=await pending;b();g.dispose();
});

test('global API queue admits six mixed workspace requests and queues the seventh',async()=>{
  const g=createRequestGovernor({startIntervalMs:0});
  const leases=await Promise.all(Array.from({length:6},()=>g.acquire()));
  let admitted=false;const waiting=g.acquire().then(release=>{admitted=true;return release;});
  await tick();assert.equal(admitted,false);assert.deepEqual(g.snapshot().active,6);assert.equal(g.snapshot().queued,1);
  leases[2]();const release=await waiting;assert.equal(g.snapshot().active,6);
  release();for(const lease of leases)lease();assert.equal(g.snapshot().active,0);g.dispose();
});
test('queued starts are spaced even when capacity is available',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const g=createRequestGovernor();const a=await g.acquire();
  let admitted=false;const b=g.acquire().then(release=>{admitted=true;return release;});
  t.mock.timers.tick(2999);await tick();assert.equal(admitted,false);
  t.mock.timers.tick(1);const release=await b;assert.equal(admitted,true);a();release();g.dispose();
});
test('cancelled queued request never calls upstream and does not hold capacity',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0}),release=await g.acquire();
  const abort=new AbortController();let called=false;
  const iterator=g.stream({signal:abort.signal},async function*(){called=true;yield 1;});
  const request=iterator.next();abort.abort();await assert.rejects(request,{name:'AbortError'});
  assert.equal(called,false);assert.equal(g.snapshot().queued,0);release();assert.equal(g.snapshot().active,0);g.dispose();
});
test('upstream error and consumer cancellation release API permits',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0});
  const broken=g.stream({},async function*(){throw Error('upstream failed');});
  await assert.rejects(broken.next(),/upstream failed/);assert.equal(g.snapshot().active,0);
  const live=g.stream({},async function*(){yield 'one';yield 'two';});
  assert.equal((await live.next()).value,'one');assert.equal(g.snapshot().active,1);
  await live.return(undefined);assert.equal(g.snapshot().active,0);g.dispose();
});
test('unload rejects queued callers and permits active cleanup without restarting requests',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0}),release=await g.acquire();
  const waiting=g.acquire();g.dispose();await assert.rejects(waiting,{name:'AbortError'});
  release();release();assert.equal(g.snapshot().active,0);await assert.rejects(g.acquire(),{name:'AbortError'});
});

test('external Codex and Claude receipts share the API pool until native completion, not just startup',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0});
  let complete!:()=>void;const result=new Promise<void>(resolve=>{complete=resolve;});
  const receipt=await g.start({},async()=>({childId:'codex-review',result}));
  assert.equal(receipt.childId,'codex-review');assert.equal(g.snapshot().active,1);
  let called=false;const next=g.start({},async()=>{called=true;return {result:Promise.resolve()};});
  await tick();assert.equal(called,false,'Claude review waits for the same global slot');
  complete();await next;await tick();assert.equal(g.snapshot().active,0);g.dispose();
});
test('external admission failure and cancellation release capacity without starting a queued CLI',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0});
  await assert.rejects(g.start({},async()=>{throw Error('host refused');}),/host refused/);
  assert.equal(g.snapshot().active,0);const release=await g.acquire();const ac=new AbortController();
  let called=false;const pending=g.start({signal:ac.signal},async()=>{called=true;return {result:Promise.resolve()};});
  ac.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(called,false);release();g.dispose();
});

test('queue diagnostics distinguish upstream response wait from admission wait without exposing request bodies',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const g=createRequestGovernor({limit:1,startIntervalMs:0});
  let first!:(value:{value:string;done:false})=>void;
  const source={async *[Symbol.asyncIterator](){yield await new Promise<{value:string;done:false}>(resolve=>{first=resolve;});}};
  const iterator=g.stream({provider:'fixture-provider',model:'configured-model',prompt:'private prompt',apiKey:'private-key'} as any,()=>source);
  const pending=iterator.next();await tick();t.mock.timers.tick(45000);
  const waiting=g.acquire();await tick();
  const snapshot=g.snapshot() as any;
  assert.equal(snapshot.waitingResponse,1);assert.equal(snapshot.longestResponseWaitMs,45000);
  assert.equal(snapshot.activeRequests[0].provider,'fixture-provider');assert.equal(snapshot.activeRequests[0].model,'configured-model');
  assert.equal(snapshot.activeRequests[0].phase,'waiting-response');assert.equal(snapshot.queued,1);
  assert.equal(JSON.stringify(snapshot).includes('private'),false);
  t.mock.timers.tick(2000);first({value:'response',done:false});await pending;
  const receiving=g.snapshot() as any;assert.equal(receiving.waitingResponse,0);assert.equal(receiving.activeRequests[0].firstResponseMs,47000);
  assert.equal(receiving.oldestQueuedMs,2000);assert.equal(receiving.activeRequests[0].phase,'receiving');
  await iterator.return(undefined);const release=await waiting;release();assert.deepEqual((g.snapshot() as any).activeRequests,[]);g.dispose();
});

test('external request diagnostics track execution separately from host response waits',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:5000});
  const g=createRequestGovernor({startIntervalMs:0});let finish!:()=>void;
  await g.start({backend:'codex',model:'configured-review-model'} as any,async()=>({result:new Promise<void>(resolve=>{finish=resolve;})}));
  t.mock.timers.tick(12000);const row=(g.snapshot() as any).activeRequests[0];
  assert.equal(row.phase,'external');assert.equal(row.backend,'codex');assert.equal(row.ageMs,12000);assert.equal((g.snapshot() as any).waitingResponse,0);
  finish();await tick();assert.equal(g.snapshot().active,0);g.dispose();
});

test('aborting an external managed request releases its slot before a late provider result settles',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:0});
  const ac=new AbortController();let finish!:()=>void;
  const result=new Promise<void>(resolve=>{finish=resolve;});
  await g.start({signal:ac.signal,backend:'codex',model:'stalled-model'} as any,async()=>({result}));
  assert.equal(g.snapshot().active,1);
  ac.abort(new Error('Graph force stop'));await tick();
  assert.equal(g.snapshot().active,0,'force stop must release the shared slot immediately');
  finish();await tick();assert.equal(g.snapshot().active,0);g.dispose();
});

test('workspace abort registry cancels only the registered Graph requests and removes settled entries',()=>{
  const registry=createAbortRegistry<string>();const a=new AbortController(),b=new AbortController(),other=new AbortController();
  const removeA=registry.add('workspace-a',a);registry.add('workspace-a',b);registry.add('workspace-b',other);
  assert.equal(registry.size('workspace-a'),2);assert.equal(registry.abort('workspace-a'),2);
  assert.equal(a.signal.aborted,true);assert.equal(b.signal.aborted,true);assert.equal(other.signal.aborted,false);
  removeA();assert.equal(registry.size('workspace-a'),1);registry.clear();assert.equal(registry.size('workspace-b'),0);
});

test('stream diagnostics preserve iterator throw recovery and return cleanup',async()=>{
  const g=createRequestGovernor({startIntervalMs:0});let cleaned=false;
  const source=async function*(){try{try{yield 'first';}catch{yield 'recovered';}}finally{cleaned=true;}};
  const stream=g.stream({},source);assert.equal((await stream.next()).value,'first');
  assert.equal((await stream.throw(Error('consumer signal'))).value,'recovered');
  await stream.return(undefined);assert.equal(cleaned,true);assert.equal(g.snapshot().active,0);g.dispose();
});

test('managed stream aborts a provider that never produces first response and releases its slot', async () => {
  const g = createRequestGovernor({ limit: 1, startIntervalMs: 0, firstResponseTimeoutMs: 1000 });
  const options: any = {};
  let observedAbort = false;
  const stream = g.stream(options, async function* () {
    await new Promise<void>(resolve => options.signal.addEventListener('abort', () => { observedAbort = true; resolve(); }, { once: true }));
    throw options.signal.reason;
  });
  await assert.rejects(stream.next(), /托管模型首响应超过/);
  assert.equal(observedAbort, true);
  assert.equal(g.snapshot().active, 0);
  assert.equal(g.snapshot().queued, 0);
  g.dispose();
});

test('first response cancels the managed timeout and preserves the caller signal', async () => {
  const g = createRequestGovernor({ limit: 1, startIntervalMs: 0, firstResponseTimeoutMs: 1000 });
  const caller = new AbortController();
  const options: any = { signal: caller.signal };
  const stream = g.stream(options, async function* () { yield 'ok'; });
  assert.equal((await stream.next()).value, 'ok');
  await stream.return?.();
  assert.equal(options.signal, caller.signal);
  assert.equal(g.snapshot().active, 0);
  g.dispose();
});

test('first response watchdog releases a stream even when the provider ignores abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const g = createRequestGovernor({ limit: 1, startIntervalMs: 0, firstResponseTimeoutMs: 1000 });
  const stream = g.stream({}, () => ({
    [Symbol.asyncIterator]() { return this; },
    next: () => new Promise<IteratorResult<string>>(() => {}),
  }));
  const pending = stream.next();
  // Observe without awaiting forever: a broken watchdog must fail an assertion.
  let failure: unknown;
  void pending.catch(error => { failure = error; });
  await tick();
  t.mock.timers.tick(1000); await tick();
  assert.match(String(failure), /托管模型首响应超过/);
  assert.equal(g.snapshot().active, 0);
  g.dispose();
});

test('immutable host options do not leak admission before the watchdog is armed', async () => {
  const g = createRequestGovernor({ limit: 1, startIntervalMs: 0 });
  const options = Object.freeze({ provider: 'host' });
  const stream = g.stream(options, async function* () { yield 'reply'; });
  let failure: unknown;
  try { assert.equal((await stream.next()).value, 'reply'); } catch (error) { failure = error; }
  if (!failure) await stream.return(undefined);
  assert.equal(g.snapshot().active, 0, 'a frozen options object must never leak a permit');
  assert.equal(failure, undefined);
  g.dispose();
});
