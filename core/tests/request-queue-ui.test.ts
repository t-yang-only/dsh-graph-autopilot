import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import vm from 'node:vm';
const source=readFileSync(new URL('../../dsh-graph-host/lib/client/autopilot.js',import.meta.url),'utf8');
const status=vm.runInNewContext(source.split('>>>ESM-EXPORTS-START>>>')[0]+'\napApiQueueStatus');
test('API status explains admission, host response and external execution using measured durations',()=>{
 const result=status({active:3,limit:6,queued:2,startIntervalMs:3000,waitingResponse:1,longestResponseWaitMs:65000,oldestQueuedMs:42000,activeRequests:[
  {provider:'fixture-provider',model:'configured-model',phase:'waiting-response',ageMs:65000},
  {backend:'codex',model:'review-model',phase:'external',ageMs:80000},
  {provider:'fixture-provider',model:'configured-model',phase:'receiving',quietMs:2000},
 ]});
 assert.match(result.label,/排队 2.*待响应 1（65秒）/);assert.match(result.title,/最长排队 42 秒/);
 assert.match(result.title,/fixture-provider \/ configured-model：等待上游响应 65 秒/);assert.match(result.title,/codex \/ review-model：外部执行 80 秒/);
 assert.match(result.title,/距最近响应 2 秒/);assert.doesNotMatch(result.label,/tok\/s/);
});
test('legacy and idle queue status remains usable without inventing durations',()=>{
 const result=status({active:0,limit:6,queued:0});assert.equal(result.label,'API 0/6 · 排队 0');assert.equal(result.waiting,0);assert.doesNotMatch(result.label,/待响应/);
 assert.doesNotThrow(()=>status(null));assert.doesNotMatch(status({waitingResponse:1,longestResponseWaitMs:NaN}).label,/NaN/);
});
