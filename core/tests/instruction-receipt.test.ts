import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {isPromptReceiptAccepted} from '../autopilot.ts';

async function deliver(receipt:any, options:{existingId?:string;records?:any[]}={}) {
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('  const instructionDeliveries =');
 const stop=source.indexOf('\n  };',start)+6;
 const marks:any[]=[];let promptCalls=0;
 const deps={postCollab:()=>({entry:{text:'guide'}}),enqueueInstruction:()=>({id:'ins-1'}),readGoalBinding:()=>({child_id:'child',parent_session_id:'parent'}),childLiveState:()=> 'running',
 ctx:{get:(name:string)=>name==='agents'?{get:()=>({session:{header:{parentSession:'parent'}}})}:{prompt:async()=>{promptCalls++;return receipt;}}},readSupervisorSession:()=> 'parent',
 markInstructionDelivered:(_r:any,_id:any,options:any)=>marks.push(options),appendEvent:()=>{},randomUUID,
 readCollab:()=>[],listInstructions:()=>options.records??[],isPromptReceiptAccepted};
 const inject=new Function(...Object.keys(deps),source.slice(start,stop)+'return injectTaskInstruction;')(...Object.values(deps));
 return {result:await inject('root','g-020','采用现有备份脚本','guide',null,options.existingId??null),marks,get promptCalls(){return promptCalls;}};
}

test('a stale retry never replays an instruction already acknowledged or delivered',async()=>{
 for(const records of [[],[{id:'ins-1',status:'delivered'}]]){
  const out=await deliver({messageId:'unexpected'},{existingId:'ins-1',records});
  assert.equal(out.promptCalls,0,'recheck the durable receipt before contacting the child');
  assert.equal(out.result.skipped,true);
  assert.equal(out.marks.length,0,'preserve the actual acknowledgement');
 }
});

test('缺少真实回执不能计为指令送达',async()=>{
 for(const receipt of [undefined,{}, {result:{ok:false,error:'permission_denied'}}]){
  const {result,marks}=await deliver(receipt);
  assert.equal(result.delivered,false,'无回执不算送达');assert.equal(result.queued,true);assert.equal(marks[0].delivered,false);
 }
});
test('宿主直接messageId和成功远程结果支持真实送达',async()=>{
 for(const receipt of [{messageId:'msg-1'},{result:{ok:true,value:{messageId:'msg-2'}}}]){
  const {result}=await deliver(receipt); assert.equal(result.delivered,true);assert.equal(result.queued,false);
 }
});
