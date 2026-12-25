import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolveManagerPromptForDispatch} from '../manager-prompt-worker.ts';

function harness() {
  const source=process.env.GRAPH_HOST_SOURCE
    ? readFileSync(process.env.GRAPH_HOST_SOURCE,'utf8')
    : readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
  const start=source.indexOf('  const spawnManagedManager = async ');
  const end=source.indexOf('  // A completed attempt with unchecked criteria',start);
  assert.ok(start>0&&end>start);
  const entries=new Map(),children=new Map([['root','child']]),logs:any[]=[],captures:any[]=[];
  let resolve:(value:any)=>void,reject:(error:any)=>void;
  const resultPromise=new Promise((yes,no)=>{resolve=yes;reject=no});
  const spawnChild=async()=>({childId:'child',parentSessionId:'parent',resultPromise});
  const captureAttemptResults=(value:any)=>{captures.push(value);entries.delete(value.id)};
  const run=new Function('resolveManagerPromptForDispatch','managerPromptBuilder','readAutopilotState','collectManagerTaskReplies','spawnChild','indexManagerChild','managerChildIndex','managerChildren','observedManagerResults','appendEvent','captureAttemptResults','subagentSpawnErrorText','ctx','readSupervisorSession','managerWakeupSnapshot','managerWakeupDeadline','recordManagerWakeupFailure','clearManagerWakeupSnapshot',source.slice(start,end)+';return spawnManagedManager;')(
    resolveManagerPromptForDispatch,{disposed:false},()=>({}),
    ()=>[],spawnChild,(id:string,entry:any)=>entries.set(id,entry),entries,children,new WeakSet(),(_root:string,e:any)=>logs.push(e),captureAttemptResults,(e:any)=>String(e?.message??e),{get:()=>undefined},()=>null,()=>({}),()=>undefined,()=>{},()=>{},
  );
  return {entries,children,logs,captures,resolve:resolve!,reject:reject!,wake:()=>run('graph:rec-manager','task',{},'root','test'),async flush(){await new Promise(r=>setImmediate(r))}};
}

test('十个共享创建结果的主管请求只收尾一次失败',async()=>{
  const h=harness();await Promise.all(Array.from({length:10},()=>h.wake()));
  h.resolve({stopReason:'error',diagnostic:'fixture failure'});await h.flush();
  assert.equal(h.logs.filter(e=>e.event==='autopilot.manager_result_failed').length,1);
  assert.equal(h.entries.size,0);assert.equal(h.children.size,0);
});

test('十个共享创建结果的主管请求只处理一次完成',async()=>{
  const h=harness();await Promise.all(Array.from({length:10},()=>h.wake()));
  h.resolve({stopReason:'completed',output:[]});await h.flush();
  assert.equal(h.captures.length,1);
});

test('宿主结束事件先收尾时结果Promise不能再次写失败',async()=>{
  const h=harness();await h.wake();h.entries.delete('child');h.children.delete('root');
  h.resolve({stopReason:'error'});await h.flush();
  assert.equal(h.logs.filter(e=>e.event==='autopilot.manager_result_failed').length,0);
});

test('结果Promise拒绝同样释放占位并保留诊断，不吞掉失败',async()=>{
  const h=harness();await Promise.all(Array.from({length:10},()=>h.wake()));
  h.reject(new Error('fixture result observer rejected'));await h.flush();
  assert.equal(h.entries.size,0);assert.equal(h.children.size,0);
  const failures=h.logs.filter(e=>e.event==='autopilot.manager_result_failed');assert.equal(failures.length,1);
  assert.match(failures[0].details.diagnostic,/fixture result observer rejected/);
});

test('旧主管迟到的失败不能清掉新主管',async()=>{
  const h=harness();await h.wake();h.children.set('root','new-child');
  h.resolve({stopReason:'error'});await h.flush();assert.equal(h.children.get('root'),'new-child');
});
