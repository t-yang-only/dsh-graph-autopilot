import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../dsh-graph-host/lib/client/background-budget.js',import.meta.url),'utf8');
const install=new Function(source+';return installGraphBackgroundBudget;')();
const settle=()=>new Promise(r=>setImmediate(r));
test('background budget holds slots through body completion and coalesces partial JSON responses',async()=>{
 const h=harness();let first:any,second:any;
 const a=h.target.fetch('/dsh-whale/wait.json'),b=h.target.fetch('/dsh-whale/last-turn.json'),c=h.target.fetch('/dsh-purge/rewind');
 try{
  await settle();assert.equal(h.requests.length,2);
  h.requests[0].resolve(new Response(new ReadableStream({start(controller){first=controller;controller.enqueue(new TextEncoder().encode('{'));}})));
  h.requests[1].resolve(new Response(new ReadableStream({start(controller){second=controller;controller.enqueue(new TextEncoder().encode('{'));}})));
  await settle();await settle();assert.equal(h.requests.length,2,'response headers must not free a still-transferring connection');
  const same=h.target.fetch('/dsh-whale/wait.json');
  first.enqueue(new TextEncoder().encode('"ok":true}'));first.close();
  const [ra,rs]=await Promise.all([a,same]);assert.deepEqual(await ra.json(),{ok:true});assert.deepEqual(await rs.json(),{ok:true});
  await settle();assert.equal(h.requests.length,3);
  second.enqueue(new TextEncoder().encode('}'));second.close();h.requests[2].resolve(new Response('{}'));await Promise.all([b,c]);
 }finally{first?.error(Error('cleanup'));second?.error(Error('cleanup'));h.release();await Promise.allSettled([a,b,c]);}
});
function harness(){const requests:any[]=[];const target:any={location:{href:'http://local/'},fetch:(input:any,init:any)=>new Promise((resolve,reject)=>{requests.push({input,init,resolve,reject});init?.signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true})})};const original=target.fetch;const release=install(target);return{target,requests,release,original}}
test('body transfer failures release budget slots and permit fresh retries',async()=>{
 const h=harness();try{
  const a=h.target.fetch('/dsh-whale/wait.json').catch((error:any)=>error.message);await settle();
  h.requests[0].resolve(new Response(new ReadableStream({start(controller){controller.error(Error('body disconnected'));}})));
  assert.equal(await a,'body disconnected');assert.equal(h.target[Symbol.for('dsh.graph.background-budget')].active,0);
  const b=h.target.fetch('/dsh-whale/wait.json');await settle();assert.equal(h.requests.length,2);h.requests[1].resolve(new Response('{}'));assert.deepEqual(await(await b).json(),{});
 }finally{h.release()}
});

test('background polling shares one request and gives each subscriber an independently readable response',async()=>{
 const h=harness();try{const a=h.target.fetch('/dsh-whale/wait.json'),b=h.target.fetch('/dsh-whale/wait.json');await settle();assert.equal(h.requests.length,1);h.requests[0].resolve(new Response('{"ready":true}'));const [ra,rb]=await Promise.all([a,b]);assert.notEqual(ra,rb);assert.deepEqual(await ra.json(),{ready:true});assert.deepEqual(await rb.json(),{ready:true});const c=h.target.fetch('/dsh-whale/wait.json');await settle();assert.equal(h.requests.length,2);h.requests[1].resolve(new Response('{}'));await c;}finally{h.release()}
});
test('background budget has at most two active polls while page/session/write/model requests bypass unchanged',async()=>{
 const h=harness();try{const a=h.target.fetch('/dsh-whale/wait.json'),b=h.target.fetch('/dsh-whale/last-turn.json'),c=h.target.fetch('/dsh-purge/rewind');await settle();assert.equal(h.requests.length,2);
 const opts={method:'POST',body:'test'},ordinary=[h.target.fetch('/api/session/list'),h.target.fetch('/api/dsh-graph/agents'),h.target.fetch('/v1/chat/completions',opts),h.target.fetch('/dsh-purge/rewind',opts),h.target.fetch('https://external/dsh-whale/wait.json')];assert.equal(h.requests.length,7);assert.equal(h.requests[4].init,opts);assert.equal(h.requests[5].init,opts);
 h.requests[0].resolve(new Response('{}'));await a;await settle();assert.equal(h.requests.length,8);for(const r of h.requests.slice(1))r.resolve(new Response('{}'));await Promise.all([b,c,...ordinary]);}finally{h.release()}
});
test('a subscriber abort cannot cancel another; query, headers and credentials never share requests',async()=>{
 const h=harness();try{const controller=new AbortController();const a=h.target.fetch('/dsh-whale/wait.json',{signal:controller.signal}).catch((e:any)=>e.name),b=h.target.fetch('/dsh-whale/wait.json');await settle();controller.abort();assert.equal(await a,'AbortError');assert.equal(h.requests[0].init.signal.aborted,false);h.requests[0].resolve(new Response('{}'));await b;
 const p1=h.target.fetch('/dsh-whale/wait.json?q=1'),p2=h.target.fetch('/dsh-whale/wait.json?q=2');await settle();assert.equal(h.requests.length,3);h.requests[1].resolve(new Response('{}'));h.requests[2].resolve(new Response('{}'));await Promise.all([p1,p2]);
 const p3=h.target.fetch('/dsh-whale/wait.json',{headers:{authorization:'fixture-a'}}),p4=h.target.fetch('/dsh-whale/wait.json',{headers:{authorization:'fixture-b'}});await settle();assert.equal(h.requests.length,5);h.requests[3].resolve(new Response('{}'));h.requests[4].resolve(new Response('{}'));await Promise.all([p3,p4]);}finally{h.release()}
});
test('disposal aborts pending work, restores fetch, and errors do not poison retries',async()=>{
 const h=harness();const a=h.target.fetch('/dsh-whale/wait.json').catch((e:any)=>e.message);await settle();h.requests[0].reject(Error('temporary'));assert.equal(await a,'temporary');const b=h.target.fetch('/dsh-whale/wait.json').catch((e:any)=>e.name);await settle();assert.equal(h.requests.length,2);h.release();assert.equal(await b,'AbortError');assert.equal(h.target.fetch,h.original);
});
test('hung background polls time out and release all connection slots',async()=>{
 const timers:Function[]=[];const setup=new Function('setTimeout','clearTimeout',source+';return installGraphBackgroundBudget;')((f:Function)=>{timers.push(f);return f},()=>{});const target:any={location:{href:'http://local/'},fetch:()=>new Promise(()=>{})};const cleanup=setup(target);try{const a=target.fetch('/dsh-whale/wait.json').catch((e:any)=>e.name),b=target.fetch('/dsh-purge/rewind').catch((e:any)=>e.name);await settle();for(const t of timers)t();assert.deepEqual(await Promise.all([a,b]),['TimeoutError','TimeoutError']);assert.equal(target[Symbol.for('dsh.graph.background-budget')].active,0)}finally{cleanup()}
});
