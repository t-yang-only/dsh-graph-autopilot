import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {init} from '../ops.ts';
import {registerManagedWorkspace} from '../workspace-registry.ts';
import {apply} from '../../dist/index.js';
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('real host middleware exempts ordinary conversations with six restored Graph streams active',async(t)=>{
  const savedHome=process.env.DSH_HOME;
  const home=mkdtempSync(join(tmpdir(),'graph-scope-host-'));process.env.DSH_HOME=home;
  const root=join(home,'workspace','.dsh-graph');init(root);registerManagedWorkspace(root);
  writeFileSync(join(root,'autopilot-children.json'),JSON.stringify(Array.from({length:6},(_,i)=>({childId:'managed-'+i,parentId:'main'}))));
  const handlers=new Map<string,Function>();let dispose:Function|undefined;
  const ctx:any={
    get:(name:string)=>name==='agents'?{get:(id:string)=>({session:{id,header:{...(id.startsWith('managed-')?{parentSession:'main'}:{})}}})}:undefined,
    on:(event:string,handler:Function)=>{handlers.set(event,handler);return ()=>handlers.delete(event);},
    effect:(fn:Function)=>{dispose=fn();return dispose;},tools:{register:()=>()=>{},get:()=>({})},
  };
  const streams:AsyncIterator<any>[]=[];
  try{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:100000});
    apply(ctx,{root});const hook=handlers.get('llm/stream')!;assert.ok(hook);
    for(let i=0;i<6;i++){
      const iterator=hook({sessionId:'managed-'+i},async function*(){yield i;})[Symbol.asyncIterator]();streams.push(iterator);
      const pending=iterator.next();t.mock.timers.tick(3000);await tick();await pending;
    }
    for(const sessionId of ['main','ordinary-other','ordinary-same-workspace',undefined]){
      let upstream=false;
      const iterable=hook({sessionId,provider:'fixture-provider',model:'same-model'},()=>{upstream=true;return(async function*(){yield 'ordinary';})();});
      assert.equal(upstream,true,'ordinary conversation must bypass the saturated Graph hook');
      assert.equal((await iterable[Symbol.asyncIterator]().next()).value,'ordinary');
    }
  }finally{
    for(const stream of streams)await stream.return?.();dispose?.();
    if(savedHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=savedHome;
    rmSync(home,{recursive:true,force:true});
  }
});
