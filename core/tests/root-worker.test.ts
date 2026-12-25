import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createCanonicalRootResolver} from '../root-worker.ts';
import {runWorktreeWorker} from '../worktree-worker.ts';
import {resolveCanonicalRoot, _gitRunner} from '../root.ts';

test('slow real root discovery preserves host heartbeat and coalesces concurrent reads',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-root-worker-'));
 const rootModule=new URL('../root.ts',import.meta.url).href;
 const fixture=join(dir,'slow.mjs');
 writeFileSync(fixture,`import {resolveCanonicalRoot,_gitRunner} from ${JSON.stringify(rootModule)};
 _gitRunner.execSync=(cmd)=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,150);return cmd.includes('worktree list')?'worktree '+${JSON.stringify(dir)}+'\\n':cmd.includes('show-toplevel')?${JSON.stringify(dir)}:'true';};
 _gitRunner.execFileSync=()=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);return [${JSON.stringify(dir)},${JSON.stringify(join(dir,'.git'))},${JSON.stringify(join(dir,'.git'))}].join('\\n');};
 export {resolveCanonicalRoot};`);
 let calls=0;
 const originalRunner={..._gitRunner};
 const resolver=createCanonicalRootResolver({run:async(config,workspace)=>{
  calls++;
  if(process.env.DSH_ROOT_SYNC_BASELINE==='1') return (await import(pathToFileURL(fixture).href)).resolveCanonicalRoot(config,workspace);
  return runWorktreeWorker(pathToFileURL(fixture).href,'resolveCanonicalRoot',[config,workspace]);
 }});
 let ticks=0;const timer=setInterval(()=>ticks++,10);
 try{
  const values=await Promise.all(Array.from({length:8},()=>resolver.resolve(null,dir)));
  assert.equal(calls,1);assert.ok(ticks>=10,'slow Git discovery blocked host heartbeat');
  assert.ok(values.every(x=>x.root===join(dir,'.dsh-graph')));
  await resolver.resolve(null,dir);assert.equal(calls,1,'warm read must not spawn again');
 }finally{Object.assign(_gitRunner,originalRunner);clearInterval(timer);resolver.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('TTL, git metadata changes, and failed lookups never reuse stale root results',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-root-cache-'));mkdirSync(join(dir,'.git'));
 let calls=0, refuse=false;
 const resolver=createCanonicalRootResolver({run:async()=>{calls++;if(refuse)throw Error('worker refused');return{root:join(dir,'.dsh-graph'),workspace:dir,canonicalWorkspace:dir,mode:'main-tree'};}});
 try{
  await resolver.resolve(null,dir);await resolver.resolve(null,dir);assert.equal(calls,1);
  utimesSync(join(dir,'.git'),new Date(),new Date(Date.now()+10000));
  await resolver.resolve(null,dir);assert.equal(calls,2);
  await resolver.resolve(null,dir,{ttlMs:0});assert.equal(calls,3);
  refuse=true;await assert.rejects(resolver.resolve(null,dir,{ttlMs:0}),/worker refused/);
  refuse=false;await resolver.resolve(null,dir,{ttlMs:0});assert.equal(calls,5);
  resolver.dispose();await assert.rejects(resolver.resolve(null,dir),/disposed/);
 }finally{resolver.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('only two discovery workers run at once; disposal rejects queued requests',async()=>{
 let active=0,peak=0;const releases:Array<()=>void>=[];
 const resolver=createCanonicalRootResolver({run:async(_config,workspace)=>{
  active++;peak=Math.max(peak,active);await new Promise<void>(ok=>releases.push(ok));active--;
  return{root:join(workspace,'.dsh-graph'),workspace,canonicalWorkspace:workspace,mode:'workspace-fallback'};
 }});
 const results=Array.from({length:6},(_,i)=>resolver.resolve(null,join(tmpdir(),'root-queue-'+i)));
 const settled=Promise.allSettled(results);
 assert.equal(releases.length,2);assert.equal(peak,2);
 resolver.dispose();releases.splice(0).forEach(release=>release());
 const rows=await settled;assert.ok(rows.every(row=>row.status==='rejected'));assert.equal(peak,2);
});

test('worker deadline and cancellation terminate actual blocking discovery',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-root-cancel-'));const file=join(dir,'hang.mjs');
 writeFileSync(file,'export function hang(){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000)}');
 try{
  await assert.rejects(runWorktreeWorker(pathToFileURL(file).href,'hang',[],{timeoutMs:100}),/timed out/);
  const controller=new AbortController();
  const task=runWorktreeWorker(pathToFileURL(file).href,'hang',[],{signal:controller.signal});
  controller.abort();await assert.rejects(task,/aborted/);
  await assert.rejects(runWorktreeWorker(pathToFileURL(file).href,'hang',[],{signal:controller.signal}),/aborted/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('metadata changed during discovery is retried before caching; unstable roots fail visibly',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-root-race-'));mkdirSync(join(dir,'.git'));let calls=0,unstable=false;
 const resolver=createCanonicalRootResolver({run:async()=>{
  calls++;if(calls===1||unstable)utimesSync(join(dir,'.git'),new Date(),new Date(Date.now()+calls*10000));
  return{root:join(dir,'.dsh-graph'),workspace:dir,canonicalWorkspace:dir,mode:'main-tree'};
 }});
 try{
  await resolver.resolve(null,dir);assert.equal(calls,2,'changed metadata requires a fresh result');
  await resolver.resolve(null,dir);assert.equal(calls,2);
  unstable=true;await assert.rejects(resolver.resolve(null,dir,{ttlMs:0}),/changed during/);
 }finally{resolver.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('worker resolver matches canonical semantics for main, tracked, scratch, linked, and absolute roots',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-root-real-'));const resolver=createCanonicalRootResolver();
 const git=(args:string[])=>execFileSync('git',args,{cwd:dir,windowsHide:true,stdio:'pipe'});
 try{
  git(['init']);writeFileSync(join(dir,'.gitignore'),'scratch/\nlinked/\n');mkdirSync(join(dir,'tracked'));writeFileSync(join(dir,'tracked','file'),'fixture');
  git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture']);
  mkdirSync(join(dir,'scratch'));git(['worktree','add','-b','fixture-linked',join(dir,'linked')]);
  for(const workspace of [dir,join(dir,'tracked'),join(dir,'scratch'),join(dir,'linked')]){
   assert.deepEqual(await resolver.resolve(null,workspace),resolveCanonicalRoot(null,workspace,{ttlMs:0}));
  }
  assert.deepEqual(await resolver.resolve({root:resolve(dir,'absolute')},dir),resolveCanonicalRoot({root:resolve(dir,'absolute')},dir));
 }finally{resolver.dispose();rmSync(dir,{recursive:true,force:true});}
});
