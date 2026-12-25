import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolveManagerPromptForDispatch} from '../manager-prompt-worker.ts';

function hostSource(){return readFileSync(process.env.GRAPH_HOST_SOURCE??new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');}
function liveness(label:string,entry:any,live='gone'){
 const source=hostSource(),start=source.indexOf('  const spawnChildOnce = async '),end=source.indexOf('    const ac = new AbortController();',start);
 assert.ok(start>0&&end>start);
 const managers=new Map([['root','child']]),recommendations=new Map([['root','child']]);
 const entries=new Map<string,any>();if(entry)entries.set('child',entry);
 const run=new Function('ctx','recommendationLabel','recommendationReviewContext','resolveSpawnParent','recommendationChildren','managerChildren','managerChildIndex','childLiveState',source.slice(start,end)+'return {newStart:true};};return spawnChildOnce;')(
  {get:()=>({})},(label:string)=>label.includes('(review)'),()=>null,async()=>({supervisorId:'parent',parent:{}}),recommendations,managers,entries,()=>live,
 );
 return {entries,managers,recommendations,run:()=>run(label,'fixture',{on:()=>{}},'root')};
}

for(const label of ['graph:rec-manager(review)','graph:rec-manager']){
 test(`挂起外部结果即使没有宿主Agent也保持去重 ${label}`,async()=>{
  const h=liveness(label,{root:'root',awaitingResultPromise:true});
  const results=await Promise.all(Array.from({length:16},()=>h.run()));
  assert.ok(results.every(r=>r.deduped===true&&r.childId==='child'));
 });
}
for(const entry of [undefined,{root:'root',awaitingResultPromise:false},{root:'other-root',awaitingResultPromise:true}]){
 test(`无有效挂起结果且Agent消失时允许恢复 ${JSON.stringify(entry)}`,async()=>{
  const h=liveness('graph:rec-manager(review)',entry);assert.equal((await h.run()).newStart,true);
 });
}
test('真正终态清除结果索引后不留永久主管占位',async()=>{
 const h=liveness('graph:rec-manager(review)',{root:'root',awaitingResultPromise:true});
 assert.equal((await h.run()).deduped,true);h.entries.delete('child');assert.equal((await h.run()).newStart,true);
});
test('普通宿主主管仍按真实Agent存活去重',async()=>{
 const h=liveness('graph:rec-manager',undefined,'running');assert.equal((await h.run()).deduped,true);
});

test('外部主管去重结果保留真实路由，不可退化为本地可追加对话',async()=>{
 const h=liveness('graph:rec-manager(review)',{root:'root',awaitingResultPromise:true,externalRoute:true,routeRole:'recommendation'});
 const result=await h.run();assert.equal(result.deduped,true);
 assert.equal(result.external_route,true);assert.equal(result.route_role,'recommendation');
});

function retries(){
 const source=hostSource(),start=source.indexOf('  const spawnManagedManager = async '),end=source.indexOf('  // A completed attempt with unchecked criteria',start);
 assert.ok(start>0&&end>start);
 const entries=new Map<string,any>(),children=new Map<string,string>(),timers:(()=>void)[]=[],results:((v:any)=>void)[]=[],prompts:string[]=[],logs:any[]=[];
 let revision=0;
 const run=new Function('resolveManagerPromptForDispatch','managerPromptBuilder','readAutopilotState','collectManagerTaskReplies','formatManagerTaskReplies','spawnChild','indexManagerChild','managerChildIndex','managerChildren','observedManagerResults','appendEvent','captureAttemptResults','subagentSpawnErrorText','ctx','createHash','managerRouteRetryKeys','setTimeout','readSupervisorSession','managerWakeupSnapshot','managerWakeupDeadline','recordManagerWakeupFailure','clearManagerWakeupSnapshot',source.slice(start,end)+';return spawnManagedManager;')(
  resolveManagerPromptForDispatch,{disposed:false},()=>({}),()=>[{revision:++revision}],JSON.stringify,
  async(_label:string,prompt:string)=>{prompts.push(prompt);const childId='child-'+prompts.length;return {childId,parentSessionId:'parent',external_route:true,route_role:'recommendation',resultPromise:new Promise(resolve=>results.push(resolve))}},
  (id:string,entry:any)=>entries.set(id,entry),entries,children,new WeakSet(),(_root:string,e:any)=>logs.push(e),()=>{},(e:any)=>String(e),{get:()=>undefined},createHash,new Set(),(callback:()=>void)=>timers.push(callback),()=>null,()=>({}),()=>undefined,()=>{},()=>{},
 );
 return {prompts,logs,timers,results,wake:(prompt='fixture')=>run('graph:rec-manager(review)',prompt,{},'root','recommendation-review'),flush:()=>new Promise(r=>setImmediate(r))};
}
test('备用失败即停止即时递归，任务回复变化不能刷新重试预算',async()=>{
 const h=retries();await h.wake();h.results[0]({stopReason:'error',diagnostic:'first'});await h.flush();
 assert.equal(h.timers.length,1);h.timers.shift()!();await h.flush();assert.equal(h.prompts.length,2);
 assert.notEqual(h.prompts[0],h.prompts[1]);h.results[1]({stopReason:'error',diagnostic:'fallback'});await h.flush();
 assert.equal(h.timers.length,0,'不能因为新增任务回复使备用失败无限再派发');
 assert.equal(h.logs.filter(e=>e.event==='autopilot.manager_result_failed').length,2);
});
test('一次备用失败不阻止以后明确的新主管决策',async()=>{
 const h=retries();await h.wake();h.results[0]({stopReason:'error'});await h.flush();h.timers.shift()!();await h.flush();
 h.results[1]({stopReason:'error'});await h.flush();h.timers.length=0;
 await h.wake('new decision');h.results[2]({stopReason:'error'});await h.flush();assert.equal(h.timers.length,1);
});
