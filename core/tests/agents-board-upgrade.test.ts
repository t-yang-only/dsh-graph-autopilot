import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../../dsh-graph-host/lib/client/kanban.js', import.meta.url), 'utf8');
const ast = ts.createSourceFile('kanban.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let code = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'AgentsBoard') code = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert(code);
function harness() {
  const slots: any[] = [], effects: any[] = [], requests: any[] = [], updates: any[] = [];
  let cursor = 0, props: any = {workspace:'A',variant:'tab'};
  const h = (type: any, props: any, ...children: any[]) => ({type,props:props??{},children:children.flat(Infinity).filter(x=>x!=null&&x!==false)});
  const React = {
    useState(initial: any) {const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],(next:any)=>{slots[i]=typeof next==='function'?next(slots[i]):next;updates.push(slots[i]);}];},
    useRef(initial: any) {const i=cursor++;return slots[i]??={current:initial};},
    useCallback(fn:any,deps:any[]) {const i=cursor++;if(!slots[i]||deps.some((v,j)=>v!==slots[i].deps[j]))slots[i]={fn,deps};return slots[i].fn;},
    useEffect(fn:any,deps:any[]) {const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){slots[i]={deps,cleanup:old?.cleanup};effects.push(()=>{old?.cleanup?.();slots[i].cleanup=fn();});}}
  };
  const fetch = (url:any) => new Promise((resolve,reject)=>requests.push({url,resolve:(data:any)=>resolve({ok:true,json:async()=>data}),reject}));
  const constants = readFileSync(new URL('../../dsh-graph-host/lib/client/constants.js', import.meta.url), 'utf8');
  const snapshot = new Function(constants.slice(constants.indexOf('    const graphPageSnapshots ='), constants.indexOf('    // End page snapshots.')) + ';return graphPageSnapshot;')();
  const Component = new Function('React','h','fetch','graphUrl','setInterval','clearInterval','sessionLinkBtn','LiveStrip','AgentSender','ExecutionInsights','graphPageSnapshot',code+';return AgentsBoard;')(
    React,h,fetch,(p:string,_:any,ws:string)=>p+'?workspace='+ws,()=>1,()=>{},(_:any,id:string,label:string)=>h('button',{},label),'LiveStrip','AgentSender','ExecutionInsights',snapshot);
  const render = (next=props,flush=true) => {props=next;cursor=0;const tree=Component(props);if(flush)while(effects.length)effects.shift()();return tree;};
  const nodes=(tree:any):any[]=>tree&&typeof tree==='object'?[tree,...(tree.children??[]).flatMap(nodes)]:[];
  const text=(tree:any):string=>typeof tree==='string'?tree:typeof tree==='number'?String(tree):(tree?.children??[]).map(text).join('');
  const find=(tree:any,predicate:any)=>{const node=nodes(tree).find(predicate);assert(node,'UI control must exist');return node;};
  const button=(tree:any,label:string)=>find(tree,(n:any)=>n.type==='button'&&text(n)===label);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const cards=(tree:any)=>nodes(tree).filter(n=>n.props.className==='dg-agents-card');
  return {render,nodes,text,find,button,cards,requests,updates,settle};
}
const agents = [
  {goal:'ended',child_id:'gone',parent_session_id:'parent',live:'gone',tokens:100},
  {goal:'running',child_id:'running',parent_session_id:'parent',live:'running',tokens:20,model:'model-A'},
  {goal:'idle',child_id:'idle',parent_session_id:'parent',live:'idle',tokens:70},
  {goal:'missing-parent',child_id:'no-parent',live:'running'}
];
async function loaded(data=agents) {const ui=harness();ui.render();ui.requests[0].resolve({ok:true,agents:data});await ui.settle();return ui;}

test('execution board searches, filters and orders sessions without changing overall totals',async()=>{
  const ui=await loaded();let tree=ui.render();assert.equal(ui.cards(tree)[0].props['data-agents-child-id'],'no-parent');
  ui.find(tree,(n:any)=>n.props['data-agents-filter']==='idle').props.onClick();tree=ui.render();assert.equal(ui.cards(tree).length,1);assert(ui.text(tree).includes('显示 1 / 4'));
  ui.find(tree,(n:any)=>n.props['data-agents-filter']==='all').props.onClick();tree=ui.render();
  ui.find(tree,(n:any)=>n.props['aria-label']==='搜索执行任务').props.onChange({target:{value:'MODEL-a'}});tree=ui.render();assert.equal(ui.cards(tree).length,1);assert.equal(ui.cards(tree)[0].props['data-agents-child-id'],'running');
  ui.find(tree,(n:any)=>n.props['aria-label']==='搜索执行任务').props.onChange({target:{value:''}});tree=ui.render();
  ui.find(tree,(n:any)=>n.props['aria-label']==='任务排序').props.onChange({target:{value:'tokens'}});assert.equal(ui.cards(ui.render())[0].props['data-agents-child-id'],'gone');
});
test('execution board ignores previous workspace responses and clears stale selection',async()=>{
  const ui=harness();ui.render();ui.render({workspace:'B',variant:'tab'});ui.requests[1].resolve({ok:true,agents:[agents[1]]});await ui.settle();
  ui.requests[0].resolve({ok:true,agents:[agents[0]]});await ui.settle();let tree=ui.render();assert.equal(ui.cards(tree)[0].props['data-agents-child-id'],'running');
  ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();assert(ui.text(tree).includes('已选 1'));
  ui.render({workspace:'C',variant:'tab'});tree=ui.render();assert.equal(ui.cards(tree).length,0);assert.equal(ui.nodes(tree).filter(n=>n.props.type==='checkbox'&&n.props.checked).length,0);
});
test('execution board coalesces overlapping refreshes and refreshes again after completion',async()=>{
  const ui=await loaded();let tree=ui.render();const refresh=ui.find(tree,(n:any)=>n.props['aria-label']==='刷新执行任务').props.onClick;
  refresh({stopPropagation(){}});refresh({stopPropagation(){}});assert.equal(ui.requests.length,2);ui.requests[1].resolve({ok:true,agents:[agents[1]]});await ui.settle();assert.equal(ui.cards(ui.render())[0].props['data-agents-child-id'],'running');refresh({stopPropagation(){}});assert.equal(ui.requests.length,3);ui.requests[2].resolve({ok:true,agents:[agents[0]]});await ui.settle();assert.equal(ui.cards(ui.render())[0].props['data-agents-child-id'],'gone');
});
test('execution board only selects sendable results and prunes ended sessions after refresh',async()=>{
  const ui=await loaded();let tree=ui.render();ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();
  assert.equal(ui.nodes(tree).filter(n=>n.props.type==='checkbox'&&n.props.checked).length,2);
  ui.find(tree,(n:any)=>n.props['aria-label']==='刷新执行任务').props.onClick({stopPropagation(){}});ui.requests[1].resolve({ok:true,agents:[{...agents[1],live:'gone'}]});await ui.settle();tree=ui.render();assert.equal(ui.nodes(tree).filter(n=>n.props.type==='checkbox'&&n.props.checked).length,0);
});
test('execution board deduplicates message recipients and blocks rapid repeated sends and IME enter',async()=>{
  const ui=await loaded([agents[1],{...agents[1],attempt:2}]);let tree=ui.render();ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();
  ui.find(tree,(n:any)=>n.props['aria-label']==='批量消息内容').props.onChange({target:{value:'check'}});tree=ui.render();const input=ui.find(tree,(n:any)=>n.props['aria-label']==='批量消息内容');
  input.props.onKeyDown({key:'Enter',isComposing:true});assert.equal(ui.nodes(ui.render()).filter(n=>n.type==='AgentSender').length,0);
  input.props.onKeyDown({key:'Enter',nativeEvent:{isComposing:true}});assert.equal(ui.nodes(ui.render()).filter(n=>n.type==='AgentSender').length,0);
  input.props.onKeyDown({key:'Enter',isComposing:false});input.props.onKeyDown({key:'Enter',isComposing:false});tree=ui.render();assert.equal(ui.nodes(tree).filter(n=>n.type==='AgentSender').length,1);
  assert.equal(ui.updates.filter(v=>Array.isArray(v)&&v[0]?.childId).length,1);
});
test('execution board stale send callbacks cannot change a new workspace',async()=>{
  const ui=await loaded();let tree=ui.render();ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();ui.find(tree,(n:any)=>n.props['aria-label']==='批量消息内容').props.onChange({target:{value:'check'}});tree=ui.render();ui.button(tree,'发送到所选会话').props.onClick();const sender=ui.find(ui.render(),(n:any)=>n.type==='AgentSender');
  const transitions=ui.updates.filter(v=>Array.isArray(v)&&v[0]?.childId).length;
  const switched=ui.render({workspace:'B',variant:'tab'},false);ui.button(switched,'发送中…').props.onClick();assert.equal(ui.updates.filter(v=>Array.isArray(v)&&v[0]?.childId).length,transitions);
  ui.render();sender.props.onReceipt('running',true,'OLD-RECEIPT');sender.props.onDone('running');assert(!ui.text(ui.render()).includes('OLD-RECEIPT'));
});
test('execution board keeps technical details collapsed, uses actual file counts and exposes filter semantics',async()=>{
  const ui=await loaded([{...agents[1],files_changed:['a.ts','b.ts'],files_changed_count:2}]);const tree=ui.render();assert(ui.nodes(tree).some(n=>n.type==='details'&&n.props.className==='dg-agents-summary'&&!n.props.open));assert.equal(ui.find(tree,(n:any)=>n.props['data-agents-filter']==='all').props['aria-pressed'],true);assert(ui.text(tree).includes('改动文件：2'));
});

test('execution board changes density and resets selected-only filtering',async()=>{
  const ui=await loaded();let tree=ui.render();ui.button(tree,'紧凑').props.onClick();tree=ui.render();assert.equal(tree.props['data-density'],'compact');
  ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();ui.button(tree,'仅看已选').props.onClick();tree=ui.render();assert.equal(ui.cards(tree).length,2);
  ui.button(tree,'清空选择').props.onClick();tree=ui.render();assert.equal(ui.cards(tree).length,4);assert.equal(ui.button(tree,'仅看已选').props['aria-pressed'],false);
});
test('execution board makes hidden selection scope explicit and can reset all filters',async()=>{
  const ui=await loaded();let tree=ui.render();ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();
  ui.find(tree,(n:any)=>n.props['aria-label']==='搜索执行任务').props.onChange({target:{value:'idle'}});tree=ui.render();assert(ui.text(tree).includes('1 个不在当前结果'));
  ui.button(tree,'重置筛选').props.onClick();tree=ui.render();assert.equal(ui.cards(tree).length,4);assert.equal(ui.nodes(tree).filter(n=>n.props.type==='checkbox'&&n.props.checked).length,2);
});
test('execution board discloses usage coverage and keeps missing secondary metrics in details',async()=>{
  const ui=await loaded();const tree=ui.render();assert(ui.text(tree).includes('用量可读 3 / 4'));assert(ui.text(tree).includes('已知 Token'));
  const card=ui.cards(tree).find(n=>n.props['data-agents-child-id']==='no-parent');const detail=ui.find(card,(n:any)=>n.type==='details');assert(ui.text(detail).includes('输出 token：—'));
  const direct=card.children.filter((n:any)=>n!==detail);assert(!direct.map(ui.text).join('').includes('输出 token：—'));
});
test('execution board shows historical changed and read files in details without claiming live activity',async()=>{
  const ui=await loaded([{...agents[1],files_changed:['src/app.ts'],files_read:['docs/spec.md']}]);const tree=ui.render();const detail=ui.find(tree,(n:any)=>n.type==='details'&&n.props.className==='dg-agents-detail');
  assert(ui.text(detail).includes('改动记录：src/app.ts'));assert(ui.text(detail).includes('读取记录：docs/spec.md'));assert(!ui.text(ui.cards(tree)[0]).includes('正在读写：'));
});
test('execution board composer precedes cards and preserves deduplicated receipts after clearing selection',async()=>{
  const ui=await loaded([agents[1]]);let tree=ui.render();ui.button(tree,'选择当前结果').props.onClick();tree=ui.render();
  const flat=ui.nodes(tree);assert(flat.findIndex(n=>n.props.className==='dg-agents-composer')<flat.findIndex(n=>n.props.className==='dg-agents-card'));
  ui.find(tree,(n:any)=>n.props['aria-label']==='批量消息内容').props.onChange({target:{value:'check'}});tree=ui.render();ui.button(tree,'发送到所选会话').props.onClick();tree=ui.render();const sender=ui.find(tree,(n:any)=>n.type==='AgentSender');
  sender.props.onReceipt('running',true,'排队成功');sender.props.onReceipt('running',true,'排队成功');sender.props.onDone('running');tree=ui.render();
  ui.button(tree,'清空选择').props.onClick();tree=ui.render();assert(ui.text(tree).includes('成功 1'));assert(ui.text(tree).includes('running：排队成功'));
  ui.button(tree,'关闭回执').props.onClick();assert(!ui.text(ui.render()).includes('排队成功'));
});

async function refreshUsage(ui:any, data:any[]) {
  ui.find(ui.render(),(n:any)=>n.props['aria-label']==='刷新执行任务').props.onClick({stopPropagation(){}});
  ui.requests.at(-1).resolve({ok:true,agents:data});await ui.settle();return ui.render();
}
test('execution board measures output intervals and labels total-only fallback separately',async(t)=>{
  t.mock.timers.enable({apis:['Date'],now:100000});
  const a={...agents[1],out_tokens:100,tokens:1000};const ui=await loaded([a,{...agents[1],child_id:'total',tokens:1000}]);
  assert(ui.text(ui.render()).includes('Token 速度：采样中'));t.mock.timers.tick(10000);
  const tree=await refreshUsage(ui,[{...a,out_tokens:350,tokens:2000},{...agents[1],child_id:'total',tokens:1500}]);
  assert(ui.text(tree).includes('输出速度：25.0 tok/s'));assert(ui.text(tree).includes('用量速度：50.0 tok/s'));
  assert(ui.find(tree,(n:any)=>n.props.className==='dg-agents-speed').props.title.includes('10.0 秒'));
});
test('execution board resets speed on counter decrease, attempt or model changes and source changes',async(t)=>{
  t.mock.timers.enable({apis:['Date'],now:100000});let a={...agents[1],out_tokens:100};const ui=await loaded([a]);
  for(const change of [{out_tokens:50},{attempt:2,out_tokens:300},{model:'new',out_tokens:600},{out_tokens:undefined,tokens:900}]) {
    t.mock.timers.tick(10000);a={...a,...change};const tree=await refreshUsage(ui,[a]);assert(ui.text(tree).includes('Token 速度：采样中'));assert(!ui.text(tree).includes('tok/s'));
  }
});
test('execution board never reports idle, missing, stale or invalid-window throughput',async(t)=>{
  t.mock.timers.enable({apis:['Date'],now:100000});let a={...agents[1],out_tokens:100};const ui=await loaded([a]);
  t.mock.timers.tick(10000);assert(ui.text(await refreshUsage(ui,[{...a,out_tokens:200}])).includes('10.0 tok/s'));
  t.mock.timers.tick(61000);assert(!ui.text(ui.render()).includes('tok/s'));
  assert(!ui.text(await refreshUsage(ui,[{...a,out_tokens:400}])).includes('tok/s'));
  t.mock.timers.tick(10000);assert(ui.text(await refreshUsage(ui,[{...a,live:'idle'}])).includes('已暂停'));
  t.mock.timers.tick(10000);assert(ui.text(await refreshUsage(ui,[{...a,out_tokens:500}])).includes('采样中'));
  t.mock.timers.tick(10000);assert(!ui.text(await refreshUsage(ui,[{...a,out_tokens:NaN,tokens:null}])).includes('tok/s'));
  t.mock.timers.tick(10000);assert(!ui.text(await refreshUsage(ui,[{...a,out_tokens:600}])).includes('tok/s'));
  assert(!ui.text(await refreshUsage(ui,[{...a,out_tokens:700}])).includes('tok/s'));
});
test('execution board clears speed after fetch failure and isolates workspace baselines',async(t)=>{
  t.mock.timers.enable({apis:['Date'],now:100000});const a={...agents[1],out_tokens:100};const ui=await loaded([a]);
  t.mock.timers.tick(10000);await refreshUsage(ui,[{...a,out_tokens:200}]);assert(ui.text(ui.render()).includes('tok/s'));
  ui.find(ui.render(),(n:any)=>n.props['aria-label']==='刷新执行任务').props.onClick({stopPropagation(){}});ui.requests.at(-1).reject(new Error('offline'));await ui.settle();assert(!ui.text(ui.render()).includes('tok/s'));
  t.mock.timers.tick(10000);assert(!ui.text(await refreshUsage(ui,[{...a,out_tokens:500}])).includes('tok/s'));
  ui.render({workspace:'B',variant:'tab'});ui.requests.at(-1).resolve({ok:true,agents:[{...a,out_tokens:800}]});await ui.settle();assert(!ui.text(ui.render()).includes('tok/s'));
  t.mock.timers.tick(10000);assert(ui.text(await refreshUsage(ui,[{...a,out_tokens:900}])).includes('10.0 tok/s'));
});
