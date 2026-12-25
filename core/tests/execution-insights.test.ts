import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {executionUsageHistory} from '../execution-metrics.ts';
const source=readFileSync(new URL('../../dsh-graph-host/lib/client/execution-insights.js',import.meta.url),'utf8');
const derive=new Function(source.slice(0,source.indexOf('    function ExecutionInsights('))+';return executionInsightsData;')();
test('usage accumulates actual requests, deduplicates replay and never substitutes peak context',()=>{
 const event=(seq:number,n:unknown,time:unknown='2026-10-21T10:00:00+08:00')=>JSON.stringify({type:'assistant/message',seq,time,data:{usage:{totalTokens:n},message:{id:'m'+seq}}});
 const result=executionUsageHistory([event(1,120),event(2,250),event(1,120),'null','bad',event(3,-2),event(4,'900'),event(5,0),event(6,30,'invalid')]);
 assert.equal(result.usage_total,400);assert.equal(result.usage_samples,4);
 assert.equal(result.usage_daily.reduce((n,d)=>n+d.tokens,0),370);
 assert.equal(executionUsageHistory(['{}']).usage_total,null);
});
test('charts count each child once, preserve missing data, honor ranges and actual timestamps',()=>{
 const now='2026-10-21T12:00:00+08:00';
 const a={goal:'g-1',child_id:'c1',attempt:1,provider:'fixture-provider',model:'google',usage_total:1000,usage_daily:[{date:'2026-10-21',tokens:200},{date:'2026-09-01',tokens:800}],started_at:'2026-10-21T09:00:00+08:00',finished_at:'2026-10-21T10:00:00+08:00',live:'gone',result:'completed'};
 const b={goal:'g-2',child_id:'c2',attempt:1,tokens:999999,started_at:'2026-10-21T10:30:00+08:00',live:'running'};
 const links=[{from:'g-1',to:'g-2',kind:'end'}];
 const all=derive([a,a,b],links,now,'all');assert.equal(all.total,1000);assert.equal(all.known,1);assert.equal(all.sessions,2);
 assert.equal(all.rows.find((r:any)=>r.a.goal==='g-2').end,Date.parse(now));assert.equal(all.links.length,1);
 assert.equal(derive([a,b],links,now,'week').total,200);
 assert.equal(derive([{...b,live:'gone'}],[],now,'week').rows[0].end,null);
 assert.equal(derive([{...b,started_at:'invalid'}],[],now,'all').rows.length,0);
});
