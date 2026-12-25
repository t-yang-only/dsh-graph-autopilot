import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {resolveCanonicalRoot,_gitRunner,_clearCanonicalRootCache} from '../root.ts';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'graph-main-fast-'));
 const git=(args:string[])=>execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'});
 git(['init']);mkdirSync(join(root,'tracked'));mkdirSync(join(root,'scratch'));
 writeFileSync(join(root,'tracked','file'),'fixture');writeFileSync(join(root,'.gitignore'),'scratch/\nlinked/\n');
 git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture']);
 return{root,git};
}

test('main workspace discovery never enumerates other worktrees',()=>{
 const {root}=fixture(),original=_gitRunner.execSync;
 try{
  _gitRunner.execSync=()=>{throw Error('Worktree enumeration must not run for a main tree')};
  const result=resolveCanonicalRoot(null,root,{ttlMs:0});
  assert.equal(result.mode,'main-tree');assert.equal(result.root,join(root,'.dsh-graph'));
 }finally{_gitRunner.execSync=original;_clearCanonicalRootCache();rmSync(root,{recursive:true,force:true})}
});

test('main-tree fast discovery preserves tracked and ignored subdirectory boundaries',()=>{
 const {root}=fixture(),original=_gitRunner.execSync;
 try{
  _gitRunner.execSync=()=>{throw Error('Main metadata must suffice')};
  const tracked=resolveCanonicalRoot(null,join(root,'tracked'),{ttlMs:0});
  assert.equal(tracked.mode,'canonicalized');assert.equal(tracked.root,join(root,'.dsh-graph'));
  const scratch=resolveCanonicalRoot(null,join(root,'scratch'),{ttlMs:0});
  assert.equal(scratch.mode,'workspace-fallback');assert.equal(scratch.root,join(root,'scratch','.dsh-graph'));
 }finally{_gitRunner.execSync=original;_clearCanonicalRootCache();rmSync(root,{recursive:true,force:true})}
});

test('linked worktree still enumerates the primary tree and resolves to its graph',()=>{
 const {root,git}=fixture(),original=_gitRunner.execSync;let lists=0;
 try{
  const linked=join(root,'linked');git(['worktree','add','-b','fixture-linked',linked]);
  _gitRunner.execSync=(command:string,options:any)=>{if(command.includes('worktree list'))lists++;return original(command,options)};
  const result=resolveCanonicalRoot(null,linked,{ttlMs:0});
  assert.equal(result.mode,'canonicalized');assert.equal(result.canonicalWorkspace,resolve(root));assert.equal(lists,1);
 }finally{_gitRunner.execSync=original;_clearCanonicalRootCache();rmSync(root,{recursive:true,force:true})}
});

test('unavailable or incomplete combined metadata retains the legacy discovery fallback',()=>{
 const {root}=fixture(),original=_gitRunner.execFileSync;
 try{
  for(const broken of [null,'incomplete\n']){
   _gitRunner.execFileSync=(file:string,args:string[],options:any)=>{
    if(args[0]==='rev-parse'){if(broken===null)throw Error('Unavailable metadata flags');return broken as any}
    return original(file,args,options);
   };
   const result=resolveCanonicalRoot(null,root,{ttlMs:0});assert.equal(result.mode,'main-tree');
  }
 }finally{_gitRunner.execFileSync=original;_clearCanonicalRootCache();rmSync(root,{recursive:true,force:true})}
});
