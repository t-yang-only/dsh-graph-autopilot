import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {apply} from '../../dist/index.js';
import {init,createGoal} from '../ops.ts';

test('GUI archive and recycle-bin routes remain separate, including batch restore',async()=>{
  const workspace=mkdtempSync(join(tmpdir(),'dsh-archive-http-'));
  const root=join(workspace,'.dsh-graph');init(root);
  const routes=new Map<string,any>(),disposers:any[]=[];
  const ctx:any={
    get:(name:string)=>name==='webServer'?{register:(route:any)=>{routes.set(route.path,route);return ()=>{};}}:name==='sandboxPolicy'?{workspaceRoot:workspace}:undefined,
    effect:(fn:any)=>{const dispose=fn();disposers.push(dispose);return dispose;},
    tools:{get:()=>({}),register:()=>()=>{}},
  };
  async function post(path:string,body:any,expectedStatus=200){
    const req:any=Readable.from([JSON.stringify(body)]);req.method='POST';req.url=path;req.headers={'content-type':'application/json'};
    let status=0,payload:any;
    const res:any={writeHead:(s:number)=>{status=s;},setHeader:()=>{},end:(text:string)=>{payload=JSON.parse(text);}};
    assert(routes.has(path),'route not registered: '+path);
    await routes.get(path).handler(req,res);
    assert.equal(status,expectedStatus,JSON.stringify(payload));return payload;
  }
  try {
    apply(ctx,{root});
    const archived=createGoal(root,{title:'Archive from GUI',actor:'test'});
    const removed=createGoal(root,{title:'Remove from GUI',actor:'test'});
    await post('/api/dsh-graph/archive',{goal:archived});
    await post('/api/dsh-graph-autopilot/archive',{workspace,goal:removed,collection:'trash'});
    const first=await post('/api/dsh-graph-autopilot/trash',{workspace,action:'list'});
    assert.deepEqual(first.goals.map((g:any)=>g.id),[removed]);
    assert.deepEqual(first.archiveGoals.map((g:any)=>g.id),[archived]);
    await post('/api/dsh-graph-autopilot/trash',{workspace,action:'purge-goal',goal:archived,confirm:true},400);
    await post('/api/dsh-graph-autopilot/trash',{workspace,action:'move-goal-to-trash',goal:archived});
    const moved=await post('/api/dsh-graph-autopilot/trash',{workspace,action:'list'});
    assert.deepEqual(moved.archiveGoals,[]);
    assert.deepEqual(moved.goals.map((g:any)=>g.id).sort(),[removed,archived].sort());
    await post('/api/dsh-graph-autopilot/trash',{workspace,action:'restore-all-draft',goals:[archived]});
    const last=await post('/api/dsh-graph-autopilot/trash',{workspace,action:'list'});
    assert.deepEqual(last.goals.map((g:any)=>g.id),[removed]);
    assert.deepEqual(last.archiveGoals,[]);
  } finally {
    for(const dispose of disposers) if(typeof dispose==='function')dispose();
    rmSync(workspace,{recursive:true,force:true});
  }
});
