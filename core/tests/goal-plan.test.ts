import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,rmdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {init,listGoalFiles} from '../ops.ts';
import {applyGoalPlan,type GoalPlan} from '../goal-plan.ts';
import {laneReadiness,linkGateReport,readAutopilotState,writeAutopilotState,listLinks} from '../autopilot.ts';
function fixture(){const root=join(mkdtempSync(join(tmpdir(),'graph-plan-')),'.dsh-graph');init(root);return root;}
const plan:GoalPlan={requestId:'acceptance-plan',version:'standalone',goals:[{key:'A',title:'A implementation',description:'Implement the finite-number sum API.',criteria:['Real assertions verify the sum API']},{key:'C',title:'C tests',description:'Test the delivered implementation of A.',criteria:['node --test exits successfully']}],links:[{from:'A',to:'C',kind:'end'}]};
test('整图入轨后前置可执行，下游必须等前置交付，重试不重复建目标',()=>{
 const root=fixture();const result=applyGoalPlan(root,plan,'test');
 const readiness=laneReadiness(root,'standalone');
 assert.ok(readiness.runnable.includes(result.goals.A));assert.equal(linkGateReport(root,result.goals.C).blocked,true);
 assert.equal(linkGateReport(root,result.goals.A).blocked,false);
 assert.equal(listLinks(root).length,1);assert.equal(readAutopilotState(root).schedulerPaused,false);
 assert.equal(applyGoalPlan(root,plan,'test').replayed,true);assert.equal(listGoalFiles(root).length,2);
});
test('未知端点、循环和空判据在创建任何目标前拒绝',()=>{
 for(const invalid of [{...plan,links:[{from:'A',to:'missing',kind:'end'}]},{...plan,links:[...plan.links,{from:'C',to:'A',kind:'end'}]},{...plan,goals:[{...plan.goals[0],criteria:[]}]}]){
  const root=fixture();assert.throws(()=>applyGoalPlan(root,invalid as GoalPlan,'test'));assert.equal(listGoalFiles(root).length,0);assert.equal(readAutopilotState(root).schedulerPaused,false);
 }
});
test('保留用户暂停和模式字段，同requestId不同计划不能覆盖',()=>{
 const root=fixture();writeAutopilotState(root,{schedulerPaused:true,steward:{enabled:true}},{actor:'test'});
 applyGoalPlan(root,plan,'test');const state=readAutopilotState(root);assert.equal(state.schedulerPaused,true);assert.equal(state.steward.enabled,true);
 assert.throws(()=>applyGoalPlan(root,{...plan,goals:plan.goals.map((g,i)=>i===0?{...g,title:'Changed'}:g)},'test'),/different plan/);assert.equal(listGoalFiles(root).length,2);
});

test('真实文件写入失败保持派发暂停，持久化诊断并拒绝重复创建',()=>{
 const root=fixture();const path=join(root,'goals');if(existsSync(path))rmdirSync(path);
 writeFileSync(path,'fixture blocks directory creation');
 assert.throws(()=>applyGoalPlan(root,plan,'test'),/scheduler remains paused/);
 assert.equal(readAutopilotState(root).schedulerPaused,true);
 const receipt=JSON.parse(readFileSync(join(root,'plans',plan.requestId+'.json'),'utf8'));
 assert.equal(receipt.phase,'failed');assert.ok(receipt.error);
 assert.throws(()=>applyGoalPlan(root,plan,'test'),/needs recovery/);
 assert.equal(readFileSync(path,'utf8'),'fixture blocks directory creation');
});
