import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerOptionalHttpRoutes} from '../optional-http-routes.ts';
test('late HTTP dependency registers and service replacement cleans old routes',()=>{
 let connect:any,cleanup:any;let count=0,removed=0;
 const stop=registerOptionalHttpRoutes({inject(deps:any,callback:any){assert.deepEqual(deps,['webServer']);connect=callback;return ()=>cleanup?.()}},()=>[{path:'/board'},{path:'/agents'}]);
 assert.equal(count,0); // No startup deadline: service may arrive arbitrarily late.
 const host=()=>({webServer:{register(){count++;return ()=>removed++}},effect(fn:any){cleanup=fn()}});
 connect(host());assert.equal(count,2);cleanup();assert.equal(removed,2);
 connect(host());assert.equal(count,4);stop();assert.equal(removed,4);
});
test('HTTP partial registration rolls back all installed routes',()=>{
 let removed=0;
 assert.throws(()=>registerOptionalHttpRoutes({inject(_:any,cb:any){cb({webServer:{register(route:any){if(route.path==='/bad')throw Error('failure');return ()=>removed++}},effect(fn:any){fn()}})}},()=>[{path:'/ok'},{path:'/bad'}]),/failure/);
 assert.equal(removed,1);
});
test('disposed HTTP fallback cannot register late services',async()=>{
 let count=0;
 const ctx:any={get:()=>undefined};const stop=registerOptionalHttpRoutes(ctx,()=>[{path:'/board'}]);stop();
 ctx.get=()=>({register(){count++}});await new Promise(r=>setTimeout(r,550));assert.equal(count,0);
});
