import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {externalFallbackCandidates} from '../model-routing.ts';

function harness({role='recommendation',blockedConfigured=false,registered=['codex','claude-code']}={}){
 const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('      if (external) {\n        const failure = routeFailure(rootForReq, route);');
 const end=source.indexOf('      external = route && route.backend !== "host";',start);
 assert.ok(start>0&&end>start);
 const saved={backend:'codex',model:'gpt-6.1-sol',reasoning_effort:'high'},events:any[]=[];
 const catalogs={codex:{models:[{id:'gpt-6.1-sol'},{id:'GPT-6.1-Sol'}],configuredModel:'GPT-6.1-Sol'},'claude-code':{models:[{id:'opus'}],configuredModel:'opus'}};
 const failure={code:'account-model-unsupported',retryAt:Date.now()+3600000,count:1};
 const run=new Function('initial','roleKey','ctx','routeFailure','scanExternalModelCatalogs','externalFallbackCandidates','appendEvent','routeRetryDiagnostic',
  'let route=initial,routeFallback=null,external=true;const rootForReq="isolated-root",supervisorId="owner",label="graph:deep-scan";'+source.slice(start,end)+';return {route,routeFallback};');
 const result=run(saved,role,{get:()=>({getProvider:(name:string)=>registered.includes(name)?{start(){},ctx:{},config:{}}:null})},
  (_root:string,route:any)=>route.model==='gpt-6.1-sol'||blockedConfigured&&route.model==='GPT-6.1-Sol'?failure:null,
  ()=>catalogs,externalFallbackCandidates,(_root:string,event:any)=>events.push(event),()=> 'Selected model access denied');
 return{result,saved,events};
}

test('real manager recovery block dispatches configured exact model and records fallback without rewriting route',()=>{
 const h=harness();assert.equal(h.result.route.model,'GPT-6.1-Sol');assert.equal(h.result.route.backend,'codex');
 assert.equal(h.saved.model,'gpt-6.1-sol');assert.equal(h.events.length,1);
 assert.equal(h.events[0].event,'autopilot.model_route_fallback');
 assert.deepEqual(h.events[0].details.to,{backend:'codex',model:'GPT-6.1-Sol'});
});
test('an unhealthy configured model falls through to the other installed backend',()=>{
 const h=harness({blockedConfigured:true});assert.equal(h.result.route.backend,'claude-code');assert.equal(h.result.route.model,'opus');
});
test('missing provider registration cannot authorize a fallback',()=>{
 const h=harness({registered:[]});assert.equal(h.result.childId,null);assert.match(h.result.error,/denied/);assert.equal(h.events.length,0);
});
test('execution role preserves its explicit route and stops on access refusal',()=>{
 const h=harness({role:'execution'});assert.equal(h.result.childId,null);assert.match(h.result.error,/denied/);assert.equal(h.events.length,0);
});
