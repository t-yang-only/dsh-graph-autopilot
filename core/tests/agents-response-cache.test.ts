import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Exercise the actual host closure with a controlled collector and clock.
function harness() {
  const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
  const start=source.indexOf('  const attemptAgentsResponseCache = new Map();');
  const end=source.indexOf('\n  // GUI 派发的子代理',start);
  assert.ok(start>=0&&end>start,'host response cache closure must be present');
  let now=0;
  const calls:Array<{root:string;resolve:(value:any)=>void;reject:(error:Error)=>void}>=[];
  const collect=(root:string)=>new Promise((ok,fail)=>calls.push({root,resolve:ok,reject:fail}));
  const read=new Function('resolve','collectAttemptAgents','Date','performance',source.slice(start,end)+'\nreturn collectAttemptAgentsCached;')(
    resolve,collect,{now:()=>now},{now:()=>now});
  return{read,calls,time:(value:number)=>{now=value;},tick:()=>Promise.resolve()};
}

test('pending execution-board requests share one collection beyond the snapshot TTL',async()=>{
  const h=harness();
  const first=h.read('workspace-a');await h.tick();
  h.time(5000);
  const second=h.read('workspace-a');await h.tick();
  const count=h.calls.length;
  for(const call of h.calls)call.resolve({agents:[]});
  await Promise.all([first,second]);
  assert.equal(count,1,'slow collection must not expire while still pending');
  assert.equal(second,first,'all waiting panels observe the same result');
});

test('snapshot TTL begins at successful completion and expired refreshes coalesce',async()=>{
  const h=harness();
  const first=h.read('workspace-a');await h.tick();
  h.time(5000);h.calls[0].resolve({agents:[{id:'first'}]});await first;
  h.time(6400);
  assert.equal(h.read('workspace-a'),first,'slow collection still gets a full snapshot TTL');
  h.time(6501);
  const refresh=h.read('workspace-a'),other=h.read('workspace-a');await h.tick();
  assert.equal(refresh,other);assert.equal(h.calls.length,2);
  h.calls[1].resolve({agents:[{id:'updated'}]});
  assert.equal((await refresh).agents[0].id,'updated');
});

test('failed collection reaches every waiter and permits an immediate retry',async()=>{
  const h=harness();
  const first=h.read('workspace-a'),second=h.read('workspace-a');await h.tick();
  const settled=Promise.allSettled([first,second]);
  h.calls[0].reject(new Error('temporary usage failure'));
  const results=await settled;
  assert.ok(results.every(result=>result.status==='rejected'));
  const retry=h.read('workspace-a');await h.tick();
  assert.equal(h.calls.length,2);
  h.calls[1].resolve({agents:[]});await retry;
});

test('workspace results remain isolated while equivalent paths share one lookup',async()=>{
  const h=harness();
  const first=h.read('workspace-a'),alias=h.read('workspace-a/nested/..'),other=h.read('workspace-b');await h.tick();
  assert.equal(first,alias);assert.notEqual(first,other);assert.equal(h.calls.length,2);
  h.calls[0].resolve({agents:[{id:'a'}]});h.calls[1].resolve({agents:[{id:'b'}]});
  assert.equal((await first).agents[0].id,'a');assert.equal((await other).agents[0].id,'b');
});

test('completed snapshots are bounded without evicting an unfinished collection',async()=>{
  const h=harness();
  const pending=h.read('pending-workspace');await h.tick();
  for(let i=0;i<17;i++){
    const result=h.read('finished-'+i);await h.tick();h.calls.at(-1)!.resolve({agents:[]});await result;
  }
  h.time(100);
  assert.equal(h.read('pending-workspace'),pending,'snapshot eviction must preserve in-flight deduplication');
  const count=h.calls.length;
  const evicted=h.read('finished-0');await h.tick();
  assert.equal(h.calls.length,count+1,'oldest completed snapshot should have been evicted');
  h.calls.at(-1)!.resolve({agents:[]});h.calls[0].resolve({agents:[]});
  await Promise.all([pending,evicted]);
});
