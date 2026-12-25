import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,chmodSync,linkSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,delimiter} from 'node:path';
import {pathToFileURL} from 'node:url';
const {apply}=await import(process.env.DSH_ROOT_HOST_BASELINE ? pathToFileURL(process.env.DSH_ROOT_HOST_BASELINE).href : new URL('../../dist/index.js',import.meta.url).href);

test('real board and supervisor HTTP handlers keep host responsive during slow Git discovery',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'graph-root-http-'));const bin=join(dir,'bin');mkdirSync(bin);
 const oldPath=process.env.PATH;
 const oldNodeOptions=process.env.NODE_OPTIONS;
 const slow='Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,180)';
 if(process.platform==='win32'){
  // Direct execFile does not launch .cmd files. Use a real executable fixture
  // so the HTTP test still exercises slow Git rather than an ENOENT fallback.
  const executable=join(bin,'git.exe'),preload=join(dir,'slow-git.cjs');
  try{linkSync(process.execPath,executable)}catch{copyFileSync(process.execPath,executable)}
  writeFileSync(preload,`if(require('node:path').resolve(process.execPath)===${JSON.stringify(executable)}){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,450);const args=process.argv.slice(1);process.stdout.write(args.includes('--absolute-git-dir')?${JSON.stringify([dir,join(dir,'.git'),join(dir,'.git')].join('\n')+'\n')}:args[0]==='worktree'?${JSON.stringify('worktree '+dir+'\n')}:args.includes('--show-toplevel')?${JSON.stringify(dir+'\n')}:'true\\n');process.exit(0);}`);
  process.env.NODE_OPTIONS=(oldNodeOptions?oldNodeOptions+' ':'')+'--require '+JSON.stringify(preload.replaceAll('\\','/'));
 }else{
  const script=join(bin,'git');writeFileSync(script,`#!/bin/sh\n'${process.execPath}' -e '${slow}'\nif [ "$1" = worktree ]; then echo 'worktree ${dir}'; elif [ "$2" = --show-toplevel ]; then echo '${dir}'; else echo true; fi\n`);chmodSync(script,0o755);
 }
 process.env.PATH=bin+delimiter+(oldPath??'');
 const routes=new Map<string,any>();
 const server={register(route:any){routes.set(route.path,route.handler);return()=>routes.delete(route.path);}};
 const cleanup=apply({get:(name:string)=>name==='webServer'?server:undefined,effect:(fn:()=>unknown)=>fn(),tools:{register:()=>()=>{},get:()=>({})}} as any,{});
 let ticks=0;const timer=setInterval(()=>ticks++,10);
 const request=async(path:string)=>{
  let status=0,data:any;
  await routes.get(path)({method:'GET',url:path+'?workspace='+encodeURIComponent(dir)+'&lazy=1'},{writeHead(code:number){status=code;},end(value:string){data=JSON.parse(value);}});
  return{status,data};
 };
 try{
  const [board,supervisor]=await Promise.all([request('/api/dsh-graph'),request('/api/dsh-graph/supervisor-session')]);
  assert.equal(board.status,200,JSON.stringify(board.data));assert.equal(supervisor.status,200,JSON.stringify(supervisor.data));
  assert.ok(ticks>=20,'real HTTP root discovery blocked unrelated host work');
  assert.equal(supervisor.data.supervisorSession,null);
 }finally{clearInterval(timer);cleanup?.();if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;if(oldNodeOptions===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=oldNodeOptions;rmSync(dir,{recursive:true,force:true});}
});
