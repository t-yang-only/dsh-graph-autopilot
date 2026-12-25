import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import ts from 'typescript';

function harness(status:string,pending=false){
 const source=readFileSync(new URL('../autopilot.ts',import.meta.url),'utf8');
 const a=source.indexOf('export function reapStaleAttempts('),b=source.indexOf('// ---------------------------------------------------------------------------',a);
 const js=ts.transpile(source.slice(a,b).replace('export function','function'),{target:ts.ScriptTarget.ES2022});
 const file=join('root','goals','g-001','goal.md'),dir=join(dirname(file),'attempts');let reads=0,lists=0;const writes:any[]=[],events:any[]=[];
 const deps={join,dirname,listGoalFiles:()=>[file],existsSync:()=>true,readdirSync:()=>{lists++;return['att-001','att-002']},
 loadGoal:(p:string)=>{if(p===file)return{meta:{id:'g-001',status}};reads++;return{meta:{id:p.includes('att-001')?'att-001':'att-002',result:pending?'pending':'completed',child_id:'live',started_at:'2020-01-01'}}},
 saveGoal:(_file:any,doc:any)=>writes.push(doc),appendEvent:(_root:any,event:any)=>events.push(event),
 readGoalBinding:()=>null,readEvents:()=>[]};
 const reap=new Function(...Object.keys(deps),js+';return reapStaleAttempts;')(...Object.values(deps));
 const result=reap('root',{actor:'test',isLive:()=>true});return{result,reads,lists,writes,events};
}

test('settled attempts on review or delivered goals are read only in the primary recovery scan',()=>{
 for(const status of ['review','delivered','blocked','planning']){const h=harness(status);assert.equal(h.reads,2,'non-running goals need no second attempt pass');assert.equal(h.lists,1);assert.deepEqual(h.writes,[]);assert.deepEqual(h.events,[]);}
});
test('review goals still inspect pending children and preserve live attempts',()=>{
 const h=harness('review',true);assert.equal(h.result.kept.length,2);assert.equal(h.reads,2);assert.equal(h.writes.length,0);
});
test('an in-progress goal without pending attempts still recovers to planning',()=>{
 const h=harness('in_progress');assert.equal(h.writes.length,1);assert.equal(h.writes[0].meta.status,'planning');
});
