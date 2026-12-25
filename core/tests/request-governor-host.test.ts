import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../../dist/index.js';
import {init} from '../ops.ts';
import {registerManagedWorkspace} from '../workspace-registry.ts';
const require=createRequire(process.env.DSH_NATIVE_APP ? join(process.env.DSH_NATIVE_APP,'package.json') : import.meta.url);
let Context:any;
try { ({Context}=require('@deepseek-ai/cordis')); } catch { /* Optional real-host integration; enabled in native release checks. */ }
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('real host waterfall shares six spaced API slots for managed children while supervisor bypasses',{skip:!Context},async(t)=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:10000});
  const events=new Context(),disposers: Function[]=[];
  const ctx:any={get:()=>undefined,on:events.on.bind(events),effect:(fn:Function)=>{const d=fn();if(typeof d==='function')disposers.push(d);return d;},tools:{register:()=>()=>{},get:()=>({})}};
  const root=join(mkdtempSync(join(tmpdir(),'graph-api-queue-')),'.dsh-graph');
  init(root);registerManagedWorkspace(root);
  writeFileSync(join(root,'autopilot-children.json'),JSON.stringify(Array.from({length:7},(_,i)=>({childId:`workspace-${i}`}))));
  apply(ctx,{root});
  let upstream=0;
  const streams=Array.from({length:7},(_,i)=>events.waterfall(events,'llm/stream',Object.freeze({provider:'same-api',model:'same-model',sessionId:`workspace-${i}`,purpose:i%2?'review':'conversation'}),()=> (async function*(){upstream++;yield i;})()));
  const pending=streams.map((stream:any)=>stream.next());
  try{
    await flush();assert.equal(upstream,1,'first request starts without waiting');
    for(let i=0;i<5;i++){t.mock.timers.tick(3000);await flush();}
    assert.equal(upstream,6,'six calls start with spacing across workspaces');
    t.mock.timers.tick(3000);await flush();assert.equal(upstream,6,'seventh request must remain queued');
    const ordinary=events.waterfall(events,'llm/stream',{sessionId:'supervisor'},()=> (async function*(){yield 'direct';})());
    assert.equal((await ordinary.next()).value,'direct');await ordinary.return();
    await streams[0].return();await pending[6];assert.equal(upstream,7,'finishing a stream releases the shared slot');
    await Promise.all(pending);
  }finally{
    for(const stream of streams)await stream.return();
    for(const dispose of disposers.reverse())dispose();
    await events.scope?.dispose?.();
  }
});

test('native settings event increases the occupied shared pool without restarting or limiting main chat',{skip:!Context},async(t)=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:10000});
  const events=new Context(),disposers:Function[]=[],tools=new Map<string,any>();
  let limit=1;
  const ctx:any={get:()=>undefined,on:events.on.bind(events),
    inject:(names:string[],fn:Function)=>{if(names.includes('settings'))fn({settings:{describe:()=>[{ns:'dsh-graph-host',value:{apiConcurrencyLimit:limit}}]},effect:(op:Function)=>op()});},
    effect:(fn:Function)=>{const d=fn();if(typeof d==='function')disposers.push(d);return d;},
    tools:{register:(tool:any)=>{tools.set(tool.name,tool);return()=>{};},get:()=>({})}};
  const root=join(mkdtempSync(join(tmpdir(),'graph-native-live-')),'.dsh-graph');
  init(root);registerManagedWorkspace(root);
  writeFileSync(join(root,'autopilot-children.json'),JSON.stringify([{childId:'managed-a'},{childId:'managed-b'}]));
  apply(ctx,{root});
  let started=0;
  const streams=['managed-a','managed-b'].map(sessionId=>events.waterfall(events,'llm/stream',{sessionId},()=> (async function*(){started++;yield 'reply';})()));
  const pending=streams.map((s:any)=>s.next());
  try{
    await flush();t.mock.timers.tick(3000);await flush();assert.equal(started,1);
    limit=2;events.emit('settings/document-updated','dsh-graph-host',2);
    await pending[1];assert.equal(started,2,'raising the actual profile setting wakes the existing queue');
    const status=await tools.get('autopilot_status').run({workspace:join(root,'..')},{});
    assert.equal(status.scheduler.apiQueue.limit,2);assert.equal(status.scheduler.apiQueue.active,2);
  }finally{
    for(const stream of streams)await stream.return();
    await Promise.allSettled(pending);
    for(const dispose of disposers.reverse())dispose();await events.scope?.dispose?.();
  }
});

test('native host releases a stalled managed stream after first chunk and advances its shared queue',{skip:!Context},async(t)=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:10000});
  const events=new Context(),disposers:Function[]=[],tools=new Map<string,any>();
  const ctx:any={get:()=>undefined,on:events.on.bind(events),
    inject:(names:string[],fn:Function)=>{if(names.includes('settings'))fn({settings:{describe:()=>[{ns:'dsh-graph-host',value:{apiConcurrencyLimit:1}}]},effect:(op:Function)=>op()});},
    effect:(fn:Function)=>{const d=fn();if(typeof d==='function')disposers.push(d);return d;},
    tools:{register:(tool:any)=>{tools.set(tool.name,tool);return()=>{};},get:()=>({})}};
  const root=join(mkdtempSync(join(tmpdir(),'graph-native-idle-')),'.dsh-graph');
  init(root);registerManagedWorkspace(root);
  writeFileSync(join(root,'autopilot-children.json'),JSON.stringify([{childId:'stall-a'},{childId:'queued-b'}]));
  apply(ctx,{root});
  let reads=0,started=0;
  const stalled=events.waterfall(events,'llm/stream',Object.freeze({sessionId:'stall-a'}),()=>({
    [Symbol.asyncIterator](){return this;},
    next:()=>++reads===1?Promise.resolve({value:'first',done:false}):new Promise(()=>{}),
  }));
  const next=events.waterfall(events,'llm/stream',{sessionId:'queued-b'},()=> (async function*(){started++;yield 'second';})());
  let failure:any;
  try{
    await stalled.next();
    const waiting=stalled.next().catch((error:any)=>{failure=error;});
    const queued=next.next();await flush();
    const supervisor=events.waterfall(events,'llm/stream',{sessionId:'supervisor'},()=> (async function*(){yield 'direct';})());
    assert.equal((await supervisor.next()).value,'direct');await supervisor.return();
    assert.equal(started,0);
    t.mock.timers.tick(300000);await flush();await waiting;
    assert.equal(failure?.code,'GRAPH_RESPONSE_IDLE_TIMEOUT');
    assert.equal((await queued).value,'second');assert.equal(started,1);
    const status=await tools.get('autopilot_status').run({workspace:join(root,'..')},{});
    assert.equal(status.scheduler.apiQueue.active,1);assert.equal(status.scheduler.apiQueue.queued,0);
    assert.equal(status.scheduler.apiQueue.responseIdleTimeoutMs,300000);
  }finally{
    await next.return();await stalled.return();
    for(const dispose of disposers.reverse())dispose();await events.scope?.dispose?.();
  }
});
