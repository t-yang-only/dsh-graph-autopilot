import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,appendFileSync,renameSync,unlinkSync,statSync,utimesSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as events from '../events.ts';

const snapshot:typeof events.readEvents=(events as any).readEventSnapshot??events.readEvents;
const clear=(root?:string)=>(events as any).clearEventSnapshots?.(root);
const record=(value:string)=>JSON.stringify({ts:'2026-10-23T00:00:00Z',actor:'test',event:'fixture',details:{value,nested:{items:[value]}}})+'\n';
async function fixture(run:(root:string,file:string)=>void){
 const root=mkdtempSync(join(tmpdir(),'graph-event-snapshot-')),file=join(root,'events.jsonl');
 try{writeFileSync(file,record('a'));await run(root,file)}finally{clear(root);rmSync(root,{recursive:true,force:true})}
}

test('unchanged event snapshots reuse parsed records while legacy reads remain independent and mutable',async()=>fixture((root)=>{
 const a=snapshot(root),b=snapshot(root);assert.equal(a,b,'unchanged log must not be parsed again');
 assert.throws(()=>{a[0].details.nested.items.push('poison')},TypeError);
 assert.throws(()=>{a.push(a[0])},TypeError);
 const legacy=events.readEvents(root);legacy[0].details.nested.items.push('allowed');legacy.reverse();
 assert.deepEqual(snapshot(root)[0].details.nested.items,['a']);
 assert.deepEqual(events.readEvents(root)[0].details.nested.items,['a']);
}));

test('local and external appends invalidate the snapshot without changing older snapshots',async()=>fixture((root,file)=>{
 const first=snapshot(root);appendFileSync(file,record('b'));
 const second=snapshot(root);assert.notEqual(first,second);assert.equal(first.length,1);assert.equal(second.length,2);
 events.appendEvent(root,{actor:'test',event:'local',details:{}});
 assert.equal(snapshot(root).length,3);
}));

test('same-size rewrites with restored mtime, replacement, truncation, deletion and recreation invalidate snapshots',async()=>fixture((root,file)=>{
 const initial=snapshot(root),st=statSync(file);
 writeFileSync(file,record('b'));utimesSync(file,st.atime,st.mtime);
 assert.equal(snapshot(root)[0].details.value,'b');assert.notEqual(snapshot(root),initial);
 const replacement=file+'.new';writeFileSync(replacement,record('c'));utimesSync(replacement,st.atime,st.mtime);renameSync(replacement,file);
 assert.equal(snapshot(root)[0].details.value,'c');
 writeFileSync(file,'');assert.deepEqual(snapshot(root),[]);
 unlinkSync(file);assert.deepEqual(snapshot(root),[]);
 writeFileSync(file,record('d'));assert.equal(snapshot(root)[0].details.value,'d');
}));

test('corrupt changes never serve the last good snapshot and retain exact line diagnostics',async()=>fixture((root,file)=>{
 snapshot(root);appendFileSync(file,'{broken}\n');assert.throws(()=>snapshot(root),/第 2 行不是合法 JSON/);
 writeFileSync(file,record('a')+JSON.stringify({event:'fixture',details:{}})+'\n');assert.throws(()=>snapshot(root),/第 2 行缺少 event\/actor/);
 writeFileSync(file,record('fixed'));assert.equal(snapshot(root)[0].details.value,'fixed');
}));

test('snapshot roots are isolated and least recently used roots are evicted',async()=>fixture((root)=>{
 clear();const roots=Array.from({length:5},(_,i)=>join(root,String(i)));
 for(const item of roots){mkdirSync(item);writeFileSync(join(item,'events.jsonl'),record(item))}
 const first=snapshot(roots[0]);for(const item of roots.slice(1))snapshot(item);
 assert.notEqual(snapshot(roots[0]),first,'cache must have a bounded root count');
 assert.equal(snapshot(roots[0])[0].details.value,roots[0]);clear();
}));

test('explicit cleanup releases cached snapshots and later reads rebuild them',async()=>fixture((root)=>{
 const first=snapshot(root);clear(root);assert.notEqual(snapshot(root),first);
 const second=snapshot(root);clear();assert.notEqual(snapshot(root),second);
}));

test('own appends parse only the new record and preserve immutable earlier snapshots',async(t)=>fixture((root)=>{
 const first=snapshot(root),parser=t.mock.method(JSON,'parse');
 const details={value:'local',nested:{items:['local']}};
 const result=events.appendEvent(root,{actor:'test',event:'local',details});
 const second=snapshot(root);
 assert.equal(parser.mock.callCount(),1,'已验证的本进程追加不应重新解析全部历史');
 result.details.nested.items.push('caller-change');
 assert.equal(first.length,1);assert.equal(second.length,2);
 assert.deepEqual(second[1].details.nested.items,['local']);
 assert.throws(()=>second[1].details.nested.items.push('poison'),TypeError);
}));

test('external rewrite followed by own append must retain the external change',async()=>fixture((root,file)=>{
 snapshot(root);writeFileSync(file,record('external'));
 events.appendEvent(root,{actor:'test',event:'local',details:{}});
 const next=snapshot(root);assert.equal(next.length,2);assert.equal(next[0].details.value,'external');
}));

test('own append cannot hide missing record boundaries or invalid appended identities',async()=>fixture((root,file)=>{
 writeFileSync(file,record('a').trimEnd());snapshot(root);
 events.appendEvent(root,{actor:'test',event:'local',details:{}});
 assert.throws(()=>snapshot(root),/不是合法 JSON/);
 writeFileSync(file,record('a'));snapshot(root);
 events.appendEvent(root,{actor:'',event:'local',details:{}});
 assert.throws(()=>snapshot(root),/缺少 event\/actor/);
}));

test('verified external appends parse only new records and reuse frozen prefix objects',async(t)=>fixture((root,file)=>{
 const first=snapshot(root),parser=t.mock.method(JSON,'parse');
 appendFileSync(file,record('中文尾部'));
 const second=snapshot(root);
 assert.equal(parser.mock.callCount(),1,'external append must not parse historical records again');
 assert.equal(second[0],first[0],'validated immutable prefix should be reused');
 assert.equal(second[1].details.value,'中文尾部');
 assert.throws(()=>second[1].details.nested.items.push('poison'),TypeError);
 events.appendEvent(root,{actor:'test',event:'local',details:{}});
 const local=snapshot(root);parser.mock.resetCalls();
 appendFileSync(file,record('another writer'));
 const third=snapshot(root);
 assert.equal(parser.mock.callCount(),1,'local append must update the validated prefix hash');
 assert.equal(third[2],local[2]);assert.equal(third.length,4);assert.equal(first.length,1);
}));

test('growth does not hide prefix edits, missing identities or corrupt historical records',async()=>fixture((root,file)=>{
 const initial=snapshot(root);
 writeFileSync(file,record('changed')+record('new'));
 const rewritten=snapshot(root);assert.notEqual(rewritten[0],initial[0]);assert.equal(rewritten[0].details.value,'changed');
 writeFileSync(file,'{broken}\n'+record('longer'.repeat(30)));
 assert.throws(()=>snapshot(root),/第 1 行不是合法 JSON/);
 writeFileSync(file,JSON.stringify({event:'fixture',details:{}})+'\n'+record('longest'.repeat(50)));
 assert.throws(()=>snapshot(root),/第 1 行缺少 event\/actor/);
}));

test('incremental parse errors retain physical line numbers including blank lines',async()=>fixture((root,file)=>{
 writeFileSync(file,'\n'+record('中文')+'\n');snapshot(root);
 appendFileSync(file,record('tail')+'\n{broken}\n');
 assert.throws(()=>snapshot(root),/第 6 行不是合法 JSON/);
}));
