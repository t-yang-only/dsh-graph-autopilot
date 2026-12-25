import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startGraphChild} from '../subagent-start.ts';

test('新版宿主使用startActivation并保持真实父代理、权限和回执',async()=>{
 const parent={id:'real-parent'};const controller=new AbortController();
 const request={parent,prompt:[{type:'text',text:'task'}],toolFilter:{deny:['private']},agentOptions:{model:'original'}};
 const spec={provider:'spawn',label:'graph:rec-manager',request,signal:controller.signal};
 let received:any;
 const receipt={childId:'actual-child',messageId:'accepted-message',result:Promise.resolve({})};
 const host=new Proxy({startActivation:async(s:any)=>{received=s;return receipt;}},{get:(target,key)=>key in target?Reflect.get(target,key):()=>{throw new Error('unregistered proxy method');}});
 assert.equal(await startGraphChild(host,spec),receipt);
 assert.equal(received.request,request);assert.equal(received.signal,controller.signal);assert.equal(received.delivery,'parent');
});

test('旧宿主调用原startContinuable且不改参数',async()=>{
 const spec={request:{parent:{id:'parent'}}};let received:any;
 const receipt={childId:'legacy'};
 assert.equal(await startGraphChild({startContinuable:async(s:any)=>{received=s;return receipt;}},spec),receipt);
 assert.equal(received,spec);
});

test('新版拒绝不得回退重复派发；异步结果失败必须报告',async()=>{
 const denied=Object.assign(new Error('host approval denied'),{code:'UNAUTHORIZED'});let legacy=0;
 await assert.rejects(startGraphChild({startActivation:async()=>{throw denied;},startContinuable:async()=>{legacy++;}},{}),e=>e===denied);
 assert.equal(legacy,0);
 const errors:any[]=[];
 await startGraphChild({startActivation:async()=>({childId:'actual',result:Promise.reject(denied)})},{},e=>errors.push(e));
 await Promise.resolve();assert.deepEqual(errors,[denied]);
});

test('没有已注册创建API时返回可诊断错误',async()=>{
 const proxy=new Proxy({},{get:()=>()=>{throw new Error('undefined.call');}});
 await assert.rejects(startGraphChild(proxy,{}),/startActivation.*startContinuable/);
});
