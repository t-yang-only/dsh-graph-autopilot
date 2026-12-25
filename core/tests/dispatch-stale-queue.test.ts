import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Exercise the host's actual queue admission loop without starting a real agent.
function admit(statuses:Record<string,string>, queue:string[]) {
  const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
  const start=source.indexOf('      while (tries-- > 0 && r.queue.length) {');
  const end=source.indexOf('      if (!nextId) {',start);
  assert.ok(start>=0&&end>start,'queue admission loop must be present');
  const run=new Function('statuses','queue',`
    const root='fixture',r={queue:[...queue],version:'backend',done:[]};
    const events=[],dispatchInFlightGoals=new Set(),capacityDeferredGoals=new Map();
    const shutdownAllows=()=>true,readAutopilotState=()=>({});
    const findGoalFile=(_,id)=>id,loadGoal=id=>({meta:{status:statuses[id]}});
    const appendEvent=(_,event)=>events.push(event),autopilotLog=()=>{};
    const gateOn=false,gateWait=new Map();let deferredWait=false,nextId=null,tries=r.queue.length;
    ${source.slice(start,end)}
    return {nextId,events,done:r.done,queue:r.queue};
  `);
  return run(statuses,queue);
}

test('a delivered target retained in a restored queue is skipped before claiming a slot or spawning a peer',()=>{
  const result=admit({'g-068':'delivered','g-059':'planning'},['g-068','g-059']);
  assert.equal(result.nextId,'g-059');
  assert.ok(result.events.some((e:any)=>e.event==='autopilot.delivered_goal_skipped'&&e.goal==='g-068'));
});

test('an entirely delivered queue drains without turning completion into dispatch failure',()=>{
  const result=admit({'g-068':'delivered'},['g-068','g-068']);
  assert.equal(result.nextId,null);
  assert.deepEqual(result.queue,[]);
  assert.equal(result.events.some((e:any)=>e.event==='autopilot.goal_failed'),false);
});

test('blocked targets remain skipped while runnable tasks keep their queue order',()=>{
  const result=admit({'g-001':'blocked','g-002':'planning','g-003':'executing'},['g-001','g-002','g-003']);
  assert.equal(result.nextId,'g-002');
  assert.deepEqual(result.queue,['g-003']);
  assert.ok(result.events.some((e:any)=>e.event==='autopilot.blocked_goal_skipped'));
});
