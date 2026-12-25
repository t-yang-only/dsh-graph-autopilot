import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [pkg, mode] = process.argv.slice(2);
assert.ok(path.isAbsolute(pkg));
assert.ok(['stale','pending','live','stale-late'].includes(mode));
const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-stale-runner-fixture-'));
process.env.DSH_HOME=path.join(sandbox,'home'); fs.mkdirSync(process.env.DSH_HOME);
const imp = p => import(pathToFileURL(path.join(pkg,p)).href);
const {apply}=await imp('index.js');
const {init,createGoal,setCriteria,findGoalFile,loadGoal,saveGoal}=await imp('core/ops.js');
const {writeAutopilotState}=await imp('core/autopilot.js');
const {readEvents}=await imp('core/events.js');
const workspace=path.join(sandbox,'workspace'); fs.mkdirSync(workspace);
const root=path.join(workspace,'.dsh-graph'); init(root);
const goals={};
for(const version of ['first','second','third']) {
  goals[version]=createGoal(root,{title:`Fixture ${version}`,description:'Independent fixture only.',version,actor:'test'});
  setCriteria(root,goals[version],['Fixture criterion'],'test');
}
writeAutopilotState(root,{advanceMode:false,managerEnabled:false,schedulerPaused:false,steward:{enabled:false},concurrencyLimit:6},{actor:'test'});
fs.writeFileSync(path.join(root,'project.yaml'),'supervisor:\n  session: sess-fixture\n');
const tools=new Map(), effects=[], starts=[];
let rejectFirst;
const webServer={register:()=>()=>{}};
const ctx={
 get(name){
  if(name==='webServer')return webServer;
  if(name==='sandboxPolicy')return {workspaceRoot:workspace};
  if(name==='agents')return {get:id=>id==='sess-fixture'||(mode==='live'&&id==='fixture-child-1')?{id,status:'running'}:undefined};
  if(name==='subagents')return {list:()=>['spawn'],getProvider:()=>({prepareContinuable(){}}),startContinuable:async opts=>{
    starts.push(opts);
    if(mode==='stale-late' && starts.length===1) return new Promise((_,reject)=>{rejectFirst=reject;});
    return {childId:`fixture-child-${starts.length}`,parentSessionId:'sess-fixture'};
  }};
 },
 effect(fn){const dispose=fn();if(typeof dispose==='function')effects.push(dispose);return dispose;},
 webServer,tools:{register(def){tools.set(def.name,def);return ()=>{};},get:()=>({})}
};
const originalInterval=globalThis.setInterval, intervals=[];
globalThis.setInterval=(fn,ms,...args)=>{const handle=originalInterval(fn,ms,...args);intervals.push(handle);return handle;};
try{apply(ctx,{root});}finally{globalThis.setInterval=originalInterval;}
const ex={agent:{id:'fixture',session:{id:'sess-fixture',header:{cwd:workspace}}},signal:new AbortController().signal};
const run=tools.get('autopilot_run_lane'); assert.ok(run,'host run tool exists');
try {
 run.run({version:'first',review_mode:'human'},ex);
 let deadline=Date.now()+10000;
 while(starts.length<1 && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(starts.length,1,'first fixture starts');
 const attemptDir=path.join(path.dirname(findGoalFile(root,goals.first)),'attempts');
 const attempts=fs.readdirSync(attemptDir).map(name=>path.join(attemptDir,name,'attempt.md')).filter(fs.existsSync);
 assert.ok(attempts.length,'first fixture has an attempt');
 if(mode!=='pending')for(const f of attempts){const doc=loadGoal(f);doc.meta.result='failed';saveGoal(f,doc);}
 const intentFile=path.join(root,'autopilot-runner.json');
 fs.writeFileSync(intentFile,JSON.stringify({lanes:[{version:'first',reviewMode:'human'},{version:'second',reviewMode:'human'}]}));
 const now=Date.now;
 try {Date.now=()=>now()+6*60_000; run.run({version:'third',review_mode:'human'},ex);} finally {Date.now=now;}
 deadline=Date.now()+10000;
 while(starts.length<2 && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(starts.length,2,'third fixture starts once');
 if(mode==='stale-late'){assert.equal(typeof rejectFirst,'function');rejectFirst(new Error('late fixture failure'));await new Promise(resolve=>setTimeout(resolve,150));}
 const after=JSON.parse(fs.readFileSync(intentFile,'utf8')).lanes.map(x=>x.version);
 const reclaimed=readEvents(root).filter(e=>e.event==='autopilot.runner_reclaimed').map(e=>e.details);
 console.log(JSON.stringify({mode,sandbox,after,reclaimed,starts:starts.length},null,2));
 assert.equal(reclaimed.length,mode==='stale'||mode==='stale-late'?1:0,'pending or live children must not be reclaimed');
 assert.deepEqual([...after].sort(),['first','second','third'],'all still-undelivered lane intents must survive');
 assert.equal(starts.length,2,'late completion must not duplicate dispatch');
}finally{
 for(const h of intervals)clearInterval(h);
 try{await tools.get('autopilot_stop_lane')?.run({force:true},ex);}catch{}
 for(const dispose of effects){try{await dispose();}catch{}}
}