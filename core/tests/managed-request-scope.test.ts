import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphRequestScope, createRequestGovernor } from '../request-governor.ts';
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const source=async function*(){yield 'reply';};

test('ordinary conversations bypass a full managed queue without waiting for its start interval',async()=>{
  const g=createRequestGovernor({limit:1,startIntervalMs:3000});
  const scope=createGraphRequestScope({parent:()=>null});
  const release=await g.acquire();
  try {
    for(const options of [{sessionId:'main'},{sessionId:'other-workspace'},{sessionId:'graph-supervisor'},{}]){
      let called=false;
      const stream=scope.stream(g,options,()=>{called=true;return source();});
      assert.equal(called,true,'ordinary upstream is called synchronously');
      assert.equal((await stream[Symbol.asyncIterator]().next()).value,'reply');
      assert.equal(g.snapshot().active,1);assert.equal(g.snapshot().queued,0);
    }
  }finally{release();g.dispose();scope.dispose();}
});

test('known Graph children and descendants queue, ordinary sibling subagents bypass',async()=>{
  const parent:Record<string,string>={managed:'main',descendant:'managed',ordinary:'main'};
  const scope=createGraphRequestScope({parent:id=>parent[id]});scope.remember('managed');
  assert.equal(scope.managed('descendant'),true);assert.equal(scope.managed('ordinary'),false);assert.equal(scope.managed('main'),false);
  const g=createRequestGovernor({limit:1,startIntervalMs:0});const release=await g.acquire();
  let called=false;
  const stream=scope.stream(g,{sessionId:'descendant'},async function*(){called=true;yield 1;})[Symbol.asyncIterator]();
  const pending=stream.next();await tick();assert.equal(called,false);assert.equal(g.snapshot().queued,1);
  const ordinary=scope.stream(g,{sessionId:'ordinary'},source)[Symbol.asyncIterator]();await ordinary.next();
  assert.equal(g.snapshot().queued,1);release();await pending;await stream.return?.();g.dispose();scope.dispose();
});

test('first Graph request before receipt is limited while creation parent stays unrestricted',async()=>{
  const scope=createGraphRequestScope({parent:id=>id==='new-child'?'main':null});
  await scope.run('main',async()=>{
    assert.equal(scope.managed('new-child'),true);assert.equal(scope.managed('main'),false);
    assert.equal(scope.managed(undefined),false);return {childId:'new-child'};
  });
  assert.equal(scope.managed('new-child'),true);scope.dispose();
});

test('concurrent Graph creation contexts do not enroll ordinary siblings from another parent',async()=>{
  const parents:Record<string,string>={a:'parent-a',b:'parent-b',ordinary:'parent-b'};
  const scope=createGraphRequestScope({parent:id=>parents[id]});
  await Promise.all([
    scope.run('parent-a',async()=>{await tick();assert.equal(scope.managed('a'),true);assert.equal(scope.managed('ordinary'),false);return {childId:'a'};}),
    scope.run('parent-b',async()=>{await tick();assert.equal(scope.managed('b'),true);assert.equal(scope.managed('parent-b'),false);return {childId:'b'};}),
  ]);scope.dispose();
});

test('restored identities and legacy recovery indexes preserve limits without capturing their parents',()=>{
  const scope=createGraphRequestScope({parent:id=>id==='nested'?'restored':null,known:id=>id==='legacy'});
  scope.remember('restored');assert.equal(scope.managed('nested'),true);assert.equal(scope.managed('legacy'),true);assert.equal(scope.managed('main'),false);scope.dispose();
});

test('missing identity, unknown registry and cyclic ancestry cannot hang or limit ordinary calls',()=>{
  const scope=createGraphRequestScope({parent:id=>{if(id==='broken')throw Error('registry offline');return id==='a'?'b':id==='b'?'a':null;}});
  for(const id of [undefined,'',null,'a','broken','unrelated'])assert.equal(scope.managed(id),false);scope.dispose();
});

test('ordinary requests still pass when Graph unload cancels its own queue',async()=>{
  const scope=createGraphRequestScope({parent:()=>null});const g=createRequestGovernor();g.dispose();
  const iterator=scope.stream(g,{sessionId:'ordinary'},source)[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value,'reply');scope.dispose();
});
