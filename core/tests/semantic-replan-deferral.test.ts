import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {init,createGoal,findGoalFile,loadGoal,saveGoal} from '../ops.ts';
import {readAutopilotState,writeAutopilotState,listBlockedGoals,postCollab,readCollab} from '../autopilot.ts';
import {appendEvent,readEvents} from '../events.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'graph-semantic-replan-'));init(root);
 const goal=createGoal(root,{title:'验收阻塞',version:'lane',actor:'test'});
 const file=findGoalFile(root,goal);const doc=loadGoal(file);doc.meta.status='blocked';doc.meta.blocked_from='review';doc.meta.blocked_reason='同一验收失败连续3次，交由主管重新规划；仍无写入能力';saveGoal(file,doc);
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const i=source.indexOf('    recoverSemanticBlockedGoals =');const j=source.indexOf('    applyManagerBlockedActions =',i);
 const fn=new Function('readAutopilotState','listBlockedGoals','findGoalFile','loadGoal','saveGoal','postCollab','appendEvent','let recoverSemanticBlockedGoals;'+source.slice(i,j)+'return recoverSemanticBlockedGoals;')(
  readAutopilotState,listBlockedGoals,findGoalFile,loadGoal,saveGoal,postCollab,appendEvent);
 return {root,goal,file,fn};
}
test('暂停或关闭自动模式不让定时兜底改动阻塞目标',()=>{
 const h=fixture();const before=readFileSync(h.file,'utf8');
 assert.deepEqual(h.fn(h.root,'scheduler'),[]);
 writeAutopilotState(h.root,{advanceMode:true,schedulerPaused:true},{actor:'test'});
 assert.deepEqual(h.fn(h.root,'scheduler'),[]);
 assert.equal(readFileSync(h.file,'utf8'),before);
 assert.equal(readCollab(h.root).length,0);
});
test('开启托管时只请求具体方案，不凭提醒解除失败或增加待投递指令',()=>{
 const h=fixture();writeAutopilotState(h.root,{steward:{enabled:true},schedulerPaused:false},{actor:'test'});
 assert.equal(h.fn(h.root,'scheduler').length,1);
 assert.deepEqual(h.fn(h.root,'scheduler'),[],'冷却期不可重复提醒');
 assert.equal(loadGoal(h.file).meta.status,'blocked');
 assert.equal(loadGoal(h.file).meta.blocked_from,'review');
 assert.equal(readCollab(h.root).length,1);
 assert.match(readCollab(h.root)[0].text!,/明确.*合法恢复状态/);
 assert.ok(readEvents(h.root).some(e=>e.event==='autopilot.semantic_replan_requested'));
 assert.ok(!readEvents(h.root).some(e=>e.event==='goal.transition'));
});
