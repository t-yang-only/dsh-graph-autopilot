import {test} from 'node:test';import assert from 'node:assert/strict';import {createBackgroundProjection} from '../background-projection.ts';
const delay=()=>new Promise(r=>setTimeout(r,15));
test('disposing a board projection stops queued and later statistics refreshes',async()=>{
 const pending:Array<(value:number)=>void>=[];let calls=0;
 const get=createBackgroundProjection<number>(()=>{calls++;return new Promise(resolve=>pending.push(resolve))},10,1);
 for(let i=0;i<6;i++)get(String(i));await delay();assert.equal(calls,2);
 assert.equal(typeof (get as any).dispose,'function');(get as any).dispose();
 for(const resolve of pending)resolve(123);await delay();
 assert.equal(get('after-close'),null);assert.equal(calls,2);
});
test('slow historical work never delays cards, coalesces refresh and bounds background concurrency',async()=>{
 const pending=new Map<string,(v:number)=>void>();let active=0,max=0,calls=0;
 const get=createBackgroundProjection<number>(key=>{calls++;active++;max=Math.max(active,max);return new Promise<number>(resolve=>pending.set(key,v=>{active--;resolve(v)}))},10,5000);
 for(let i=0;i<6;i++)assert.equal(get(String(i)),null);assert.equal(calls,0);
 await delay();assert.equal(calls,2);for(let i=0;i<6;i++)get(String(i));assert.equal(calls,2);
 pending.get('0')!(123);await delay();assert.equal(get('0'),123);assert.equal(calls,3);assert.equal(max,2);
 for(let round=0;round<6;round++){for(const [key,resolve]of pending){pending.delete(key);resolve(456)}await delay()}
 assert.equal(max,2);
});
test('failed projection retains last real value and refreshes on a later request',async(t)=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const settle=async()=>{t.mock.timers.tick(0);await new Promise<void>(resolve=>setImmediate(resolve))};
 let n=0;const get=createBackgroundProjection(async()=>{n++;if(n===2)throw Error('temporary');return n===1?7:9},2,1);
 assert.equal(get('a'),null);await settle();assert.equal(get('a'),7);
 t.mock.timers.tick(1);assert.equal(get('a'),7);await settle();
 assert.equal(n,2);assert.equal(get('a'),7,'failed refresh must retain previous real value');
 t.mock.timers.tick(1);assert.equal(get('a'),7);await settle();assert.equal(get('a'),9);
 get.dispose();
});
