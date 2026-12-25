import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {shutdownAllows} from '../shutdown.ts';
import {instructionRetryReason} from '../autopilot.ts';

const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
function harness(list:(root:string)=>any[],inject:(root:string)=>Promise<any>,state:any={},statuses:Record<string,string>={},scanCost=0) {
  let clock=0;
  const comment=source.indexOf('  // Durable outbox recovery:');
  const end=source.indexOf('  // [v0.44]',comment);
  assert.ok(comment>=0&&end>comment);
  return new Function('listInstructions','readGoalBinding','injectTaskInstruction','appendEvent','markInstructionDelivered','readAutopilotState','shutdownAllows','instructionRetryReason','loadGoal','findGoalFile','performance',
    source.slice(comment,end)+'return retryQueuedInstructions;')(
      list,()=>{clock+=scanCost;return{child_id:'child'}},inject,()=>{},()=>{},()=>state,shutdownAllows,instructionRetryReason,(id:string)=>({meta:{status:statuses[id]??'in_progress'}}),(_root:string,id:string)=>id,{now:()=>clock});
}
const item={id:'ins-1',goal:'g-001',text:'guide',status:'queued',attempts:0,createdAt:'2020-01-01'};

test('slow instruction recovery yields host turns while retaining single-flight and all guidance',async()=>{
 let sent=0,seenAtHostTurn=-1;
 const rows=Array.from({length:12},(_,i)=>({...item,id:'ins-'+i,text:'guide-'+i}));
 const retry=harness(()=>rows,async()=>{sent++;return{waiting:true}},{},{},12);
 const turn=new Promise<void>(resolve=>setImmediate(()=>{seenAtHostTurn=sent;resolve()}));
 const first=retry('root'),second=retry('root');
 await Promise.all([first,second,turn]);
 assert.ok(seenAtHostTurn>0&&seenAtHostTurn<rows.length,'host turn must run before the slow batch finishes');
 assert.equal(sent,rows.length,'overlapping ticks must preserve one delivery per instruction');
});

test('recovery collapses legacy duplicate guidance within one pass',async()=>{
 let sent=0;
 const rows=[
  {...item,id:'dup-1',goal:'g-017',team:'backend',text:'等待授权基线',delivery:'guide'},
  {...item,id:'dup-2',goal:'g-017',team:'backend',text:'等待授权基线',delivery:'guide'},
  {...item,id:'dup-3',goal:'g-017',team:'backend',text:'等待授权基线',delivery:'guide'},
  {...item,id:'other',goal:'g-017',team:'backend',text:'恢复后重新检查',delivery:'guide'},
 ];
 const retry=harness(()=>rows,async()=>{sent++;return{waiting:true}});
 await retry('root');
 assert.equal(sent,2,'legacy duplicates must not consume one delivery attempt each');
});

test('forced shutdown during a yielded recovery prevents remaining deliveries',async()=>{
 const state:any={shutdown:{phase:'draining',goalIds:['g-001']}};let sent=0;
 const rows=Array.from({length:12},(_,i)=>({...item,id:'ins-'+i}));
 const retry=harness(()=>rows,async()=>{sent++;return{waiting:true}},state,{},12);
 const turn=new Promise<void>(resolve=>setImmediate(()=>{state.shutdown.phase='forcing';resolve()}));
 await Promise.all([retry('root'),turn]);
 assert.equal(sent,1,'resume must reread the stop cutoff before the next instruction');
});

test('automatic recovery retains delivered and draft guidance without waking their old children',async()=>{
 let sent=0;
 const rows=['done','draft','blocked','live'].map(goal=>({...item,id:goal,goal}));
 await harness(()=>rows,async()=>{sent++;return {delivered:true};},{},{done:'delivered',draft:'draft',blocked:'blocked',live:'in_progress'})('root');
 assert.equal(sent,2,'technical guidance to a blocked live child remains possible without replaying completed or draft work');
});

test('draining recovery sends only captured goals and stops at force/finalization cutoffs',async()=>{
 const state:any={shutdown:{phase:'draining',goalIds:['g-001']}};
 let sent=0;
 const retry=harness(()=>[item,{...item,id:'ins-2',goal:'g-002'}],async()=>{sent++;return {delivered:true};},state);
 await retry('root');assert.equal(sent,1,'uncaptured work must remain queued');
 state.shutdown.finalizing=true;await retry('root');assert.equal(sent,1);
 state.shutdown={phase:'forcing',goalIds:['g-001']};await retry('root');assert.equal(sent,1);
});

test('the real shutdown tick continues durable guidance while captured work remains active',async()=>{
 const start=source.indexOf('    function shutdownTick(root) {');
 const end=source.indexOf('    function autopilotStop(',start);
 assert.ok(start>=0&&end>start);
 let calls=0;
 const state:any={shutdown:{phase:'draining',goalIds:['g-001']}};
 const deps={shutdownOperations:new Map(),reconcileExecutionLeases:()=>{},readAutopilotState:()=>state,
  loadGoal:()=>({meta:{status:'in_progress'}}),findGoalFile:()=>'',runnersForRoot:()=>[{current:{goalId:'g-001'}}],
  shutdownSnapshot:()=>({remaining:1}),retryQueuedInstructions:async()=>{calls++;},appendEvent:()=>{},autopilotLog:()=>{}};
 const tick=new Function(...Object.keys(deps),source.slice(start,end)+'return shutdownTick;')(...Object.values(deps));
 tick('root');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
 state.shutdown.phase='stopped';tick('root');assert.equal(calls,1);
});

test('overlapping recovery ticks share one instruction delivery for the same workspace',async()=>{
  let calls=0,release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve;});
  const retry=harness(()=>[item],async()=>{calls++;await wait;return {delivered:true};});
  const first=retry('root'),second=retry('root');
  try { assert.equal(calls,1,'a slow host receipt must not duplicate the prompt on the next tick'); }
  finally {release();await Promise.allSettled([first,second]);}
});

test('a failed outbox read releases the workspace guard and other workspaces remain independent',async()=>{
  let broken=true,calls=0;
  const retry=harness(root=>{if(root==='broken'&&broken)throw Error('corrupt outbox');return [item];},async()=>{calls++;return {waiting:true};});
  await assert.rejects(retry('broken'),/corrupt outbox/);
  await retry('healthy');broken=false;await retry('broken');
  assert.equal(calls,2);
});

test('timer observes asynchronous outbox recovery failures instead of leaving an unhandled rejection',()=>{
  const at=source.indexOf('void scheduleSchedulerTask(r, "instruction-recovery", () => retryQueuedInstructions(r))');
  assert.ok(at>=0);
  assert.match(source.slice(at,at+600),/retryQueuedInstructions\(r\)\)\.catch\(/);
  assert.match(source.slice(at,at+600),/instruction_recovery_failed/);
});

test('the actual timer catch reports a rejected recovery promise without changing the outbox',async()=>{
  const start=source.indexOf('          void scheduleSchedulerTask(r, "instruction-recovery", () => retryQueuedInstructions(r))');
  const end=source.indexOf('          const liveRunner',start);
  assert.ok(start>=0&&end>start);
  const events:any[]=[],warnings:any[]=[],scheduled:any[]=[];
  const run=new Function('scheduleSchedulerTask','retryQueuedInstructions','r','appendEvent','console',source.slice(start,end));
  run((root:any,operation:any,task:any)=>{scheduled.push({root,operation});return Promise.resolve().then(task);},
    ()=>Promise.reject(Error('outbox is unreadable')),'root',(_root:any,event:any)=>events.push(event),{warn:(...args:any[])=>warnings.push(args)});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(scheduled,[{root:'root',operation:'instruction-recovery'}]);
  assert.equal(events.length,1);
  assert.equal(events[0].event,'autopilot.instruction_recovery_failed');
  assert.match(events[0].details.error,/outbox is unreadable/);
  assert.equal(warnings.length,1);
});
