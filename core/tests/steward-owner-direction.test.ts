import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recordModelRouteResult} from '../model-route-health.ts';
import {init,createGoal} from '../ops.ts';
import {readAutopilotState,writeAutopilotState,applyManagerResult,readRecommendations,selectStewardRecommendation,buildManagerPrompt,recommendationReviewContext,recommendationScanDue,buildDeepScanPrompt} from '../autopilot.ts';

test('recommendation digest supplies actual goal IDs alongside titles for valid dependency endpoints',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-direction-ids-'));try{init(root);
  const id=createGoal(root,{title:'Measure loading latency',version:'standalone',actor:'test'});
  assert.ok(buildDeepScanPrompt(root,root).includes(`${id} Measure loading latency`));
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('owner direction and scan hint changes trigger a fresh scan with a nonempty recommendation list',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-direction-scan-'));try{init(root);
  writeAutopilotState(root,{steward:{enabled:true},globalPrompt:'Preserve models'});
  applyManagerResult(root,{recommendations:[{title:'Existing visual improvement',type:'patch',criteria:['Measured'],reason:'Earlier scope'}]},'test:manager');
  const context=recommendationReviewContext(root),now=Date.now();
  writeAutopilotState(root,{steward:{lastScanAt:new Date(now).toISOString(),lastScanContext:context,lastAdoptAt:'2026-10-20T00:00:00Z'}});
  assert.equal(recommendationScanDue(root,now),false);
  writeAutopilotState(root,{globalPrompt:'Preserve models; prioritize loading latency'});
  assert.equal(readRecommendations(root).length,1);
  assert.equal(recommendationScanDue(root,now+1),true);
  assert.equal(selectStewardRecommendation(root),0);
  writeAutopilotState(root,{steward:{lastScanAt:new Date(now+1).toISOString(),lastScanContext:recommendationReviewContext(root)}});
  assert.equal(recommendationScanDue(root,now+2),false);
  assert.equal(readAutopilotState(root).steward?.lastAdoptAt,'2026-10-20T00:00:00Z');
  writeAutopilotState(root,{steward:{scanPrompt:'Only investigate renderer loading'}});
  assert.equal(recommendationScanDue(root,now+3),true);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('late recommendation result from a previous owner direction never applies tasks, links or instructions',()=>{
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('          const payload = extractManagerPayload(text);');
 const end=source.indexOf('          } else {',start);
 assert.ok(start>=0&&end>start);
 const apply=new Function('mgrEntry','childId','text','extractManagerPayload','recommendationReviewContext','applyManagerResult','applyManagerBlockedActions','recoverSemanticBlockedGoals','appendEvent',source.slice(start,end)+'\n}');
 const calls:string[]=[],events:any[]=[];
 const run=(context:string)=>apply({root:'isolated-root',recommendationContext:'old-direction'},'isolated-child','{}',()=>({recommendations:[{title:'Old scope'}],blockedActions:[{}]}),()=>context,()=>{calls.push('recommendations');return{};},()=>{calls.push('blocked-actions');return[];},()=>[],(_:string,event:any)=>events.push(event));
 run('new-direction');
 assert.deepEqual(calls,[]);assert.equal(events.at(-1).event,'autopilot.recommendation_stale_discarded');
 run('old-direction');assert.deepEqual(calls,['recommendations','blocked-actions']);
});

test('new stewardship recommendation route defaults to requested Codex model and high, preserving explicit choices',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-owner-default-'));try{init(root);
 assert.deepEqual(readAutopilotState(root).modelRoutes?.recommendation,{backend:'codex',model:'gpt-6.1-sol',reasoning_effort:'high'});
 const custom={backend:'claude-code' as const,model:'owner-selected'};
 writeAutopilotState(root,{modelRoutes:{recommendation:custom}});
 writeAutopilotState(root,{globalPrompt:'Prioritize loading latency'});
 assert.deepEqual(readAutopilotState(root).modelRoutes?.recommendation,custom);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('failed recommendation retries at route backoff expiry instead of waiting for the idle scan interval',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-direction-retry-'));try{init(root);
  const now=Date.now(),route={backend:'codex' as const,model:'gpt-6.1-sol',reasoning_effort:'high'};
  writeAutopilotState(root,{steward:{enabled:true,lastScanAt:new Date(now).toISOString(),lastScanContext:recommendationReviewContext(root)}});
  recordModelRouteResult(root,route,{stopReason:'error'},now,now+1);
  assert.equal(recommendationScanDue(root,now+60_000),false);
  assert.equal(recommendationScanDue(root,now+60_001),true);
  writeAutopilotState(root,{globalPrompt:'Owner changed direction during cooldown'});
  assert.equal(recommendationScanDue(root,now+2),false,'a new direction must still respect backend backoff');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('persisted owner direction reaches manager and invalidates earlier recommendation approval without affecting another workspace',()=>{
 const root=mkdtempSync(join(tmpdir(),'graph-owner-direction-')),other=mkdtempSync(join(tmpdir(),'graph-owner-other-'));try{init(root);init(other);
 writeAutopilotState(root,{steward:{enabled:true},globalPrompt:'Preserve existing models and conversations'});
 const rec={title:'Inspect startup latency',type:'patch',description:'Measure actual window startup',criteria:['Actual measurement recorded'],reason:'Owner priority',score:5};
 applyManagerResult(root,{recommendations:[rec]},'test:manager');assert.equal(selectStewardRecommendation(root),1);
 const direction='Preserve existing models and conversations\nOwner update: prioritize switching latency; avoid unrelated visual changes';
 writeAutopilotState(root,{globalPrompt:direction},{actor:'test:owner'});
 assert.equal(readAutopilotState(root).globalPrompt,direction);
 assert.equal(readAutopilotState(root).steward?.enabled,true);
 assert.equal(selectStewardRecommendation(root),0);
 assert.ok(buildManagerPrompt(root,root).includes(direction));
 assert.equal(readAutopilotState(other).globalPrompt,null);
 applyManagerResult(root,{recommendations:[rec]},'test:manager');assert.equal(selectStewardRecommendation(root),1);assert.equal(readRecommendations(root).length,1);
 }finally{rmSync(root,{recursive:true,force:true});rmSync(other,{recursive:true,force:true});}
});
