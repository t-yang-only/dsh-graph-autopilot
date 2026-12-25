import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {apply} from '../../dist/index.js';
import {init} from '../ops.ts';
import {readRecommendations} from '../autopilot.ts';

for (const promptField of ['prompt','text','scanPrompt',null]) {
  test(`recommendation scan HTTP accepts ${promptField ?? 'no prompt'} and saves results`,async()=>{
    const workspace=mkdtempSync(join(tmpdir(),'graph-scan-http-'));
    const root=join(workspace,'.dsh-graph');init(root);
    const routes=new Map<string,any>(),disposers:any[]=[];
    const ctx:any={
      get:(name:string)=>name==='webServer'?{register:(route:any)=>{routes.set(route.path,route);return ()=>{};}}:undefined,
      effect:(fn:any)=>{const dispose=fn();disposers.push(dispose);return dispose;},
      tools:{get:()=>({}),register:()=>()=>{}},
    };
    try{
      apply(ctx,{root});
      const body:any={workspace};if(promptField)body[promptField]='Improve export reliability';
      const req:any=Readable.from([JSON.stringify(body)]);
      req.method='POST';req.url='/api/dsh-graph-autopilot/scan';req.headers={'content-type':'application/json'};
      let status=0,payload:any;
      const res:any={writeHead:(code:number)=>{status=code;},setHeader:()=>{},end:(text:string)=>{payload=JSON.parse(text);}};
      await routes.get(req.url).handler(req,res);
      assert.equal(status,200,JSON.stringify(payload));
      assert.equal(payload.ok,true);
      assert.equal(payload.count,payload.recommendations.length);
      const persisted=readRecommendations(root);
      assert.equal(persisted.length,payload.count);
      for(let index=0;index<persisted.length;index++){
        for(const key of ['title','description','criteria','reason','score'])assert.deepEqual((persisted[index] as any)[key],payload.recommendations[index][key]);
      }
      if(promptField)assert(payload.recommendations.some((r:any)=>JSON.stringify(r).includes('Improve export reliability')),'request prompt must influence recommendations');
    }finally{
      for(const dispose of disposers)if(typeof dispose==='function')await dispose();
      rmSync(workspace,{recursive:true,force:true});
    }
  });
}
