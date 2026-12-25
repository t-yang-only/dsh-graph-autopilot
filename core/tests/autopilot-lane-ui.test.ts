import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.LANE_TEST_SOURCE || new URL('../../dsh-graph-host/lib/client/autopilot.js', import.meta.url), 'utf8')
  .replace(/>>>ESM-EXPORTS-START>>>[\s\S]*?<<<ESM-EXPORTS-END<<</g, '');

async function render(data: any, collection = 'trash') {
  const slots: any[] = [], effects: any[] = [], calls: any[] = [];
  let cursor = 0;
  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter(x => x != null && x !== false) });
  const React = {
    Fragment: 'fragment',
    useState(init: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (v: any) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(v: any) { const i = cursor++; return slots[i] ??= { current: v }; },
    useCallback(fn: any) { return fn; }, useMemo(fn: any) { return fn(); }, useEffect(fn: any) { effects.push(fn); },
  };
  const fetch = async (url: string, opts: any) => { calls.push({ url, body: JSON.parse(opts.body) }); return { ok: true, json: async () => data }; };
  const noop = () => {};
  const window = { addEventListener: noop, removeEventListener: noop, dispatchEvent: noop };
  const document = { visibilityState: 'visible', addEventListener: noop, removeEventListener: noop };
  const localStorage = { getItem: () => 'false', setItem: noop };
  const mod = new Function('h','React','ReactDOM','fetch','window','document','localStorage','setInterval','clearInterval','CustomEvent', source + '\nreturn {TrashLane,apTrashDragStart};')
    (h,React,{},fetch,window,document,localStorage,()=>0,noop,class {});
  mod.TrashLane({workspace:'fixture',collection});
  for (const effect of effects.splice(0)) effect();
  await new Promise(resolve => setImmediate(resolve));
  cursor=0;
  const tree = mod.TrashLane({workspace:'fixture',collection});
  const nodes: any[]=[];
  function visit(node: any) { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) return node.forEach(visit); nodes.push(node); node.children?.forEach(visit); }
  visit(tree);
  const text = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(text).join('');
  return {nodes,text,calls,mod};
}

test('trash API goals render in the recycle bin instead of the archive row',async()=>{
  const fixture={ok:true,goals:[{id:'g-006',title:'Backend task',from:'goals/archived/g-006'}],versions:[],stacks:[]};
  const {nodes,text}=await render(fixture);
  const recycle=nodes.find(n=>n.props.key==='trash-lane-body');
  const archive=nodes.find(n=>n.props.key==='archive-lane-body');
  assert(recycle);
  assert(text(recycle).includes('Backend task'),'task returned by the recycle-bin API belongs in that row');
  if(archive) assert(!text(archive).includes('Backend task'),'task must not be duplicated in the archive row');
});

test('archive row remains visible and never copies recycle-bin tasks',async()=>{
  const fixture={ok:true,goals:[{id:'trash-a',title:'Removed task'}],archiveGoals:[],versions:[],stacks:[]};
  const {nodes,text}=await render(fixture,'archive');
  const label=nodes.find(n=>n.props.key==='archive-lane-label');
  const body=nodes.find(n=>n.props.key==='archive-lane-body');
  assert(label && body,'an empty archive must retain its row');
  assert(text(label).includes('📥 归档'));
  assert(!text(body).includes('Removed task'));
});

test('archive delete sends a recoverable move request on its first click',async()=>{
  const {nodes,text,calls}=await render({ok:true,goals:[],archiveGoals:[{id:'saved-a',title:'Saved task'}],versions:[],stacks:[]},'archive');
  const button=nodes.find(n=>n.type==='button'&&text(n)==='🗑 删除');
  assert(button);assert.equal(button.props.title,'移入回收站，可恢复');
  button.props.onClick();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.at(-1).body,{workspace:'fixture',action:'move-goal-to-trash',goal:'saved-a'});
  assert(!calls.some(c=>c.body.action==='purge-goal'));
});

test('archive task can drop on an empty recycle-bin row without board drag state',async()=>{
  const {nodes,calls,mod}=await render({ok:true,goals:[],archiveGoals:[],versions:[],stacks:[]});
  mod.apTrashDragStart('goal','saved-a','archive','fixture');
  const body=nodes.find(n=>n.props.key==='trash-lane-body');
  let accepted=false;
  body.props.onDragOver({preventDefault(){accepted=true;},stopPropagation(){},dataTransfer:{}});
  assert(accepted);
  body.props.onDrop({preventDefault(){},stopPropagation(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.at(-1).body,{workspace:'fixture',action:'move-goal-to-trash',goal:'saved-a'});
  assert(!calls.some(c=>c.body.action==='purge-goal'||c.body.action==='stack'));
});

test('archive task drag from another workspace is ignored by recycle bin',async()=>{
  const {nodes,calls,mod}=await render({ok:true,goals:[],archiveGoals:[],versions:[],stacks:[]});
  mod.apTrashDragStart('goal','saved-a','archive','different-workspace');
  const body=nodes.find(n=>n.props.key==='trash-lane-body');
  body.props.onDrop({preventDefault(){throw Error('foreign workspace accepted');},stopPropagation(){}});
  assert(!calls.some(c=>c.body.action==='move-goal-to-trash'));
});

test('archive cards and batch restore use only the archive collection',async()=>{
  const fixture={ok:true,goals:[{id:'trash-a',title:'Removed task'}],archiveGoals:[{id:'archive-a',title:'Saved task'}],versions:[],stacks:[]};
  const {nodes,text,calls}=await render(fixture,'archive');
  const body=nodes.find(n=>n.props.key==='archive-lane-body');
  assert(body && text(body).includes('Saved task'));
  assert(!text(body).includes('Removed task'));
  nodes.find(n=>n.type==='button'&&text(n).includes('全部移回草稿')).props.onClick({stopPropagation(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.at(-1).body.goals,['archive-a']);
});

test('dragging a recycle-bin task cannot merge it into an archive stack',async()=>{
  const fixture={ok:true,goals:[{id:'trash-a',title:'Removed task'}],archiveGoals:[{id:'archive-a',title:'Saved task'}],versions:[],stacks:[]};
  const {nodes,calls,mod}=await render(fixture,'archive');
  mod.apTrashDragStart('goal','trash-a');
  const target=nodes.find(n=>n.props.draggable);
  assert(target);
  target.props.onDrop({preventDefault(){throw new Error('cross-collection drop accepted');},stopPropagation(){},dataTransfer:{}});
  assert(!calls.some(c=>c.body.action==='stack'));
});

test('legacy mixed stacks keep targets in their own rows without duplicate members',async()=>{
  const fixture={ok:true,goals:[{id:'goal-a',title:'Archived A',from:'v1'}],versions:[{dir:'dir-a',slug:'v1',name:'Removed V1'}],stacks:[{id:'mixed',name:'Mixed',items:[{kind:'goal',key:'goal-a'},{kind:'version',key:'dir-a'}]}]};
  const {nodes,text}=await render(fixture);
  assert.equal(nodes.filter(n=>n.type==='details').length,0);
  const draggable=nodes.filter(n=>n.props.draggable);
  assert.equal(draggable.length,2);
  assert.equal(draggable.filter(n=>text(n).includes('Archived A')).length,1);
  assert.equal(draggable.filter(n=>text(n).includes('Removed V1')).length,1);
});

test('all archived goals remain actionable when covered by a stack',async()=>{
  const fixture={ok:true,goals:[{id:'a',title:'A'},{id:'b',title:'B'}],versions:[],stacks:[{id:'goals',name:'Goals',items:[{kind:'goal',key:'a'},{kind:'goal',key:'b'}]}]};
  const {nodes,text,calls}=await render(fixture);
  const buttons=nodes.filter(n=>n.type==='button'&&text(n).includes('全部移回草稿'));
  assert.equal(buttons.length,1);
  buttons[0].props.onClick({stopPropagation(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.at(-1).body.action,'restore-all-draft');
  assert.equal(calls.at(-1).body.workspace,'fixture');
});

test('existing stacks are draggable and can absorb additional same-kind tasks',async()=>{
  const fixture={ok:true,goals:[{id:'a',title:'A'},{id:'b',title:'B'},{id:'c',title:'C'}],versions:[],stacks:[{id:'goals',name:'Goals',items:[{kind:'goal',key:'a'},{kind:'goal',key:'b'}]}]};
  const {nodes,calls,mod}=await render(fixture);
  const stack=nodes.find(n=>n.type==='details'&&n.props.draggable);
  assert(stack,'stack card must itself be draggable');
  mod.apTrashDragStart('goal','c');
  stack.props.onDrop({preventDefault(){},stopPropagation(){},dataTransfer:{}});
  await new Promise(resolve=>setImmediate(resolve));
  const request=calls.find(c=>c.body.action==='stack');
  assert(request,'dropping a task onto a stack must issue a merge request');
  assert.deepEqual(new Set(request.body.items.map((it:any)=>it.key)),new Set(['a','b','c']));
});

test('stack members combine title and id into one label without a duplicate id chip',async()=>{
  const fixture={ok:true,goals:[{id:'g-a',title:'清理 references 甲'},{id:'g-b',title:'清理 references 乙'}],versions:[],stacks:[{id:'goals',name:'Goals',items:[{kind:'goal',key:'g-a'},{kind:'goal',key:'g-b'}]}]};
  const {nodes,text}=await render(fixture);
  const stack=nodes.find(n=>n.type==='details'&&n.props.draggable);
  assert(stack,'stack card must render');
  const stackText=text(stack);
  assert(stackText.includes('清理 references 甲（g-a）'));
  assert(stackText.includes('清理 references 乙（g-b）'));
  assert.equal(stack.children.flat(Infinity).filter((child:any)=>child==='g-a'||child==='g-b').length,0,'member ids are not rendered as duplicate chips');
});

test('cross-kind drops cannot create another mixed stack',async()=>{
  const fixture={ok:true,goals:[{id:'a',title:'A'}],versions:[{dir:'v',slug:'v',name:'V'}],stacks:[]};
  const {nodes,text,calls,mod}=await render(fixture);
  const goal=nodes.find(n=>n.props.draggable&&text(n).includes('来源'));
  mod.apTrashDragStart('version','v');
  const event={preventDefault(){throw new Error('cross-kind drop accepted');},stopPropagation(){},dataTransfer:{}};
  goal.props.onDragOver(event);
  goal.props.onDrop(event);
  assert.equal(calls.filter(c=>c.body.action==='stack').length,0);
});

test('same-kind merges do not pull the other kind out of a legacy mixed stack',async()=>{
  const fixture={ok:true,goals:[{id:'a',title:'A'},{id:'b',title:'B'}],versions:[{dir:'v1',slug:'v1',name:'V1'},{dir:'v2',slug:'v2',name:'V2'}],stacks:[{id:'mixed',name:'Mixed',items:[{kind:'goal',key:'a'},{kind:'version',key:'v1'},{kind:'version',key:'v2'}]}]};
  const {nodes,text,calls,mod}=await render(fixture);
  const target=nodes.find(n=>n.props.draggable&&text(n).includes('来源')&&text(n).includes('a'));
  mod.apTrashDragStart('goal','b');
  target.props.onDrop({preventDefault(){},stopPropagation(){},dataTransfer:{}});
  await new Promise(resolve=>setImmediate(resolve));
  const stack=calls.find(c=>c.body.action==='stack');
  assert(stack);
  assert.deepEqual(stack.body.items.map((it:any)=>it.kind),['goal','goal']);
  assert.deepEqual(new Set(stack.body.items.map((it:any)=>it.key)),new Set(['a','b']));
});

test('托管控制区在收尾或停止后不把残留主管会话显示为在线', () => {
  assert.match(source, /const shutdownPhase = st\?\.scheduler\?\.shutdown\?\.phase \?\? null/);
  assert.match(source, /shutdownPhase === "draining"/);
  assert.match(source, /shutdownPhase === "forcing"/);
  assert.match(source, /shutdownPhase === "forced" \|\| shutdownPhase === "stopped"/);
  assert.match(source, /主管收尾中/);
  assert.match(source, /主管强停中/);
  assert.match(source, /主管已停止/);
});
