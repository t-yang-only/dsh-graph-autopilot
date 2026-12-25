import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {setImmediate as turn} from 'node:timers/promises';
const threads=createRequire(import.meta.url)('node:worker_threads');
let serial=0;
async function fixture(t:any,run:(reader:any,workers:any[])=>Promise<void>){
 const original=threads.Worker,workers:any[]=[];
 class FakeWorker extends EventEmitter {
  messages:any[]=[];terminated=false;
  constructor(){super();workers.push(this)}
  ref(){} unref(){}
  postMessage(message:any){this.messages.push(message)}
  async terminate(){this.terminated=true;this.emit('exit',1);return 1}
 }
 threads.Worker=FakeWorker;syncBuiltinESMExports();
 t.mock.timers.enable({apis:['setTimeout']});
 const reader=await import('../session-insight-reader.ts?recovery='+ ++serial);
 try{await run(reader,workers)}finally{
  await reader.disposeSessionInsights?.();t.mock.timers.reset();
  threads.Worker=original;syncBuiltinESMExports();
 }
}
test('stalled statistics time out, terminate the reader, and allow the next task to load',async t=>fixture(t,async(reader,workers)=>{
 let failure='';const stalled=reader.readSessionInsights('stalled').catch((e:Error)=>{failure=e.message});
 const next=reader.readSessionInsights('next');
 t.mock.timers.tick(15001);await turn();
 assert.match(failure,/timed out/i,'a stalled log must release background capacity');
 assert.equal(workers[0].terminated,true);assert.equal(workers.length,2);
 const message=workers[1].messages[0];assert.equal(message.file,'next');
 workers[1].emit('message',{id:message.id,value:{usage_total:42}});
 assert.equal((await next).usage_total,42);await stalled;
}));
test('duplicate log requests share one read and a queue has a fixed admission limit',async t=>fixture(t,async(reader,workers)=>{
 const first=reader.readSessionInsights('same'),duplicate=reader.readSessionInsights('same');
 assert.equal(first,duplicate);const rest=[];
 for(let i=1;i<32;i++)rest.push(reader.readSessionInsights('file-'+i).catch(()=>null));
 await assert.rejects(reader.readSessionInsights('overflow'),/queue.*full/i);
 assert.equal(workers[0].messages.length,1);
 const done=first.catch(()=>null);await reader.disposeSessionInsights();await Promise.all([done,...rest]);
}));
test('reader crash rejects only its current file, ignores stale messages, and recovers queued files',async t=>fixture(t,async(reader,workers)=>{
 const failed=reader.readSessionInsights('bad').catch((e:Error)=>e.message);
 const next=reader.readSessionInsights('good');const stale=workers[0].messages[0];
 workers[0].emit('error',Error('reader crashed'));await turn();
 assert.equal(await failed,'reader crashed');assert.equal(workers.length,2);
 workers[0].emit('message',{id:stale.id,value:{usage_total:999}});
 const good=workers[1].messages[0];workers[1].emit('message',{id:good.id,value:{usage_total:7}});
 assert.equal((await next).usage_total,7);
}));
test('plugin disposal settles active and queued reads and closes its worker',async t=>fixture(t,async(reader,workers)=>{
 const a=reader.readSessionInsights('a').catch((e:Error)=>e.message),b=reader.readSessionInsights('b').catch((e:Error)=>e.message);
 assert.equal(typeof reader.disposeSessionInsights,'function');
 await reader.disposeSessionInsights();await reader.disposeSessionInsights();
 assert.match(await a,/disposed/i);assert.match(await b,/disposed/i);assert.equal(workers[0].terminated,true);
}));
test('replacement waits for termination and gives queued files their own deadline',async t=>fixture(t,async(reader,workers)=>{
 const a=reader.readSessionInsights('slow').catch((e:Error)=>e.message);
 let finish!:(code:number)=>void;workers[0].terminate=()=>new Promise<number>(resolve=>{finish=resolve});
 t.mock.timers.tick(10000);const b=reader.readSessionInsights('queued');
 t.mock.timers.tick(5001);await turn();assert.match(await a,/timed out/i);assert.equal(workers.length,1);
 finish(1);await turn();assert.equal(workers.length,2);
 t.mock.timers.tick(14999);const msg=workers[1].messages[0];workers[1].emit('message',{id:msg.id,value:{usage_total:8}});
 assert.equal((await b).usage_total,8);
}));
test('a synchronous dispatch failure clears its reservation before the next file',async t=>fixture(t,async(reader,workers)=>{
 const a=reader.readSessionInsights('first');const msg=workers[0].messages[0];
 workers[0].postMessage=()=>{throw Error('dispatch failed')};
 const b=reader.readSessionInsights('bad').catch((e:Error)=>e.message),c=reader.readSessionInsights('last');
 workers[0].emit('message',{id:msg.id,value:null});await a;await turn();assert.equal(await b,'dispatch failed');
 const next=workers[1].messages[0];workers[1].emit('message',{id:next.id,value:{usage_total:9}});assert.equal((await c).usage_total,9);
}));
