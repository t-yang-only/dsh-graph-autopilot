import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {init,createGoal,findGoalFile,setCriteria,loadGoal,saveGoal} from '../ops.ts';
import {reviewEvidence,unmetCriteria} from '../autopilot.ts';

test('真实完成证据但尚待主管核验时不重复执行、不消费失败预算，释放执行槽位',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-review-pending-'));
 try{
  init(root);const id=createGoal(root,{title:'导出42',version:'standalone',actor:'test'});
  setCriteria(root,id,['node导入得到42'],'test');
  const file=findGoalFile(root,id),doc=loadGoal(file);doc.meta.status='review';saveGoal(file,doc);
  const dir=dirname(file);mkdirSync(join(dir,'attempts','att-001'),{recursive:true});
  writeFileSync(join(dir,'attempts','att-001','attempt.md'),'---\n'+JSON.stringify({id:'att-001',goal:id,result:'completed'})+'\n---\n');
  writeFileSync(join(dir,'results-att-001.md'),'placeholder: false\nstop_reason: completed\nevidence: suite=import passed=1 failed=0 exit=0\n');
  const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
  const a=source.indexOf('    function autopilotPoll('),b=source.indexOf('    async function autopilotDispatchNext(',a);
  const calls:string[]=[];const r:any={current:{goalId:id},reviewMode:'auto',queue:[],timer:null};
  const env={autopilotRunners:new Map([[root,r]]),loadGoal,findGoalFile,unmetCriteria,reviewEvidence,
   requestCriteriaReview:(_root:string,goal:string,evidence:any,unmet:string[])=>{assert.equal(goal,id);assert.equal(evidence.attempt,'att-001');assert.equal(unmet.length,1);calls.push('manager');},
   clearExecutionLease:()=>calls.push('release'),autopilotDispatchNext:()=>calls.push('dispatch-other'),
   readAutopilotState:()=>({}),reviewReworkStreak:()=>{calls.push('failure-budget');return 0;},
   appendEvent:()=>{},autopilotLog:()=>{},transition:()=>calls.push('transition'),
   resolveAccept:()=>calls.push('accept'),autopilotFailCurrent:()=>calls.push('failed'),
   autopilotFinish:()=>{},autopilotAdvance:()=>calls.push('done'),clearTimeout:()=>{},
   spawnManagedManager:()=>calls.push('legacy-manager'),dirname};
  const poll=new Function('env','with(env){'+source.slice(a,b)+';return autopilotPoll;}')(env);
  poll(root,r);
  assert.deepEqual(calls,['manager','release','dispatch-other']);
  assert.equal(r.current,null);assert.equal(loadGoal(file).meta.status,'review');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('主管核验按目标和attempt去重；派发失败保留重试入口',async()=>{
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const a=source.indexOf('  const criteriaReviewRequests ='),b=source.indexOf('  // DSH 0.1.7+',a);
 assert.ok(a>=0&&b>a);
 let spawned=0,available=true;const prompts:string[]=[];
 const request=new Function('env','with(env){'+source.slice(a,b)+';return requestCriteriaReview;}')({
  appendEvent:()=>{},dirname,buildManagerPrompt:()=>'',
  spawnManagedManager:async(_label:string,prompt:()=>Promise<string>)=>{spawned++;prompts.push(await prompt());return {childId:available?'manager':null};}
 });
 request('root','g-1',{attempt:'att-001'},['命令应退出0']);
 request('root','g-1',{attempt:'att-001'},['命令应退出0']);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(spawned,1);
 assert.match(prompts[0],/独立执行所需验证/);assert.match(prompts[0],/不以结果文件存在本身证明判据通过/);
 request('root','g-1',{attempt:'att-002'},['命令应退出0']);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(spawned,2,'新attempt需独立复核');
 available=false;
 request('root','g-2',{attempt:'att-001'},['命令应退出0']);await new Promise(resolve=>setImmediate(resolve));
 request('root','g-2',{attempt:'att-001'},['命令应退出0']);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(spawned,4,'主管创建失败后不能被去重记录永久卡住');
 const timer=source.slice(source.indexOf('const reviewerLanes ='),source.indexOf('if (adjudicated)'));
 assert.match(timer,/if \(evidence.ok && unmet.length > 0\)[\s\S]*?requestCriteriaReview\(r, g.id, evidence, unmet\);\s*continue;/,'恢复定时器也不能把待复核误判为返工');
});
