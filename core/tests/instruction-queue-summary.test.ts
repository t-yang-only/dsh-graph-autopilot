import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as autopilot from '../autopilot.ts';

test('queue summary preserves every receipt while separating current scope and historical waits',()=>{
 const summarize=(autopilot as any).summarizeInstructions;
 assert.equal(typeof summarize,'function');
 const rows=[['done','delivered'],['blocked','blocked'],['draft','draft'],['next','planning'],['live','in_progress']];
 const statuses=Object.fromEntries(rows);
 const items=rows.map(([goal])=>({id:goal,goal,text:'guide',status:'queued',attempts:0}));
 const state={shutdown:{phase:'draining',goalIds:['live']}};
 const before=JSON.stringify(items);let reads=0;
 const out=summarize(items,state,(goal:string)=>{reads++;return statuses[goal];});
 assert.equal(out.queued,5);assert.equal(out.actionable,1);assert.equal(out.held,4);
 assert.equal(out.byGoalStatus.delivered,1);assert.equal(out.byGoalStatus.blocked,1);
 assert.equal(out.reasons.outside_shutdown,2);
 assert.equal(JSON.stringify(items),before,'summary must not acknowledge or delete records');
 assert.equal(reads,5);
});

test('unreadable targets and missing text stay held; repeated goals are read only once per summary',()=>{
 const summarize=(autopilot as any).summarizeInstructions;
 assert.equal(typeof summarize,'function');let reads=0;
 const out=summarize([{id:'1',goal:'bad',text:'a',status:'queued'},{id:'2',goal:'bad',text:'b',status:'queued'},
  {id:'3',goal:'live',text:'',recoveryMissing:true,status:'queued'},{id:'4',goal:'old',text:'x',status:'delivered'}],{},()=>{reads++;throw Error('missing file');});
 assert.equal(out.queued,3);assert.equal(out.actionable,0);assert.equal(out.held,3);
 assert.equal(out.delivered,1);assert.equal(reads,2);
});

test('bounded instruction retries expose cooldown and rearm into a fresh epoch',()=>{
 const reason=(autopilot as any).instructionRetryReason;
 const now=new Date().toISOString();
 assert.equal(reason({goal:'g',text:'x',attempts:5,lastAttemptAt:now},{},'in_progress'),'retry_cooldown');
 const old=new Date(Date.now()-11*60*1000).toISOString();
 assert.equal(reason({goal:'g',text:'x',attempts:5,lastAttemptAt:old},{},'in_progress'),null);
});

test('summary reflects the replacement binding and reads each goal binding once',()=>{
 const now=new Date().toISOString();let bindingReads=0;
 const items=[
  {id:'1',goal:'g',text:'x',status:'queued',attempts:5,childId:'old',lastAttemptAt:now},
  {id:'2',goal:'g',text:'y',status:'queued',attempts:5,childId:'old',lastAttemptAt:now},
  {id:'3',goal:'same',text:'z',status:'queued',attempts:5,childId:'current',lastAttemptAt:now},
 ];
 const out=(autopilot as any).summarizeInstructions(items,{},()=> 'in_progress',(goal:string)=>{
  bindingReads++;return goal==='g'?'new':'current';
 });
 assert.equal(out.actionable,2);assert.equal(out.held,1);
 assert.equal(out.reasons.retry_cooldown,1);assert.equal(bindingReads,2);
});

test('summary preserves the cooldown when a binding is absent, blank or unreadable',()=>{
 const now=new Date().toISOString();
 const item={id:'1',goal:'g',text:'x',status:'queued',attempts:5,childId:'old',lastAttemptAt:now};
 for(const lookup of [()=>null,()=>undefined,()=>'',()=> '   ',()=>{throw Error('unreadable');}]){
  const out=(autopilot as any).summarizeInstructions([item],{},()=> 'in_progress',lookup);
  assert.equal(out.actionable,0);assert.equal(out.reasons.retry_cooldown,1);
 }
});
