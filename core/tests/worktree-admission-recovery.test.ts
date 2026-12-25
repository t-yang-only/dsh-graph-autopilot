import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {init,createGoal,findGoalFile,loadGoal,saveGoal} from '../ops.ts';
import {recordWorktreeAdmissionFailure,listBlockedGoals,laneReadiness} from '../autopilot.ts';

const reason='仓库当前无有效提交（HEAD 不存在），无法创建隔离工作树（拒绝派发）';
function fixture(run:(root:string,id:string)=>void){const root=mkdtempSync(join(tmpdir(),'graph-admission-'));try{init(root);const id=createGoal(root,{title:'Calibrate project build',version:'standalone',actor:'test'});const file=findGoalFile(root,id),doc=loadGoal(file);doc.meta.status='planning';saveGoal(file,doc);run(root,id);}finally{rmSync(root,{recursive:true,force:true});}}

test('Git admission failure becomes a durable manager-visible blocker without creating an attempt',()=>fixture((root,id)=>{
 assert.equal(recordWorktreeAdmissionFailure(root,id,reason),true);
 const doc=loadGoal(findGoalFile(root,id));assert.equal(doc.meta.status,'blocked');assert.equal(doc.meta.blocked_from,'planning');
 assert.match(listBlockedGoals(root)[0].reason!,/HEAD 不存在/);
 assert.ok(!laneReadiness(root,'standalone').runnable.includes(id));
 assert.equal(recordWorktreeAdmissionFailure(root,id,reason),false);
 assert.equal(readFileSync(join(root,'events.jsonl'),'utf8').split('autopilot.worktree_admission_blocked').length-1,1);
}));

test('unrelated errors and goals with a pending attempt retain their original status',()=>fixture((root,id)=>{
 assert.equal(recordWorktreeAdmissionFailure(root,id,'temporary service timeout'),false);
 const dir=join(dirname(findGoalFile(root,id)),'attempts','att-001');mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'attempt.md'),'---\n{"result":"pending"}\n---\n');
 assert.equal(recordWorktreeAdmissionFailure(root,id,reason),false);
 assert.equal(loadGoal(findGoalFile(root,id)).meta.status,'planning');
}));

test('actual dispatch exception path records the blocker and wakes a manager before continuing independent tasks',()=>fixture((root,id)=>{
 const path=process.env.GRAPH_ADMISSION_HOST ?? new URL('../../dsh-graph-host/index.js',import.meta.url);
 const source=readFileSync(path,'utf8'),end=source.indexOf('    function autopilotStart('),start=source.lastIndexOf('      } catch (e) {',end),stop=source.indexOf('      } finally {',start);
 const body=source.slice(start+'      } catch (e) {'.length,stop);
 const calls:string[]=[];
 new Function('root','nextId','e','r','recordWorktreeAdmissionFailure','spawnManagedManager','buildManagerPrompt','dirname','appendEvent','autopilotFailCurrent','autopilotFinish','autopilotDispatchNext',body)(root,id,new Error(reason),{stopped:false},recordWorktreeAdmissionFailure,()=>{calls.push('manager');return Promise.resolve({});},()=>'',dirname,()=>{},()=>calls.push('failed'),()=>{},()=>calls.push('continue'));
 assert.equal(loadGoal(findGoalFile(root,id)).meta.status,'blocked');
 assert.deepEqual(calls,['manager','failed','continue']);
}));
