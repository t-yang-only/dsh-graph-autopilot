import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {acknowledgeInstruction,enqueueInstruction,instructionRetryReason,listInstructions,markInstructionDelivered,rearmInstruction} from '../autopilot.ts';
import {shutdownAllows} from '../shutdown.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'graph-outbox-race-'));
 const entry=enqueueInstruction(root,{goal:'g-001',text:'guidance'});
 return {root,entry};
}

for(const status of ['delivered','acked'] as const) test(`stale rearm cannot restore ${status} instruction to queued`,()=>{
 const {root,entry}=fixture();
 markInstructionDelivered(root,entry.id,{childId:'old',delivered:true});
 if(status==='acked') acknowledgeInstruction(root,entry.id);
 const before=listInstructions(root)[0];
 assert.deepEqual(rearmInstruction(root,entry.id),before);
 assert.deepEqual(listInstructions(root)[0],before);
});

for(const status of ['delivered','acked'] as const) test(`late wait and failure preserve ${status} instruction`,()=>{
 const {root,entry}=fixture();
 markInstructionDelivered(root,entry.id,{childId:'old',delivered:true});
 if(status==='acked') acknowledgeInstruction(root,entry.id);
 const before=listInstructions(root)[0];
 for(const result of [{childId:'old',delivered:false,attempted:false,error:'waiting'},{childId:'old',delivered:false,error:'late failure'},{childId:'new',delivered:true}]){
  assert.deepEqual(markInstructionDelivered(root,entry.id,result),before);
  assert.deepEqual(listInstructions(root)[0],before);
 }
});

test('rearm rereads retry budget and cooldown under the outbox lock',()=>{
 const {root,entry}=fixture();
 for(let n=0;n<5;n++) markInstructionDelivered(root,entry.id,{childId:'old',delivered:false,error:'failed'});
 const recent=listInstructions(root)[0];
 assert.deepEqual(rearmInstruction(root,entry.id),recent);
 const file=join(root,'autopilot-instructions.json');
 const data=JSON.parse(readFileSync(file,'utf8'));
 data.instructions[0].lastAttemptAt=new Date(Date.now()-11*60_000).toISOString();
 writeFileSync(file,JSON.stringify(data));
 const rearmed=rearmInstruction(root,entry.id);
 assert.equal(rearmed?.status,'queued');assert.equal(rearmed?.attempts,0);
 assert.ok(rearmed?.lastAttemptAt);
});

for(const terminal of ['delivered','acked'] as const) test(`host skips stale rearm snapshot when receipt became ${terminal}`,async()=>{
 const {root,entry}=fixture();
 const old={...entry,attempts:5,childId:'old',lastAttemptAt:new Date(Date.now()-11*60_000).toISOString()};
 let sent=0;
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('  // Durable outbox recovery:'),end=source.indexOf('  // [v0.44]',start);
 assert.ok(start>=0&&end>start);
 const deps={
  listInstructions:()=>[old],
  readGoalBinding:()=>({child_id:'old',goal:{meta:{status:'in_progress'}}}),
  injectTaskInstruction:async()=>{sent++;return {delivered:true};},
  appendEvent:()=>{},markInstructionDelivered:()=>{},readAutopilotState:()=>({}),
  shutdownAllows,instructionRetryReason,loadGoal:()=>({meta:{status:'in_progress'}}),findGoalFile:()=>'',
  rearmInstruction:()=>{
   markInstructionDelivered(root,entry.id,{childId:'old',delivered:true});
   if(terminal==='acked') acknowledgeInstruction(root,entry.id);
   return rearmInstruction(root,entry.id);
  },
  performance:{now:()=>0},
 };
 const retry=new Function(...Object.keys(deps),source.slice(start,end)+'return retryQueuedInstructions;')(...Object.values(deps));
 await retry(root);
 assert.equal(sent,0);assert.equal(listInstructions(root)[0].status,terminal);
});
