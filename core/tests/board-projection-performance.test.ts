import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {init,createGoal,boardProjection} from '../ops.ts';
test('board projection reads goal files linearly instead of scanning all goals per card',()=>{
 const root=fs.mkdtempSync(join(tmpdir(),'graph-board-linear-'));const original=fs.readFileSync;let reads=0;
 try{
  init(root);for(let i=0;i<40;i++)createGoal(root,{title:'Task '+i,actor:'test'});
  fs.readFileSync=((path:any,...args:any[])=>{if(String(path).endsWith('.md'))reads++;return (original as any)(path,...args)}) as any;syncBuiltinESMExports();
  const board=boardProjection(root,{events:[]});const goals=[...board.backlog,...board.standalone,...board.versions.flatMap(v=>v.goals)];
  assert.equal(goals.length,40);assert(reads<=40*6,'goal reads must stay linear, observed '+reads);
 }finally{fs.readFileSync=original;syncBuiltinESMExports();fs.rmSync(root,{recursive:true,force:true})}
});
