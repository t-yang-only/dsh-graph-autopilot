import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createManagerPromptBuilder,resolveManagerPromptForDispatch} from '../manager-prompt-worker.ts';
import {init} from '../ops.ts';
import {buildManagerPrompt} from '../autopilot.ts';

test('slow prompt construction is isolated, shared while pending, and never cached after completion',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-manager-worker-'));
 writeFileSync(join(dir,'fixture.mjs'),`export function buildManagerPrompt(root){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200);return root}`);
 const builder=createManagerPromptBuilder({module:pathToFileURL(join(dir,'fixture.mjs')).href});
 let ticks=0;const timer=setInterval(()=>ticks++,10);
 try{
  const first=builder.build(dir,dir);assert.equal(builder.build(dir,dir),first);
  assert.equal(await first,dir);assert.ok(ticks>=5,'host timer blocked');
  assert.notEqual(builder.build(dir,dir),first);await builder.build(dir,dir);
 }finally{clearInterval(timer);builder.dispose();rmSync(dir,{recursive:true,force:true})}
});

test('bounded worker admission, failures, timeout, and disposal release pending callers',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-manager-worker-'));
 writeFileSync(join(dir,'fixture.mjs'),`export function buildManagerPrompt(root){if(root.endsWith('fail'))throw Error('fixture refusal');if(root.endsWith('crash'))process.exit(7);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,180);return root}`);
 const module=pathToFileURL(join(dir,'fixture.mjs')).href;
 const builder=createManagerPromptBuilder({module,concurrency:1,maxPending:2,timeoutMs:5000});
 try{
  const a=builder.build(join(dir,'a'),dir), b=builder.build(join(dir,'b'),dir);
  assert.deepEqual(builder.status(),{active:1,pending:2});
  await assert.rejects(builder.build(join(dir,'overflow'),dir),/queue.*full/i);
  await Promise.all([a,b]);
  await assert.rejects(builder.build(join(dir,'fail'),dir),/fixture refusal/);
  await assert.rejects(builder.build(join(dir,'crash'),dir),/code 7/);
  assert.deepEqual(builder.status(),{active:0,pending:0});
  const a2=builder.build(join(dir,'a'),dir), b2=builder.build(join(dir,'b'),dir);
  const rejected=Promise.all([assert.rejects(a2,/disposed/),assert.rejects(b2,/disposed/)]);
  builder.dispose();await rejected;
  await assert.rejects(builder.build(dir,dir),/disposed/);
  const short=createManagerPromptBuilder({module,timeoutMs:30});
  try{await assert.rejects(short.build(dir,dir),/timed out/)}finally{short.dispose()}
 }finally{builder.dispose();rmSync(dir,{recursive:true,force:true})}
});

test('real prompt retains supervisor instructions and reads fresh state',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-manager-real-'));init(dir);
 const builder=createManagerPromptBuilder();
 try{assert.equal(await builder.build(dir,dir),buildManagerPrompt(dir,dir));}
 finally{builder.dispose();rmSync(dir,{recursive:true,force:true})}
});

test('stopping during construction refuses late dispatch; draining only admits captured goals',async()=>{
 let state:any={};let done!:(value:string)=>void;
 const pending=resolveManagerPromptForDispatch(()=>new Promise(resolve=>{done=resolve}),()=>state);
 state={shutdown:{phase:'forced',requestedAt:'new-cutoff'}};done('late');
 await assert.rejects(pending,/stopped/);
 let called=false;
 await assert.rejects(resolveManagerPromptForDispatch(async()=>{called=true;return 'unused'},()=>state),/stopped/);
 assert.equal(called,false);
 state={shutdown:{phase:'draining',requestedAt:'cutoff',goalIds:['g-1']}};
 assert.equal(await resolveManagerPromptForDispatch(async()=>'finish',()=>state,'g-1'),'finish');
 await assert.rejects(resolveManagerPromptForDispatch(async()=>'new',()=>state,'g-2'),/stopped/);
});

test('host criteria review defers expensive construction until manager admission',async()=>{
 const source=readFileSync(process.env.GRAPH_PROMPT_HOST_SOURCE ?? new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('  const criteriaReviewRequests ='),end=source.indexOf('  // DSH 0.1.7+',start);
 assert.ok(start>=0&&end>start);
 let builds=0,received:any;
 const request=new Function('env','with(env){'+source.slice(start,end)+';return requestCriteriaReview;}')({
  appendEvent:()=>{},dirname,buildManagerPrompt:()=>{builds++;return 'supervisor context'},
  spawnManagedManager:async(_label:string,prompt:any)=>{received=prompt;return {childId:'manager'}}
 });
 request('root','g-1',{attempt:'att-1'},['verify']);
 assert.equal(builds,0,'review constructed a synchronous prompt before manager admission');
 assert.equal(typeof received,'function');
 const prompt=await received();assert.equal(builds,1);
 assert.match(prompt,/supervisor context/);assert.match(prompt,/verify/);
});
