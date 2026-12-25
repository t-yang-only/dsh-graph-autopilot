import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, openSync, readSync, closeSync } from 'node:fs';
import * as zlib from 'node:zlib';
import { executionUsageHistory } from './execution-metrics.ts';

/** Runs only on the dedicated reader thread. Keeps one JSONL record, not the expanded log. */
export function scanSessionInsights(file: string) {
 let carry='',input: number|null=null,output: number|null=null,total: number|null=null,cache: number|null=null;
 const changed=new Set<string>(),read=new Set<string>(),usageLines:string[]=[];
 const line=(text:string)=>{
  if (!text.includes('"usage"')&&!text.includes('"tool/call"'))return;
  let raw:any;try{raw=JSON.parse(text)}catch{return}const e=raw?.event??raw;if(!e)return;
  const u=e.data?.usage??e.usage;
  if(u&&typeof u==='object'){
   if(Number.isFinite(u.inputTokens))input=u.inputTokens;
   if(Number.isFinite(u.outputTokens))output=(output??0)+u.outputTokens;
   if(Number.isFinite(u.totalTokens))total=Math.max(total??0,u.totalTokens);
   if(Number.isFinite(u.cacheReadTokens))cache=Math.max(cache??0,u.cacheReadTokens);
   if(e.type==='assistant/message')usageLines.push(JSON.stringify({seq:e.seq,type:e.type,time:e.time,data:{usage:u,message:{id:e.data?.message?.id}}}));
  }
  if(e.type!=='tool/call')return;
  const name=String(e.data?.name??'');if(!['write','edit','read','read_image'].includes(name))return;
  let args:any;try{args=typeof e.data.arguments==='string'?JSON.parse(e.data.arguments):e.data.arguments}catch{return}
  const path=args?.file_path??args?.path;if(typeof path!=='string'||!path.trim())return;
  (name==='write'||name==='edit'?changed:read).add(path.trim());
 };
 const consume=(text:string)=>{const parts=(carry+text).split('\n');carry=parts.pop()??'';for(const p of parts)line(p)};
 if(file.endsWith('.zstd')){
  const buffer=readFileSync(file),decoder=new TextDecoder();let offset=0;
  while(offset+4<=buffer.length&&buffer.readUInt32LE(offset)===4247762216){
   const start=offset;offset+=4;if(offset>=buffer.length)break;
   const descriptor=buffer[offset++];if(descriptor&24)break;
   const sizeFlag=descriptor>>>6,single=!!(descriptor&32),dict=descriptor&3;
   offset+=(single?0:1)+(dict===3?4:dict)+(sizeFlag===0?(single?1:0):1<<sizeFlag);
   let complete=false;
   while(offset+3<=buffer.length){const header=buffer.readUIntLE(offset,3);offset+=3;const type=(header>>>1)&3;if(type===3)break;offset+=type===1?1:header>>>3;if(header&1){complete=true;break}}
   if(descriptor&4)offset+=4;if(!complete||offset>buffer.length)break;
   consume(decoder.decode(zlib.zstdDecompressSync(buffer.subarray(start,offset)),{stream:true}));
  }
  consume(decoder.decode());
 }else{
  const fd=openSync(file,'r'),buffer=Buffer.alloc(65536),decoder=new TextDecoder();
  try{let n;while((n=readSync(fd,buffer))>0)consume(decoder.decode(buffer.subarray(0,n),{stream:true}));consume(decoder.decode())}finally{closeSync(fd)}
 }
 if(carry)line(carry);
 if(input==null&&output==null&&total==null&&!changed.size&&!read.size)return null;
 return {tokens:total,in_tokens:input,out_tokens:output,context_size:total,cache_read_tokens:cache,
  files_changed:[...changed],files_read:[...read],...executionUsageHistory(usageLines)};
}

type Insight = ReturnType<typeof scanSessionInsights>;
type ReadJob = {id:number;file:string;promise:Promise<Insight>;resolve:(value:Insight)=>void;reject:(error:Error)=>void};
/** Statistics are optional: a stalled log must not monopolize every board refresh. */
function createInsightReader(){
 let worker:Worker|undefined,sequence=0,active:ReadJob|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 let retiring:Promise<void>|undefined,closed=false;
 const waiting=new Map<string,ReadJob>(),queue:ReadJob[]=[];
 const clear=()=>{if(timer!==undefined)clearTimeout(timer);timer=undefined};
 const rejectQueued=(error:Error)=>{for(const job of queue.splice(0)){waiting.delete(job.file);job.reject(error)}};
 const retire=(current:Worker,error:Error)=>{
  if(worker!==current)return;
  worker=undefined;clear();
  if(active){const job=active;active=undefined;waiting.delete(job.file);job.reject(error)}
  // Await termination before replacing a reader; never accumulate stuck workers.
  retiring=Promise.resolve().then(()=>current.terminate()).then(()=>{},()=>{
   closed=true;rejectQueued(new Error('Session insight reader termination failed'));
  }).finally(()=>{retiring=undefined;pump()});
 };
 const pump=()=>{
  if(closed||retiring||active||!queue.length)return;
  const job=active=queue.shift()!;
  try{
   if(!worker){
    const current=worker=new Worker(new URL(import.meta.url),{workerData:{graphSessionInsights:true},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256}});
    current.on('message',message=>{
     if(worker!==current||!active||active.id!==message.id)return;
     const completed=active;active=undefined;clear();waiting.delete(completed.file);
     message.error?completed.reject(new Error(message.error)):completed.resolve(message.value);
     if(!queue.length)current.unref();pump();
    });
    current.on('error',error=>retire(current,error instanceof Error?error:new Error(String(error))));
    current.on('exit',code=>retire(current,new Error(`Session insight worker exited (${code})`)));
   }
   const current=worker;current.ref();
   // The deadline starts on dispatch, so queued files get their own full budget.
   timer=setTimeout(()=>retire(current,new Error('Session insight read timed out')),15000);
   current.postMessage({id:job.id,file:job.file});
  }catch(error){
   if(worker)retire(worker,error instanceof Error?error:new Error(String(error)));
   else{clear();active=undefined;waiting.delete(job.file);job.reject(error instanceof Error?error:new Error(String(error)));queueMicrotask(pump)}
  }
 };
 return {
  read(file:string):Promise<Insight>{
   if(closed)return Promise.reject(new Error('Session insight reader disposed'));
   const existing=waiting.get(file);if(existing)return existing.promise;
   if(waiting.size>=32)return Promise.reject(new Error('Session insight queue is full'));
   let resolve!:(value:Insight)=>void,reject!:(error:Error)=>void;
   const promise=new Promise<Insight>((yes,no)=>{resolve=yes;reject=no});
   const job={id:++sequence,file,promise,resolve,reject};waiting.set(file,job);queue.push(job);pump();return promise;
  },
  async close(){
   closed=true;clear();rejectQueued(new Error('Session insight reader disposed'));
   if(worker)retire(worker,new Error('Session insight reader disposed'));
   await retiring;
  }
 };
}
let reader:ReturnType<typeof createInsightReader>|undefined;
/** Offload CPU and synchronous I/O; never materializes or mutates a DSH session. */
export function readSessionInsights(file:string):Promise<Insight>{return(reader??=createInsightReader()).read(file)}
export async function disposeSessionInsights(){const previous=reader;reader=undefined;await previous?.close()}
if(!isMainThread&&workerData?.graphSessionInsights){
 parentPort!.on('message',({id,file})=>{try{parentPort!.postMessage({id,value:scanSessionInsights(file)})}catch(error){parentPort!.postMessage({id,error:String((error as Error).message)})}});
}
