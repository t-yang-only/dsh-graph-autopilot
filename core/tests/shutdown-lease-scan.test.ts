import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');

function harness(options:{phase?:string|null;finalizing?:boolean;busy?:boolean;reapError?:boolean;leaseError?:boolean;changedPhase?:string}={}){
 const state:any={shutdown:options.phase===null?null:{phase:options.phase??'draining',goalIds:['g-001'],finalizing:options.finalizing}};
 const calls:string[]=[],events:any[]=[];let reads=0;
 const tickStart=source.indexOf('    function shutdownTick(root) {'),tickEnd=source.indexOf('    function autopilotStop(',tickStart);
 const timer=source.indexOf('const autopilotManagerTimer = setInterval');
 const prefixStart=source.indexOf('          const st = readAutopilotState(r);',timer),prefixEnd=source.indexOf('          if (st.schedulerPaused',prefixStart);
 assert.ok(tickStart>=0&&tickEnd>tickStart&&prefixStart>timer&&prefixEnd>prefixStart);
 const predicateStart=source.indexOf('  const terminalManagedState = '),predicateEnd=source.indexOf('\n  try {',predicateStart);
 assert.ok(predicateStart>=0&&predicateEnd>predicateStart);
 const terminalManagedState=new Function(source.slice(predicateStart,predicateEnd)+';return terminalManagedState;')();
 const deps={terminalManagedState,apKnownRoots:new Set(['root']),shutdownOperations:new Map(options.busy?[['root',Promise.resolve()]]:[]),
 readAutopilotState:()=>{reads++;if(reads>1&&options.changedPhase)return{shutdown:{...state.shutdown,phase:options.changedPhase}};return state},
 reapStaleAttempts:(_root:string,opts:any)=>{calls.push('reap');assert.deepEqual(opts.goalIds,['g-001']);if(options.reapError)throw Error('attempt read failed');return{reaped:[],kept:[]}},
 reconcileExecutionLeases:()=>{calls.push('leases');if(options.leaseError)throw Error('lease read failed')},
 childLiveState:()=> 'unknown',retryQueuedInstructions:async()=>{},appendEvent:(_root:string,event:any)=>events.push(event),
 autopilotLog:()=>{},findGoalFile:()=>'',loadGoal:()=>({meta:{status:'review'}}),runnersForRoot:()=>[{current:{goalId:'g-001'}}],shutdownSnapshot:()=>({remaining:1})};
 const code=source.slice(tickStart,tickEnd)+';return {direct:shutdownTick,timer:()=>{for(const r of ["root"]){'+source.slice(prefixStart,prefixEnd)+'}}};';
 const api=new Function(...Object.keys(deps),code)(...Object.values(deps));
 return{...api,calls,events};
}

test('manager recovery checks draining leases once, after pending-attempt recovery',()=>{
 const h=harness();h.timer();assert.deepEqual(h.calls,['reap','leases']);
});

test('attempt recovery failure never skips the direct draining lease check',()=>{
 const h=harness({reapError:true});h.direct('root');assert.deepEqual(h.calls,['reap','leases']);
 assert.equal(h.events.length,1);assert.match(h.events[0].details.error,/attempt read failed/);
});

test('manager recovery retains one lease check for finalizing, forcing, busy and normal roots',()=>{
 for(const options of [{finalizing:true},{phase:'forcing'},{busy:true},{phase:null}]){
  const h=harness(options);h.timer();assert.deepEqual(h.calls,['leases']);
 }
});

test('a changed shutdown phase keeps the manager fallback lease check',()=>{
 const h=harness({changedPhase:'forcing'});h.timer();assert.deepEqual(h.calls,['leases']);
});

test('a failing lease check is recorded once without crashing or duplicate retries',()=>{
 const h=harness({leaseError:true});assert.doesNotThrow(()=>h.timer());assert.deepEqual(h.calls,['reap','leases']);
 assert.equal(h.events.length,1);assert.match(h.events[0].details.error,/lease read failed/);
});

test('completed shutdown roots do not reconcile leases again',()=>{
 for(const phase of ['stopped','forced']){
  const h=harness({phase});h.timer();assert.deepEqual(h.calls,[]);
 }
});
