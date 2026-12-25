import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,resolve,dirname,basename} from 'node:path';

function harness({cost=12,broken=false}={}){
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('  const AGENTS_LIST_CAP = 500;');
 const end=source.indexOf('  // [v0.65.140]',start);
 assert.ok(start>=0&&end>start);
 const root=resolve('virtual-board'),goal=join(root,'goals','g-1'),attempts=join(goal,'attempts');
 const ids=['att-001','att-002','att-003','att-004'];
 const existing=new Set([join(root,'goals'),join(goal,'goal.md'),attempts,...ids.map(id=>join(attempts,id,'attempt.md'))]);
 let clock=0,reads=0,finished=false;
 const pauses:Array<()=>void>=[];
 const collect=new Function('join','existsSync','readdirSync','loadGoal','readFileSync','writeFileSync','ctx','projectedSessionUsage','childLiveState','performance','setImmediate',source.slice(start,end)+';return collectAttemptAgents;')(
  join,(p:string)=>existing.has(p),(p:string)=>p===join(root,'goals')?['g-1']:p===attempts?ids:[],
  (file:string)=>{clock+=cost;reads++;const id=basename(dirname(file));if(broken&&id==='att-002')throw Error('bad attempt');return{meta:{id,child_id:'child-'+id}}},
  ()=>{throw Error('unexpected optional read')},()=>{throw Error('unexpected fixture write')},{get:()=>null},()=>null,()=> 'gone',
  {now:()=>clock},(callback:()=>void)=>pauses.push(callback));
 const result=collect(root).then((value:any)=>{finished=true;return value});
 const settle=()=>new Promise<void>(ok=>setImmediate(ok));
 const drain=async()=>{for(let i=0;i<20&&!finished;i++){await settle();while(pauses.length)pauses.shift()!();}assert.ok(finished,'collection must finish after yielding');return result;};
 return{result,settle,drain,pauses,reads:()=>reads,finished:()=>finished};
}

test('execution-board collection yields host turns during a slow metadata scan without losing attempts',async()=>{
 const h=harness();await h.settle();
 const yielded=h.pauses.length>0,readBeforeYield=h.reads(),finishedEarly=h.finished();
 const out=await h.drain();
 assert.ok(yielded,'slow metadata must yield a host event-loop turn before completing');
 assert.equal(finishedEarly,false);assert.ok(readBeforeYield<4);
 assert.equal(out.total,4);assert.deepEqual(out.agents.map((x:any)=>x.attempt),['att-004','att-003','att-002','att-001']);
});

test('small fast execution-board scans need no scheduling pause',async()=>{
 const h=harness({cost:0});const out=await h.drain();
 assert.equal(h.pauses.length,0);assert.equal(out.total,4);assert.equal(out.truncated,false);
});

test('cooperative collection keeps scanning after an unreadable attempt and preserves valid rows',async()=>{
 const h=harness({broken:true});const out=await h.drain();
 assert.equal(out.total,3);assert.deepEqual(out.agents.map((x:any)=>x.attempt),['att-004','att-003','att-001']);
});
