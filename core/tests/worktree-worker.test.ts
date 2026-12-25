import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {runWorktreeWorker,detectWorkspaceCleanlinessAsync,prepareAttemptWorktreeAsync} from '../worktree-worker.ts';

test('slow blocking operation leaves the host timer responsive and propagates worker errors',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-worker-'));
 try{const file=join(dir,'fixture.mjs');writeFileSync(file,`export function slow(){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);return 42}export function fail(){throw Error('fixture refusal')}export function crash(){process.exit(7)}`);
 let ticks=0;const timer=setInterval(()=>ticks++,10);
 try{assert.equal(await runWorktreeWorker(pathToFileURL(file).href,'slow',[]),42);assert.ok(ticks>=5,'host was blocked by worker operation');}finally{clearInterval(timer)}
 await assert.rejects(runWorktreeWorker(pathToFileURL(file).href,'fail',[]),/fixture refusal/);
 await assert.rejects(runWorktreeWorker(pathToFileURL(file).href,'crash',[]),/code 7/);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test('real worker creates and reuses an isolated worktree and refuses invalid baselines',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-worktree-'));
 const git=(args:string[])=>execFileSync('git',args,{cwd:dir,windowsHide:true,stdio:'pipe'});
 try{git(['init']);writeFileSync(join(dir,'README.md'),'fixture');git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture']);
 const root=join(dir,'.dsh-graph');mkdirSync(root);
 assert.equal((await detectWorkspaceCleanlinessAsync(dir)).clean,true);
 writeFileSync(join(dir,'README.md'),'fixture changed');
 assert.equal((await detectWorkspaceCleanlinessAsync(dir)).clean,false);
 const a=await prepareAttemptWorktreeAsync(root,'g-001','att-001',{enabled:true});assert.equal(a.created,true);
 const b=await prepareAttemptWorktreeAsync(root,'g-001','att-001',{enabled:true});assert.equal(b.reused,true);assert.deepEqual(b.worktree,a.worktree);
 await assert.rejects(prepareAttemptWorktreeAsync(root,'g-002','att-001',{enabled:true,baselineCommit:'does-not-exist'}),/commit/);
 const disabled=await prepareAttemptWorktreeAsync(root,'g-003','att-001',{enabled:false,reason:'explicit'});assert.equal(disabled.worktree,false);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
