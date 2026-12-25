import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as zlib from 'node:zlib';
import { promisify } from 'node:util';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileResultCache } from '../file-result-cache.ts';
import { executionUsageHistory } from '../execution-metrics.ts';
import { readSessionInsights } from '../session-insight-reader.ts';

test('session usage resolves graph roots through their workspace without scanning unrelated workspaces',async()=>{
 const source=fs.readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const part=source.slice(source.indexOf('  const SESSION_DIR_SLUG ='),source.indexOf('  // [v0.28] 问题 19'));
 const home=fs.mkdtempSync(join(tmpdir(),'graph-session-path-'));
 const dir=join(home,'.dsh','sessions','--D-Test--','child');fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(join(dir,'session.v4.jsonl.zstd'),'fixture');let scans=0,reads=0;
 const load=new Function('nodeZlibMod','resolveUserHome','join','existsSync','readdirSync','createFileResultCache','readSessionInsights',part+';return readSessionUsage;')(
  zlib,()=>home,join,fs.existsSync,(...args:any[])=>{scans++;return (fs.readdirSync as any)(...args)},createFileResultCache,async()=>{reads++;return {tokens:17}});
 try{
  for(const root of ['D:/Test/.dsh-graph','D:\\Test\\.dsh-graph\\','D:/Test/.dsh-graph/','D:/Test']){
   assert.equal((await load(root,'child')).tokens,17);
  }
  assert.equal(scans,0,'normal graph roots must not enumerate all session workspaces');
  assert.equal(reads,1);
 }finally{fs.rmSync(home,{recursive:true,force:true})}
});

test('execution board agent polling coalesces slow requests and pauses while hidden', () => {
 const source = fs.readFileSync(new URL('../../dsh-graph-host/lib/client/autopilot.js', import.meta.url), 'utf8');
 assert.match(source, /agentPollInFlightRef\s*=\s*React\.useMemo\([\s\S]*?\[requestScope\]\)/);
 assert.match(source, /agentPollQueuedRef\s*=\s*React\.useMemo\([\s\S]*?\[requestScope\]\)/);
 assert.match(source, /document\.visibilityState\s*===\s*"hidden"/);
 assert.match(source, /finally\(\(\)\s*=>\s*\{[\s\S]*agentPollInFlightRef\.current\s*=\s*false/);
});

test('host agents endpoint shares a short-lived workspace snapshot across panels', () => {
 const source = fs.readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
 assert.match(source, /attemptAgentsResponseCache\s*=\s*new Map\(\)/);
 assert.match(source, /AGENTS_RESPONSE_TTL_MS\s*=\s*1500/);
 assert.match(source, /collectAttemptAgentsCached\s*=\s*\(root\)/);
 assert.match(source, /collectAttemptAgentsCached\(r\)/);
});

test('file cache coalesces concurrent reads and invalidates on append, replacement and errors', async () => {
 const dir=fs.mkdtempSync(join(tmpdir(),'graph-read-cache-')),file=join(dir,'x');
 try {
  fs.writeFileSync(file,'a');const cached=createFileResultCache<string>(2);let reads=0;
  const load=async()=>{reads++;await yieldToHost();return readFile(file,'utf8')};
  assert.deepEqual(await Promise.all([cached(file,load),cached(file,load)]),['a','a']);assert.equal(reads,1);
  await cached(file,load);assert.equal(reads,1);
  fs.appendFileSync(file,'b');assert.equal(await cached(file,load),'ab');assert.equal(reads,2);
  fs.renameSync(file,file+'.old');fs.writeFileSync(file,'cd');assert.equal(await cached(file,load),'cd');assert.equal(reads,3);
  fs.appendFileSync(file,'x');await assert.rejects(cached(file,async()=>{throw Error('temporary')}));
  assert.equal(await cached(file,load),'cdx');
  fs.unlinkSync(file);await assert.rejects(cached(file,load));
 } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('file cache evicts entries and does not retain results when file changes during load', async()=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'graph-cache-lru-'));
 try {
  const cache=createFileResultCache<string>(1);const a=join(dir,'a'),b=join(dir,'b');fs.writeFileSync(a,'a');fs.writeFileSync(b,'b');let n=0;
  const load=async()=>{n++;return readFile(a,'utf8')};await cache(a,load);await cache(b,()=>readFile(b,'utf8'));await cache(a,load);assert.equal(n,2);
  fs.appendFileSync(a,'1');await cache(a,async()=>{fs.appendFileSync(a,'2');return 'in-flight'});
  assert.equal(await cache(a,load),'a12');assert.equal(n,3);
 } finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('actual host session reader is asynchronous, reuses unchanged logs, rereads appended frames and plain JSONL',async()=>{
 const source=fs.readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const part=source.slice(source.indexOf('  const SESSION_DIR_SLUG ='),source.indexOf('  // [v0.28] 问题 19'));
 const home=fs.mkdtempSync(join(tmpdir(),'graph-session-read-'));const dir=join(home,'.dsh','sessions','--D-Test--','child');fs.mkdirSync(dir,{recursive:true});
 const file=join(dir,'session.v4.jsonl.zstd');let reads=0;
 const load=new Function('nodeZlibMod','resolveUserHome','join','existsSync','readdirSync','createFileResultCache','promisify','readFileAsync','yieldToHost','executionUsageHistory','readSessionInsights',part+';return readSessionUsage;')(zlib,()=>home,join,fs.existsSync,fs.readdirSync,createFileResultCache,promisify,async(...args:any[])=>{reads++;return (readFile as any)(...args)},yieldToHost,executionUsageHistory,async(file:string)=>{reads++;return readSessionInsights(file)});
 const event=(seq:number,tokens:number)=>JSON.stringify({seq,type:'assistant/message',time:'2026-10-21T08:00:00Z',data:{usage:{totalTokens:tokens,outputTokens:2},message:{id:'m'+seq}}})+'\n';
 try {
  fs.writeFileSync(file,zlib.zstdCompressSync(Buffer.from(event(1,100))));
  const [a,b]=await Promise.all([load('D:/Test','child'),load('D:/Test','child')]);assert.equal(a.usage_total,100);assert.deepEqual(a,b);assert.equal(reads,1);
  await load('D:/Test','child');assert.equal(reads,1);
  fs.appendFileSync(file,zlib.zstdCompressSync(Buffer.from(event(2,200))));assert.equal((await load('D:/Test','child')).usage_total,300);assert.equal(reads,2);
  fs.unlinkSync(file);fs.writeFileSync(join(dir,'session.v4.jsonl'),event(3,75));assert.equal((await load('D:/Test','child')).usage_total,75);
  assert.equal(await load('D:/Test','missing'),null);
 } finally {fs.rmSync(home,{recursive:true,force:true})}
});

test('worker streams many frames without blocking the caller and preserves UTF-8 split across frames',async()=>{
 const dir=fs.mkdtempSync(join(tmpdir(),'graph-worker-stream-')),file=join(dir,'session.zstd');
 try {
  const usage=Array.from({length:1000},(_,i)=>JSON.stringify({seq:i+1,type:'assistant/message',time:'2026-10-21T00:00:00Z',data:{message:{id:'m'+i},usage:{totalTokens:10,outputTokens:1}}})+'\n').join('');
  const tool=Buffer.from(JSON.stringify({type:'tool/call',data:{name:'edit',arguments:{file_path:'项目/说明.md'}}})+'\n');
  const split=tool.indexOf(Buffer.from('项'))+1;
  const frames=[...Array.from({length:1000},(_,i)=>zlib.zstdCompressSync(Buffer.from(usage.split('\n')[i]+'\n'))),zlib.zstdCompressSync(tool.subarray(0,split)),zlib.zstdCompressSync(tool.subarray(split))];
  fs.writeFileSync(file,Buffer.concat(frames));let ticks=0;const timer=setInterval(()=>ticks++,1);
  let result;try{result=await readSessionInsights(file)}finally{clearInterval(timer)}
  assert.equal(result?.usage_total,10000);assert.equal(result?.usage_samples,1000);assert.equal(result?.out_tokens,1000);assert.deepEqual(result?.files_changed,['项目/说明.md']);assert(ticks>0,'caller event loop must remain responsive');
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('a delayed file lookup cannot restart statistics after plugin disposal',async()=>{
 const source=fs.readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const part=source.slice(source.indexOf('  const SESSION_DIR_SLUG ='),source.indexOf('  // [v0.28] 问题 19'));
 let release!:()=>void,reads=0;const gate=new Promise<void>(resolve=>{release=resolve});
 const factory=new Function('resolveUserHome','join','existsSync','readdirSync','createFileResultCache','readSessionInsights',part+';return {read:readSessionUsage,close:()=>{sessionInsightClosed=true}};');
 const api=factory(()=>'/fixture',join,()=>true,()=>[],()=>async(_file:string,load:()=>Promise<unknown>)=>{await gate;return load()},async()=>{reads++;return {usage_total:1}});
 const pending=api.read('D:/Fixture','child');api.close();release();assert.equal(await pending,null);assert.equal(reads,0);
});
