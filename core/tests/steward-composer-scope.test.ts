import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source=readFileSync(process.env.STEWARD_SOURCE ?? new URL('../../dsh-graph-host/lib/client/steward-controls.js',import.meta.url),'utf8');
async function harness(scopedSessionId:string,enabled=false,routeHealth:any={}){
 const values:any[]=[],deps:any[]=[],pending:Function[]=[],requests:any[]=[];let cursor=0,tree:any;
 const React:any={Fragment:'fragment',useState:(initial:any)=>{const i=cursor++;if(!(i in values))values[i]=initial;return[values[i],(v:any)=>values[i]=typeof v==='function'?v(values[i]):v];},useRef:(initial:any)=>{const i=cursor++;if(!(i in values))values[i]={current:initial};return values[i];},useEffect:(op:Function,keys:any[])=>{const i=cursor++;if(!deps[i]||keys.some((k,j)=>k!==deps[i][j])){deps[i]=keys;pending.push(op);}}};
 const context:any={React,ReactDOM:{createPortal:(v:any)=>v},h:(type:any,props:any,...children:any[])=>({type,props:props??{},children}),S:{btn:{},input:{}},dgT:(k:string)=>k,sessionsRt:{list:{getSnapshot:()=>({items:[{sessionId:'wrong-retained',retainedBy:{mainView:1}}]})}},resolveWorkspaceOfSession:(id:string)=>id==='wrong-retained'?'wrong-workspace':'selected-workspace',setInterval:()=>1,clearInterval:()=>{},window:{dispatchEvent:()=>{},addEventListener:()=>{},removeEventListener:()=>{}},CustomEvent:class{},document:{body:{}},fetch:async(url:string,options:any)=>{requests.push({url,body:options?.body?JSON.parse(options.body):null});return{ok:true,json:async()=>({enabled,supervisorSession:'other-supervisor',routes:{},modelGroups:[],external:{},routeHealth: options?.method === 'POST' ? {} : routeHealth})};}};
 vm.createContext(context);vm.runInContext(source+'\nglobalThis.render=StewardComposerControls;',context);
 async function settle(){for(let j=0;j<5;j++){cursor=0;tree=context.render({sessionId:scopedSessionId});for(const op of pending.splice(0))op();await new Promise(r=>setImmediate(r));}}
 await settle();return{requests,get tree(){return tree;},settle};
}
function buttons(v:any):any[]{return !v||typeof v!=='object'?[]:[...(v.type==='button'?[v]:[]),...(v.children??[]).flat(Infinity).flatMap(buttons)];}
test('composer uses bound session despite another retained main view',async()=>{
 const h=await harness('selected');assert.ok(h.requests.length>0);assert.ok(h.requests.every(x=>x.url.includes('selected-workspace')));
 const button=buttons(h.tree).find(x=>x.props['aria-label']==='steward.enable');assert.equal(button.props.disabled,false);button.props.onClick();await h.settle();
 assert.equal(h.requests.at(-1).body.sessionId,'selected');assert.equal(h.requests.at(-1).body.enable,true);
});
test('another conversation in an enabled workspace offers handoff without disabling enable',async()=>{
 const h=await harness('selected',true);const button=buttons(h.tree).find(x=>x.props['aria-label']==='steward.takeover');assert.ok(button);assert.equal(button.props.disabled,false);button.props.onClick();await h.settle();
 assert.equal(h.requests.at(-1).body.takeover,true);assert.equal(h.requests.at(-1).body.enable,undefined);
});

function texts(v:any):string { if(typeof v==='string') return v; return v && typeof v==='object' ? (v.children??[]).flat(Infinity).map(texts).join(' ') : ''; }

test('route recovery dialog distinguishes policy refusal and keeps explicit retry scoped',async()=>{
 const h=await harness('selected',false,{recommendation:{code:'access-policy',retryAt:3600200,count:1},review:{code:'account-model-unsupported',retryAt:3600200,count:1},execution:{code:'external-run-failed',retryAt:60200,count:1}});
 buttons(h.tree).find(x=>x.props['aria-label']==='steward.settings').props.onClick();await h.settle();
 assert.match(texts(h.tree),/steward.accessPolicy/);
 assert.match(texts(h.tree),/steward.accountModelUnsupported/);
 assert.match(texts(h.tree),/steward.routeFailed/);
 const retry=buttons(h.tree).find(x=>texts(x)==='steward.retryRoutes'); assert.ok(retry);retry.props.onClick();await h.settle();
 const request=h.requests.at(-1);assert.equal(request.url.includes('selected-workspace'),true);assert.deepEqual(request.body,{workspace:'selected-workspace',retryRoutes:true});
 assert.doesNotMatch(texts(h.tree),/steward.accessPolicy/);
});

test('policy recovery translations name permissions and retain manual retry; default slot guidance matches runtime',()=>{
 const i18n=readFileSync(new URL('../../dsh-graph-host/lib/client/i18n.js',import.meta.url),'utf8');
 const dict=vm.runInNewContext(i18n+'\n({zh,en});');
 assert.match(dict.zh['steward.accessPolicy'],/账号授权.*工作区信任.*宿主权限/);
 assert.match(dict.zh['steward.accessPolicy'],/已修复，重新尝试/);
 assert.match(dict.en['steward.accessPolicy'],/account access.*workspace trust.*host permissions/);
 for(const locale of ['zh','en']){
   assert.ok(dict[locale]['steward.execution'], 'execution route must have a translated role label');
   assert.match(dict[locale]['steward.defaultRoute'],/6/);
   assert.doesNotMatch(dict[locale]['steward.defaultRoute'],/16/);
   assert.ok(dict[locale]['steward.retryRoutes']);
 }
});
