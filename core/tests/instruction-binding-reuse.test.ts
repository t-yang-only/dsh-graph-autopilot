import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isPromptReceiptAccepted,instructionRetryReason} from '../autopilot.ts';
import {shutdownAllows} from '../shutdown.ts';

const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
function harness(missing=false){
 const start=source.indexOf('  const instructionDeliveries ='),end=source.indexOf('  // [v0.44]',start);
 assert.ok(start>=0&&end>start);
 const records=Array.from({length:2},(_,i)=>({id:'ins-'+i,goal:'g-001',text:'guide-'+(i+1),status:'queued',attempts:0,childId:null as string|null,lastAttemptAt:null as string|null,createdAt:'2020-01-01'}));
 let reads=0,statusReads=0,posted=0,enqueued=0,current='child-1';const sent:string[]=[],marks:any[]=[];
 const deps={listInstructions:()=>records,readGoalBinding:()=>{reads++;return missing?null:{child_id:current,parent_session_id:'parent',goal:{meta:{status:'in_progress'}}}},
 readAutopilotState:()=>({}),shutdownAllows,instructionRetryReason,
 loadGoal:()=>{statusReads++;return{meta:{status:'in_progress'}}},findGoalFile:()=>'',
 postCollab:()=>{posted++;return{entry:{text:'new guidance'}}},enqueueInstruction:()=>{enqueued++;return{id:'ins-new'}},readCollab:()=>[],
 childLiveState:()=> 'running',ctx:{get:(name:string)=>name==='agents'?{get:()=>({session:{header:{parentSession:'parent'}}})}:{prompt:async(req:any)=>{sent.push(req.childSessionId);current='child-2';return{messageId:'accepted'}}}},
 readSupervisorSession:()=> 'parent',markInstructionDelivered:(_root:any,id:string,options:any)=>{marks.push(options);const record=records.find(r=>r.id===id);if(options.delivered&&record)record.status='delivered'},
 appendEvent:()=>{},randomUUID:()=> 'request',isPromptReceiptAccepted,performance:{now:()=>0}};
 const api=new Function(...Object.keys(deps),source.slice(start,end)+'return {retry:retryQueuedInstructions,inject:injectTaskInstruction};')(...Object.values(deps));
 return{api,records,sent,marks,reads:()=>reads,statusReads:()=>statusReads,posted:()=>posted,enqueued:()=>enqueued};
}

test('recovery shares one freshly read binding within each synchronous instruction, then rereads after host await',async()=>{
 const h=harness();await h.api.retry('root');
 assert.deepEqual(h.sent,['child-1','child-2'],'the next delivery must observe the replacement binding');
 assert.equal(h.reads(),2,'one authoritative binding lookup per instruction');
 assert.equal(h.statusReads(),0,'the binding already includes the freshly read goal document');
 assert.equal(h.posted(),0);assert.equal(h.enqueued(),0);
});

test('a missing recovery binding remains waiting without a duplicate lookup or fabricated delivery',async()=>{
 const h=harness(true);await h.api.retry('root');
 assert.equal(h.reads(),2);assert.equal(h.sent.length,0);assert.equal(h.marks.length,2);
 assert.ok(h.marks.every(x=>x.delivered===false&&x.attempted===false));
 assert.equal(h.statusReads(),2,'goals without a binding still need a real status lookup');
});

test('ordinary new guidance keeps its own authoritative binding lookup',async()=>{
 const h=harness();await h.api.inject('root','g-001','new guidance');
 assert.equal(h.reads(),1);assert.deepEqual(h.sent,['child-1']);
 assert.equal(h.posted(),1);assert.equal(h.enqueued(),1);
});

test('replacement child receives queued guidance immediately despite old child retry cooldown',async()=>{
 const h=harness();
 h.records[0].attempts=5;
 h.records[0].childId='old-child';
 h.records[0].lastAttemptAt=new Date().toISOString();
 h.records[1].status='delivered';
 await h.api.retry('root');
 assert.deepEqual(h.sent,['child-1']);
 assert.equal(h.records[0].status,'delivered');
 await h.api.retry('root');
 assert.deepEqual(h.sent,['child-1'],'a delivered instruction must not be sent again');
 assert.equal(h.posted(),0);assert.equal(h.enqueued(),0);
});

test('retry cooldown still applies to the same or absent child binding',()=>{
 const item={goal:'g-001',text:'guide',attempts:5,childId:'child-1',lastAttemptAt:new Date().toISOString()};
 assert.equal(instructionRetryReason(item,{},'in_progress','child-1'),'retry_cooldown');
 assert.equal(instructionRetryReason(item,{},'in_progress',null),'retry_cooldown');
 assert.equal(instructionRetryReason(item,{},'in_progress','child-2'),null);
 assert.equal(instructionRetryReason(item,{},'delivered','child-2'),'delivered');
 assert.equal(instructionRetryReason({...item,text:''},{},'in_progress','child-2'),'missing_text');
});
