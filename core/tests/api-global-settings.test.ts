import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { apply } from '../../dist/index.js';

function harness(initial:any = {}, config:any = {}, editor?:any, onDescribe?:(emit:()=>void)=>void) {
  let value={...initial};
  let reads=0;
  const handlers=new Map<string,Function>(), tools=new Map<string,any>(), disposers:Function[]=[];
  const ctx:any={
    get:(name:string)=>name==='configEditor'?editor:undefined,
    on:(name:string,fn:Function)=>{handlers.set(name,fn);return()=>handlers.delete(name);},
    effect:(fn:Function)=>{const d=fn();if(typeof d==='function')disposers.push(d);return d;},
    inject:(names:string[],fn:Function)=>{if(names.includes('settings'))fn({settings:{describe:()=>{reads++;onDescribe?.(()=>handlers.get('settings/document-updated')?.('dsh-graph-host',reads));return[{ns:'dsh-graph-host',value}];}},effect:(op:Function)=>op()});},
    tools:{register:(tool:any)=>{tools.set(tool.name,tool);return()=>{};},get:()=>({})},
  };
  const root=join(mkdtempSync(join(tmpdir(),'graph-global-settings-')),'.dsh-graph');
  apply(ctx,{root,...config});
  return {handlers,tools,root,update:(next:any)=>{value={...value,...next};handlers.get('settings/document-updated')?.('dsh-graph-host',2);},
    updateSilently:(next:any)=>{value={...value,...next};},
    reads:()=>reads,
    close:()=>{for(const d of disposers.reverse())d();},
    settings:()=>tools.get('graph_ap_control').run({action:'settings_get',workspace:dirname(root)},{agent:{session:{id:'ordinary'}}}),
    status:()=>tools.get('autopilot_status').run({workspace:dirname(root)},{agent:{session:{id:'ordinary'}}}),
  };
}

test('profile global capacity is consumed, updates live and preserves model settings',async()=>{
  const h=harness({apiConcurrencyLimit:2,subagentProvider:'existing-provider',subagentModel:'existing-model'});
  try{
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,2);
    assert.equal((await h.status()).scheduler.apiQueue.limit,2);
    h.update({apiConcurrencyLimit:9});
    const settings=(await h.settings()).settings;
    assert.equal(settings.apiConcurrencyLimit,9);assert.equal(settings.subagentModel,'existing-model');assert.equal(settings.subagentProvider,'existing-provider');
    assert.equal((await h.status()).scheduler.apiQueue.limit,9,'actual admission pool must consume the setting');
    const stream=h.handlers.get('llm/stream')!;
    const before=h.reads();
    let called=false;const iterator=stream({sessionId:'supervisor'},()=>{called=true;return(async function*(){yield 'reply';})();});
    assert.equal(called,true);assert.equal((await iterator.next()).value,'reply');await iterator.return();
    assert.equal(h.reads(),before,'ordinary chat does not scan the settings document on its critical path');
  }finally{h.close();}
});

test('compatibility form reads coalesce but explicit settings updates apply immediately',async(t)=>{
  t.mock.method(performance,'now',()=>12345);
  const h=harness({apiConcurrencyLimit:2,subagentModel:'keep-model'});
  try{
    const before=h.reads();
    for(let i=0;i<20;i++)await h.settings();
    assert.ok(h.reads()-before<=1,'one burst must not assemble every plugin form twenty times');
    h.update({apiConcurrencyLimit:4});
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,4);
    assert.equal((await h.settings()).settings.subagentModel,'keep-model');
  }finally{h.close();}
});

test('settings descriptor update emitted during describe cannot recursively assemble forms',async()=>{
  let emissions=0;
  let armed=false;
  const h=harness({apiConcurrencyLimit:3},{},undefined,emit=>{if(armed&&++emissions<12)emit();});
  try{
    armed=true;
    const before=h.reads();
    h.update({apiConcurrencyLimit:5});
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,5);
    assert.ok(h.reads()-before<=2,'describe update feedback must not recurse');
    assert.equal((await h.status()).scheduler.apiQueue.limit,5);
  }finally{h.close();}
});

test('compatibility cache expires even when an older host omits the update event',async()=>{
  const h=harness({apiConcurrencyLimit:2});
  try{
    await h.settings();
    h.updateSilently({apiConcurrencyLimit:4});
    await new Promise(resolve=>setTimeout(resolve,280));
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,4);
  }finally{h.close();}
});

test('failed compatibility projection does not poison later settings reads',async()=>{
  let fail=false;
  const h=harness({apiConcurrencyLimit:3},{},undefined,()=>{if(fail)throw new Error('temporary settings error');});
  try{
    fail=true;
    h.update({apiConcurrencyLimit:5});
    fail=false;
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,5);
  }finally{h.close();}
});

test('missing profile field defaults to six and explicit config works without profile value',async()=>{
  for(const [config,expected]of [[{},6],[{apiConcurrencyLimit:4},4]]){
    const h=harness({},config);try{assert.equal((await h.settings()).settings.apiConcurrencyLimit,expected);}finally{h.close();}
  }
});

test('invalid persisted global capacities safely use six',async()=>{
  for(const value of [0,-1,65,2.5,'8',null]){
    const h=harness({apiConcurrencyLimit:value});try{assert.equal((await h.settings()).settings.apiConcurrencyLimit,6);}finally{h.close();}
  }
});

test('live Loader entry avoids full settings assembly and follows volatile config replacement',async()=>{
  const entry:any={options:{id:'dsh-graph-host'},fiber:{state:2,config:{apiConcurrencyLimit:3,subagentModel:'native-model'}}};
  const h=harness({apiConcurrencyLimit:1},{},{entries:()=>[entry]});
  try{
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,3);
    const before=h.reads();
    for(let i=0;i<20;i++)await h.status();
    assert.equal(h.reads(),before,'status must not rebuild every plugin settings form');
    entry.fiber.config={apiConcurrencyLimit:5,subagentModel:'new-native-model'};
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,5);
    assert.equal((await h.settings()).settings.subagentModel,'new-native-model');
    entry.fiber.state=0;
    assert.equal((await h.settings()).settings.apiConcurrencyLimit,1,'inactive entry uses compatibility forms');
  }finally{h.close();}
});
