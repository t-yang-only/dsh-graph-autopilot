import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {init} from '../ops.ts';
import * as ap from '../autopilot.ts';
const recommendation={title:'验证模块边界',type:'task',description:'实际运行已存在模块并记录输出。',criteria:['真实命令成功'],reason:'目标相关',score:5};
function fixture(){const root=mkdtempSync(join(tmpdir(),'graph-rec-review-'));init(root);return root;}
test('主管回写才标记自动采纳资格，扫描不能沿用或伪造资格',()=>{
 const root=fixture();ap.applyManagerResult(root,{recommendations:[recommendation]},'test:manager');
 assert.equal((ap.readRecommendations(root)[0] as any).managerReviewed,true);
 ap.saveRecommendations(root,ap.readRecommendations(root),{actor:'system:scan'});
 assert.equal((ap.readRecommendations(root)[0] as any).managerReviewed,false);
});
test('自动采纳选择与当前目标一致的主管结果，目标改动后须重新筛选',()=>{
 const root=fixture();const select=(ap as any).selectStewardRecommendation;
 assert.equal(typeof select,'function');
 ap.saveRecommendations(root,[recommendation],{actor:'test'});assert.equal(select(root),0);
 ap.applyManagerResult(root,{recommendations:[recommendation]},'test:manager');assert.equal(select(root),1);
 ap.writeAutopilotState(root,{globalPrompt:'只进行安全性验证，不改变实现'},{actor:'test'});assert.equal(select(root),0);
 ap.applyManagerResult(root,{recommendations:[recommendation],globalPrompt:'按真实测试结果继续'},'test:manager');assert.equal(select(root),1);
 const before=ap.readRecommendations(root);ap.applyManagerResult(root,{recommendations:[]},'test:manager');assert.deepEqual(ap.readRecommendations(root),before);
});
test('同一批未审核推荐持久化退避，新推荐或用户方向变化立即重新审核',()=>{
 const root=fixture();const reserve=(ap as any).reserveRecommendationReview;
 assert.equal(typeof reserve,'function');
 const now=Date.parse('2026-10-28T00:00:00Z');const items=[recommendation];
 const first=reserve(root,items,now);assert.equal(first.allowed,true);assert.equal(first.attempts,1);
 assert.equal(reserve(root,items,now+60_000).allowed,false);
 assert.equal(reserve(root,items,now+299_999).allowed,false);
 const retry=reserve(root,items,now+300_000);assert.equal(retry.allowed,true);assert.equal(retry.attempts,2);
 assert.equal(reserve(root,items,now+300_001).allowed,false);
 assert.equal(reserve(root,[{...recommendation,title:'新的建议'}],now+300_002).allowed,true);
 ap.writeAutopilotState(root,{globalPrompt:'新的用户方向'},{actor:'human:test'});
 assert.equal(reserve(root,[{...recommendation,title:'新的建议'}],now+300_003).allowed,true);
 ap.writeAutopilotState(root,{steward:{lastScanAt:new Date(now+300_004).toISOString()}},{actor:'human:test'});
 assert.equal(reserve(root,[{...recommendation,title:'新的建议'}],now+300_004).allowed,true,'重新扫描后允许立即审核');
 assert.equal(reserve(fixture(),items,now+300_003).allowed,true,'不同工作区互不占用');
});
test('推荐审核退避有上限，机器时间回拨不会永久等待',()=>{
 const root=fixture();const reserve=(ap as any).reserveRecommendationReview;
 assert.equal(typeof reserve,'function');
 let now=Date.parse('2026-10-28T00:00:00Z');const items=[recommendation];
 let state=reserve(root,items,now);
 for(let n=0;n<5;n++){now=Date.parse(state.retryAt);state=reserve(root,items,now);assert.equal(state.allowed,true);}
 assert.ok(Date.parse(state.retryAt)-now<=30*60_000);
 assert.equal(reserve(root,items,now-60*60_000).allowed,true,'明显回拨时不能等待未来时间无限久');
});
test('推荐审核等待状态只反映当前建议和用户方向，退避到期后显示待审核',()=>{
 const root=fixture();const status=(ap as any).recommendationReviewStatus;
 assert.equal(typeof status,'function');
 const now=Date.parse('2026-10-28T00:00:00Z'),items=[recommendation];
 assert.equal(status(root,[],now),null);
 assert.deepEqual(status(root,items,now),{status:'due',count:1,attempts:0,lastAt:null,retryAt:null});
 const reservation=ap.reserveRecommendationReview(root,items,now);
 assert.deepEqual(status(root,items,now+1),{status:'waiting',count:1,attempts:1,lastAt:new Date(now).toISOString(),retryAt:reservation.retryAt});
 assert.equal(status(root,items,Date.parse(reservation.retryAt)).status,'due');
 assert.equal(status(root,[{...recommendation,title:'新建议'}],now+1).attempts,0);
 ap.writeAutopilotState(root,{globalPrompt:'新的用户方向'},{actor:'human:test'});
 assert.equal(status(root,items,now+1).status,'due');
 ap.applyManagerResult(root,{recommendations:items},'test:manager');
 assert.equal(status(root,ap.readRecommendations(root),now+1),null);
});
test('多个进程同时申请同一批推荐审核时，只允许一次唤醒',async()=>{
 const root=fixture();const moduleUrl=new URL('../autopilot.ts',import.meta.url).href;
 const script=`import {reserveRecommendationReview} from ${JSON.stringify(moduleUrl)};
 console.log(JSON.stringify(reserveRecommendationReview(process.argv[1],${JSON.stringify([recommendation])},1800000000000)));`;
 const run=()=>new Promise<any>((resolve,reject)=>{
  const child=spawn(process.execPath,['--input-type=module','-e',script,root],{windowsHide:true,env:process.env});
  let out='',err='';child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
  child.on('error',reject);child.on('close',code=>{if(code!==0)reject(new Error(err));else {try{resolve(JSON.parse(out));}catch(error){reject(error);}}});
 });
 const results=await Promise.all(Array.from({length:4},run));
 assert.equal(results.filter(r=>r.allowed).length,1);
 assert.equal(results.filter(r=>!r.allowed).length,3);
});
test('托管配置损坏时审核预留明确报错并保留原文件',()=>{
 const root=fixture();const file=join(root,'autopilot.json');const invalid='{bad json';
 writeFileSync(file,invalid,'utf8');
 assert.throws(()=>(ap as any).reserveRecommendationReview(root,[recommendation],Date.now()),/unreadable|reservation failed/);
 assert.equal(readFileSync(file,'utf8'),invalid);
});
test('推荐定时器先筛选、唤起主管，再按实际序号采纳',()=>{
 const source=readFileSync(process.env.GRAPH_HOST_SOURCE??new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 assert.match(source,/const recommendationPick = selectStewardRecommendation\(r, recs\)/);
 assert.match(source,/reason: "awaiting-manager-review"/);
 assert.match(source,/spawnManagedManager\("graph:rec-manager\(review\)"/);
 assert.match(source,/adoptRecommendations\(r, \[recommendationPick\]/);
});
test('主管提示词明确筛选回写与存量优先，序号跳过未筛选项目',()=>{
 const root=fixture();ap.applyManagerResult(root,{recommendations:[recommendation]},'test:manager');
 const reviewed=ap.readRecommendations(root)[0];
 assert.equal(ap.selectStewardRecommendation(root,[{...recommendation,managerReviewed:false},reviewed]),2);
 const prompt=ap.buildManagerPrompt(root,root);
 assert.match(prompt,/扫描建议必须先由主管筛选/);
 assert.match(prompt,/已有目标优先完成/);
 assert.match(prompt,/recommendations\[\]/);
});

test('全局托管的必要推荐审核不依赖定时主管开关',async()=>{
 const source=readFileSync(process.env.GRAPH_HOST_SOURCE??new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('                const recommendationPick = selectStewardRecommendation(r, recs);');
 const end=source.indexOf('                } else {\n                const lastAdopt =',start);
 assert.ok(start>0&&end>start);
 const calls:any[]=[],afterReview:string[]=[];
 const run=new Function('st','selectStewardRecommendation','reserveRecommendationReview','appendEvent','autopilotLog','spawnManagedManager','buildManagerPrompt',
  'afterReview',`return (async()=>{const ws='workspace',nowMs=1;for(const r of ['root']){const recs=[{}];${source.slice(start,end)}} afterReview.push('manager-timer');}})();`);
 const spawn=(...args:any[])=>{calls.push(args);return Promise.resolve({childId:'fixture'})};
 await run({managerEnabled:false},()=>0,()=>({allowed:true,attempts:1,retryAt:'later'}),()=>{},()=>{},spawn,()=>Promise.resolve('fixture prompt'),afterReview);
 assert.equal(calls.length,1);assert.equal(calls[0][4],'recommendation-review');
 await run({managerEnabled:false},()=>0,()=>({allowed:false}),()=>{},()=>{},spawn,()=>Promise.resolve('fixture prompt'),afterReview);
 assert.equal(calls.length,1,'退避期间定时器不应再唤起主管');
 assert.deepEqual(afterReview,['manager-timer','manager-timer'],'审核与冷却期间都要继续本工作区后续定时工作');
});

test('推荐等待不应跳过同一工作区的后续主管定时工作',()=>{
 const source=readFileSync(process.env.GRAPH_HOST_SOURCE??new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('                const recommendationPick = selectStewardRecommendation(r, recs);');
 const end=source.indexOf('          if (!st.managerEnabled) continue;',start);
 assert.ok(start>0&&end>start);
 assert.doesNotMatch(source.slice(start,end),/\bcontinue\s*;/,'推荐审核退避不得结束整个工作区轮次');
});
