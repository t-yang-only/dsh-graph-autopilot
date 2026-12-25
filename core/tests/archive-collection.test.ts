import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

const oldRoot=process.env.COLLECTION_OLD_ROOT;
const ops=await import(oldRoot?pathToFileURL(join(oldRoot,'core/ops.js')).href:'../ops.ts');
const ap=await import(oldRoot?pathToFileURL(join(oldRoot,'core/autopilot.js')).href:'../autopilot.ts');
const roots:string[]=[];
function fixture(){const root=mkdtempSync(join(tmpdir(),'dsh-archive-collection-'));roots.push(root);ops.init(root);return root;}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

test('explicit archive and recycle-bin actions produce disjoint lists',()=>{
  const root=fixture();
  const archived=ops.createGoal(root,{title:'Keep in archive',actor:'test'});
  const removed=ops.createGoal(root,{title:'Keep in recycle bin',actor:'test'});
  ops.archiveGoal(root,archived,{actor:'test'});
  ops.archiveGoal(root,removed,{actor:'test',collection:'trash'});
  const list=ap.listTrash(root);
  assert.deepEqual(list.goals.map((g:any)=>g.id),[removed]);
  assert.deepEqual(list.archiveGoals.map((g:any)=>g.id),[archived]);
});

test('legacy tasks stay in the recycle bin without file migration or rewriting',()=>{
  const root=fixture();
  const id=ops.createGoal(root,{title:'Historical removed task',actor:'test'});
  ops.archiveGoal(root,id,{actor:'test'});
  const file=ops.findGoalFile(root,id),doc=ops.loadGoal(file);
  delete doc.meta.archive_collection;ops.saveGoal(file,doc);
  const before=readFileSync(file,'utf8');
  const list=ap.listTrash(root);
  assert.deepEqual(list.goals.map((g:any)=>g.id),[id]);
  assert.deepEqual(list.archiveGoals,[]);
  assert.equal(readFileSync(file,'utf8'),before);
});

test('restoring then removing an archived task switches collections correctly',()=>{
  const root=fixture(),id=ops.createGoal(root,{title:'Restore and remove',actor:'test'});
  ops.archiveGoal(root,id,{actor:'test'});
  ops.unarchiveGoal(root,id,{actor:'test'});
  assert.equal(ops.loadGoal(ops.findGoalFile(root,id)).meta.archive_collection,undefined);
  ops.archiveGoal(root,id,{actor:'test',collection:'trash'});
  const list=ap.listTrash(root);
  assert.deepEqual(list.goals.map((g:any)=>g.id),[id]);
  assert.deepEqual(list.archiveGoals,[]);
});

test('deleting from archive only moves to recycle bin and preserves restorable files',()=>{
  const root=fixture(),id=ops.createGoal(root,{title:'Preserve archived task',description:'Keep all task content',version:'standalone',actor:'test'});
  const active=ops.findGoalFile(root,id);
  const attachment=join(dirname(active),'cards','evidence.txt');
  mkdirSync(dirname(attachment),{recursive:true});writeFileSync(attachment,'keep evidence');
  ops.archiveGoal(root,id,{actor:'test'});
  const archived=ops.findGoalFile(root,id),before=ops.loadGoal(archived);
  const savedAttachment=join(dirname(archived),'cards','evidence.txt');
  ap.listTrash(root);
  ops.moveArchivedGoalToTrash(root,id,'test');
  assert.equal(ops.findGoalFile(root,id),archived,'classification must not relocate files');
  assert.deepEqual(ops.loadGoal(archived),{...before,meta:{...before.meta,archive_collection:'trash'}});
  assert.equal(readFileSync(savedAttachment,'utf8'),'keep evidence');
  assert.deepEqual(ap.listTrash(root).archiveGoals,[]);
  assert.deepEqual(ap.listTrash(root).goals.map((g:any)=>g.id),[id]);
  ops.moveArchivedGoalToTrash(root,id,'test');
  ops.unarchiveGoal(root,id,{actor:'test'});
  assert.equal(readFileSync(attachment,'utf8'),'keep evidence');
  assert.equal(ops.findGoalFile(root,id),active);
  assert.equal(ops.loadGoal(active).meta.archived,false);
});

test('archive delete rejects active tasks without modifying them',()=>{
  const root=fixture(),id=ops.createGoal(root,{title:'Active task',actor:'test'});
  const file=ops.findGoalFile(root,id),before=readFileSync(file,'utf8');
  assert.throws(()=>ops.moveArchivedGoalToTrash(root,id,'test'),/未归档/);
  assert.equal(readFileSync(file,'utf8'),before);
});
