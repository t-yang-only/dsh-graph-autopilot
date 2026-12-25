/** Serve last file-derived projection immediately; refresh with bounded background work. */
export function createBackgroundProjection<T>(load:(key:string)=>Promise<T>,limit=1024,ttlMs=5000){
 const entries=new Map<string,{value:T|null;at:number;pending:boolean}>(),queue:string[]=[];let active=0,closed=false;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const pump=()=>{timer=undefined;while(!closed&&active<2&&queue.length){const key=queue.shift()!,entry=entries.get(key);if(!entry)continue;active++;Promise.resolve().then(()=>closed?null:load(key)).then(value=>{if(!closed)entry.value=value},()=>{}).finally(()=>{entry.pending=false;entry.at=Date.now();active--;schedule()})}};
 const schedule=()=>{if(!closed&&timer===undefined&&queue.length){timer=setTimeout(pump,0);timer.unref?.()}};
 const get=(key:string):T|null=>{
  if(closed)return null;
  let entry=entries.get(key);
  if(!entry){if(entries.size>=limit){const oldest=[...entries].find(([,e])=>!e.pending);if(oldest)entries.delete(oldest[0]);else return null}entry={value:null,at:0,pending:false};entries.set(key,entry)}
  if(!entry.pending&&(!entry.at||Date.now()-entry.at>=ttlMs)){entry.pending=true;queue.push(key);schedule()}
  return entry.value;
 };
 return Object.assign(get,{dispose(){closed=true;if(timer!==undefined)clearTimeout(timer);timer=undefined;queue.length=0;entries.clear()}});
}
