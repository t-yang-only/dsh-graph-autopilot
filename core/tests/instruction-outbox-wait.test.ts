import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,readFileSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {enqueueInstruction,markInstructionDelivered,listInstructions} from '../autopilot.ts';

function fingerprints(root:string){return ['','.last-good','.previous-good'].map(suffix=>{const f=join(root,'autopilot-instructions.json'+suffix),s=statSync(f,{bigint:true});return [suffix,s.ino,s.mtimeNs,s.ctimeNs,readFileSync(f,'utf8')]})}
test('unchanged binding wait retains outbox and recovery snapshots without rewriting them',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-outbox-wait-'));
 try{
  const entry=enqueueInstruction(root,{goal:'g-001',text:'继续完成已批准的任务'});
  const waiting=markInstructionDelivered(root,entry.id,{delivered:false,attempted:false,error:'等待目标重新派发后投递'});
  assert.equal(waiting?.attempts,0);assert.equal(waiting?.lastAttemptAt,null);
  for(const suffix of ['','.last-good','.previous-good'])utimesSync(join(root,'autopilot-instructions.json'+suffix),new Date(1000),new Date(1000));
  const before=fingerprints(root);
  for(let i=0;i<12;i++)markInstructionDelivered(root,entry.id,{delivered:false,attempted:false,error:'等待目标重新派发后投递'});
  assert.deepEqual(fingerprints(root),before,'an unchanged wait must not issue three durable snapshot rewrites per poll');
  assert.equal(listInstructions(root,{pending:true})[0].status,'queued');
 }finally{rmSync(root,{recursive:true,force:true})}
});
test('a changed wait diagnostic and a real child delivery are still persisted',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-outbox-transition-'));
 try{
  const entry=enqueueInstruction(root,{goal:'g-001',text:'继续完成已批准的任务'});
  markInstructionDelivered(root,entry.id,{delivered:false,attempted:false,error:'等待目标重新派发后投递'});
  markInstructionDelivered(root,entry.id,{delivered:false,attempted:false,error:'父会话已失效，等待恢复执行绑定'});
  assert.equal(listInstructions(root)[0].lastError,'父会话已失效，等待恢复执行绑定');
  markInstructionDelivered(root,entry.id,{childId:'child-1',delivered:true});
  const delivered=listInstructions(root)[0];assert.equal(delivered.status,'delivered');assert.equal(delivered.attempts,1);assert.equal(delivered.childId,'child-1');assert.ok(delivered.deliveredAt);assert.ok(delivered.lastAttemptAt);
 }finally{rmSync(root,{recursive:true,force:true})}
});
