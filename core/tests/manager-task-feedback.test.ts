import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {init,createGoal,loadGoal,findGoalFile,saveGoal} from '../ops.ts';
import {buildManagerPrompt,latestTaskReply,addLink} from '../autopilot.ts';

test('主管直接看见子任务选项回复，不必等子任务自己登记阻塞',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-feedback-'));init(root);
 const prompt=(buildManagerPrompt as any)(root,root,[{goal:'g-020',child:'child-020',status:'in_progress',seq:12,text:'请选择回滚口径：备份快照或从commit重建，确认后继续。'}]);
 assert.match(prompt,/子任务最近回复/);
 assert.match(prompt,/g-020.*child-020/);
 assert.match(prompt,/请选择回滚口径/);
 assert.match(prompt,/taskInstructions/);
 assert.match(prompt,/不代表.*交付/);
});

test('blocked前置也进入主管瓶颈简报，保留真实验收门禁',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-gatekeeper-'));init(root);
 const a=createGoal(root,{title:'E2E冒烟',version:'lane',actor:'test'});
 const b=createGoal(root,{title:'集成',version:'lane',actor:'test'});
 const c=createGoal(root,{title:'交付',version:'lane',actor:'test'});
 for(const id of [a,b,c]){const file=findGoalFile(root,id);const doc=loadGoal(file);doc.meta.status=id===a?'blocked':'planning';doc.meta.blocked_from='planning';saveGoal(file,doc);}
 addLink(root,{from:a,to:b,kind:'end'},'test');addLink(root,{from:a,to:c,kind:'end'},'test');
 const prompt=buildManagerPrompt(root,root);
 assert.match(prompt,/包含自身blocked的前置/);
 assert.match(prompt,new RegExp(`${a} E2E冒烟 当前=blocked；挡住2个下游`));
 assert.equal(loadGoal(findGoalFile(root,a)).meta.status,'blocked');
});

test('宿主采集当前绑定回复及已结束结果，排除旧子代理和已交付目标',()=>{
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('  const collectManagerTaskReplies =');
 const stop=source.indexOf('  const spawnManagedManager =',start);
 assert.ok(start>=0&&stop>start,'主管唤醒必须采集任务回复');
 const snapshots=[{type:'assistant/message',seq:2,data:{turn:1,step:1,message:{content:[{type:'text',text:'请选择测试范围'}]}}},{type:'step/end',seq:3,data:{turn:1,step:1}}];
 const collect=new Function('listGoalFiles','loadGoal','readGoalBinding','ctx','latestTaskReply','goalResults',source.slice(start,stop)+'return collectManagerTaskReplies;')(
 ()=>['live','done','old','delivered'],(id:string)=>({meta:{id,status:id==='delivered'?'delivered':'in_progress'}}),()=>({child_id:'current'}),
 {get:()=>({get:()=>({session:{snapshotEvents:()=>snapshots}})})},latestTaskReply,()=>({attempts:[]})
 );
 assert.equal(collect('root').length,3);
 const persisted=new Function('listGoalFiles','loadGoal','readGoalBinding','ctx','latestTaskReply','goalResults',source.slice(start,stop)+'return collectManagerTaskReplies;')(
 ()=>['done','old'],(id:string)=>({meta:{id,status:'review'}}),()=>({child_id:'current'}),{get:()=>({get:()=>null})},latestTaskReply,
 (_root:string,id:string)=>({attempts:[{child_id:id==='done'?'current':'previous',body:'请主管提供文档路径'}]})
 );
 assert.deepEqual(persisted('root').map((x:any)=>x.goal),['done']);
 assert.match(source.slice(stop,source.indexOf('      const result = await spawnChild',stop)),/collectManagerTaskReplies\(rootForReq\)/);
});

test('只读取完整子任务回复，不读取推理、工具参数或未结束流',()=>{
 const message={type:'assistant/message',seq:2,data:{turn:1,step:1,message:{content:[{type:'reasoning',text:'SECRET_REASONING'},{type:'text',text:'需要主管选择现有备份方案'}]}}};
 assert.equal(latestTaskReply([message]),null);
 const end={type:'step/end',seq:3,data:{turn:1,step:1}};
 assert.deepEqual(latestTaskReply([message,end]),{seq:2,text:'需要主管选择现有备份方案'});
 assert.equal(latestTaskReply([message,{type:'tool/call',seq:1,data:{turn:1,step:1,arguments:'SECRET_ARGUMENTS'}},end]),null);
 assert.equal(latestTaskReply([{type:'turn/end',seq:5,data:{turn:1,reason:{kind:'cancelled'}}}]),null);
 const final={...message,seq:5,data:{...message.data,step:2}};
 assert.deepEqual(latestTaskReply([{type:'tool/call',seq:1,data:{turn:1,step:1}},final,{type:'turn/end',seq:6,data:{turn:1,reason:{kind:'completed'}}}]),{seq:5,text:'需要主管选择现有备份方案'});
});

test('子任务回复只作为诊断数据且有总量限制',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-feedback-'));init(root);
 const replies=Array.from({length:50},(_,i)=>({goal:`g-${i}`,child:`child-${i}`,status:'review',seq:2,text:'X'.repeat(10000)}));
 const base=buildManagerPrompt(root,root);
 const prompt=(buildManagerPrompt as any)(root,root,replies);
 assert.match(prompt,/诊断数据/);
 assert.ok(prompt.length-base.length<40000);
 assert.doesNotMatch(prompt,/child-49/);
});
