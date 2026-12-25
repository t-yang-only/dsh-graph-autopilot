import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {init,createGoal,findGoalFile,loadGoal,saveGoal} from '../ops.ts';
import {reapStaleAttempts,reviewEvidence} from '../autopilot.ts';

function seed(root:string,status:string,child:string,age=600_000){
 const id=createGoal(root,{title:child,version:'standalone',actor:'test'});
 const file=findGoalFile(root,id),doc=loadGoal(file);doc.meta.status=status;saveGoal(file,doc);
 const dir=join(dirname(file),'attempts','att-001');mkdirSync(dir,{recursive:true});
 const attempt=join(dir,'attempt.md');writeFileSync(attempt,'---\n'+JSON.stringify({id:'att-001',goal:id,result:'pending',child_id:child,started_at:new Date(Date.now()-age).toISOString()})+'\n---\n');
 return {id,attempt};
}

test('scoped shutdown recovery only settles captured vanished attempts and never claims completion',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-drain-reap-'));try{
  init(root);const captured=seed(root,'review','gone'),outside=seed(root,'in_progress','outside');
  const live=seed(root,'review','live'),unknown=seed(root,'review','unknown'),young=seed(root,'review','young',60_000);
  const opts={actor:'test',goalIds:[captured.id,live.id,unknown.id,young.id],isLive:(id:string)=>id==='live'?true:id==='unknown'?null:false};
  const result=reapStaleAttempts(root,opts);
  assert.deepEqual(result.reaped.map(x=>x.goal),[captured.id]);
  assert.equal(loadGoal(captured.attempt).meta.result,'cancelled');
  assert.equal(loadGoal(findGoalFile(root,captured.id)).meta.status,'review');
  assert.equal(reviewEvidence(root,captured.id).waiting,undefined,'vanished attempt must not wait forever');
  assert.equal(reviewEvidence(root,captured.id).ok,false,'missing host completion must still require rework/evidence');
  for(const row of [outside,live,unknown,young])assert.equal(loadGoal(row.attempt).meta.result,'pending');
  assert.equal(loadGoal(findGoalFile(root,outside.id)).meta.status,'in_progress');
  assert.equal(reapStaleAttempts(root,{...opts,goalIds:[]}).reaped.length,0);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('actual draining tick recovers scoped attempts before lease reconciliation and skips force/finalization',()=>{
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const a=source.indexOf('    function shutdownTick(root) {'),b=source.indexOf('    function autopilotStop(',a);assert.ok(a>=0&&b>a);
 const calls:string[]=[];const state:any={shutdown:{phase:'draining',goalIds:['captured']}};
 const deps={shutdownOperations:new Map(),readAutopilotState:()=>state,
  reapStaleAttempts:(root:string,opts:any)=>{assert.equal(root,'root');assert.deepEqual(opts.goalIds,['captured']);assert.equal(opts.isLive('gone'),false);assert.equal(opts.isLive('running'),true);assert.equal(opts.isLive('unknown'),true);calls.push('reap');return{reaped:[],kept:[]};},
  reconcileExecutionLeases:()=>calls.push('leases'),childLiveState:(id:string)=>id,
  loadGoal:()=>({meta:{status:'review'}}),findGoalFile:()=>'',runnersForRoot:()=>[{current:{goalId:'captured'}}],
  shutdownSnapshot:()=>({remaining:1}),retryQueuedInstructions:async()=>{},appendEvent:()=>{},autopilotLog:()=>{}};
 const tick=new Function(...Object.keys(deps),source.slice(a,b)+'return shutdownTick;')(...Object.values(deps));
 tick('root');assert.deepEqual(calls,['reap','leases']);
 state.shutdown.finalizing=true;tick('root');assert.deepEqual(calls,['reap','leases']);
 state.shutdown.phase='forcing';state.shutdown.finalizing=false;tick('root');assert.deepEqual(calls,['reap','leases']);
});
