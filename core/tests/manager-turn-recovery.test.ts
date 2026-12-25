import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractManagerPayload, isPromptReceiptAccepted, successfulManagerToolApply } from "../autopilot.ts";
import { createHash } from "node:crypto";

function harness(events: any[], corrections?: any[]) {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("    const managerTurnApplied = new Map();");
  const end = source.indexOf("    const autopilotActor", start);
  assert.ok(start >= 0 && end > start);
  const applied: any[] = [], logs: any[] = [];
  const state: any = { managerResultRecovery: null };
  const entry: any = { parentSessionId: "parent" };
  const registry = new Map([["child", entry]]); let gone = false;
  const ctx = { get: (name: string) => name === "subagents" ? (corrections ? { prompt: async (request: any) => { corrections.push(request); return { messageId: "test-receipt" }; } } : null) : ({ get: () => gone ? undefined : ({ session: { snapshotEvents: () => events } }) }) };
  const build = new Function("managerChildren", "ctx", "extractManagerPayload", "applyManagerResult", "applyManagerBlockedActions", "appendEvent", "managerChildIndex", "createHash", "isPromptReceiptAccepted", "successfulManagerToolApply", "readAutopilotState", "writeAutopilotState", source.slice(start, end) + "return flushManagerTurns;");
  const flush = build(new Map([["root", "child"]]), ctx, extractManagerPayload,
    (_root: string, payload: any) => { applied.push(payload); return {}; }, (_root: string, actions: any) => actions ?? [],
    (_root: string, event: any) => logs.push(event), registry, createHash, isPromptReceiptAccepted, successfulManagerToolApply,
    () => state, (_root: string, patch: any) => Object.assign(state, patch));
  const endStart=source.indexOf('      const mgrEntry = childId ? managerChildIndex.get(childId) : null;');
  const endStop=source.indexOf('      // g-374 F5',endStart);
  assert.ok(endStart>=0&&endStop>endStart);
  const finish=new Function('childId','info','ctx','managerChildIndex','managerChildren','createHash','extractManagerPayload','successfulManagerToolApply','recommendationReviewContext','applyManagerResult','applyManagerBlockedActions','recoverSemanticBlockedGoals','appendEvent',source.slice(endStart,endStop));
  const managerChildren = new Map([['root', 'child']]);
  return { flush: () => flush("root"), applied, logs, entry, end: (text:string) => {
    gone=true;finish('child',{stopReason:'completed',lastAssistantMessage:[{type:'text',text}]},ctx,registry,managerChildren,createHash,extractManagerPayload,successfulManagerToolApply,()=>null,()=>{applied.push('end-replay');return{}},()=>[],()=>[],(_root:string,event:any)=>logs.push(event));
  } };
}
const proposal = { type: "assistant/message", seq: 1, data: { turn: 1, message: { content: [{ type: "text", text: JSON.stringify({ links: [{ from: "g-001", to: "g-002", kind: "end" }] }) }] } } };
const end = { type: "turn/end", seq: 2, data: { turn: 1, reason: { kind: "completed" } } };

test("主管子代理失败必须释放工作区去重占位，下一轮才能自动唤起", () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  assert.match(source, /if \(managerChildren\.get\(mgrEntry\.root\) === childId\) managerChildren\.delete\(mgrEntry\.root\)/);
  assert.match(source, /if \(managerChildren\.get\(rootForReq\) === result\.childId\) managerChildren\.delete\(rootForReq\)/);
});

test("外部托管请求按工作区登记，并在强停、收尾和插件卸载时取消", () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  assert.match(source, /createAbortRegistry/);
  assert.match(source, /externalRequestAborts\.add\(rootForReq, ac\)/);
  assert.match(source, /abortExternalRequests\(root, "Graph force stop"\)/);
  assert.match(source, /abortExternalRequests\(root, "Graph graceful shutdown"\)/);
  assert.match(source, /for \(const workspaceRoot of apKnownRoots\) abortExternalRequests\(workspaceRoot, "Graph plugin unload"\)/);
});

test("失败结束回调只释放自己的主管占位，不误删后来启动的新主管", () => {
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf('      const mgrEntry = childId ? managerChildIndex.get(childId) : null;');
  const stop = source.indexOf('        try {', start);
  const finish = new Function('childId', 'info', 'managerChildIndex', 'managerChildren', 'appendEvent', source.slice(start, stop) + '\n}');
  for (const current of ['failed-child', 'replacement-child']) {
    const entries = new Map([['failed-child', { root: 'workspace' }]]);
    const children = new Map([['workspace', current]]);
    const logs: any[] = [];
    finish('failed-child', { stopReason: 'error' }, entries, children, (_root: string, event: any) => logs.push(event));
    assert.equal(entries.size, 0);
    assert.equal(children.get('workspace'), current === 'failed-child' ? undefined : current);
    assert.equal(logs[0].event, 'autopilot.manager_result_failed');
  }
});

test("存活主管：已完成回合落实一次，重复轮询不重放", () => {
  const h = harness([proposal, end]); h.flush(); h.flush();
  assert.equal(h.applied.length, 1);
  assert.equal(h.applied[0].links[0].to, "g-002");
  assert.equal(h.logs[0].event, "autopilot.manager_applied_from_turn");
  assert.ok(h.entry.appliedPayloadHash);
});
test("主管未完成或宿主拒绝：不从文本旁路回放", () => {
  const pending = harness([proposal]); pending.flush(); assert.equal(pending.applied.length, 0);
  const denied = harness([proposal, { type: "tool/result", seq: 2, data: { turn: 1, error: { code: "permission_denied" } } }, { ...end, seq: 3 }]);
  denied.flush(); denied.flush(); assert.equal(denied.applied.length, 0); assert.equal(denied.logs.length, 1);
  assert.equal(denied.logs[0].event, "autopilot.manager_turn_rejected");
});
test("实际工具已回写：完成回合不重复应用提案", () => {
  const h = harness([proposal, { type: "tool/call", seq: 2, data: { turn: 1, name: "autopilot_manager_apply" } }, { ...end, seq: 3 }]);
  h.flush(); assert.equal(h.applied.length, 0);
});

test("真实管理工具成功后普通文字总结不误报缺少JSON或重投主管", async () => {
  const corrections: any[] = [];
  const events: any[] = [
    {type:"tool/call",seq:1,data:{turn:1,step:1,name:"autopilot_manager_apply",callId:"apply-1"}},
    {type:"tool/result",seq:2,data:{turn:1,step:1,message:{toolCallId:"apply-1",isError:false}}},
    {type:"step/end",seq:3,data:{turn:1,step:1}},
    {...proposal,seq:4,data:{turn:1,step:2,message:{content:[{type:"text",text:"已安排任务并修正连线，继续推进。"}]}}},
    {type:"step/end",seq:5,data:{turn:1,step:2}},
    {...end,seq:6},
  ];
  const h=harness(events,corrections);h.flush();h.flush();await Promise.resolve();
  assert.equal(corrections.length,0);assert.equal(h.applied.length,0);
  assert.deepEqual(h.logs.map(e=>e.event),["autopilot.manager_applied_from_tool"]);
  assert.equal(h.entry.resultRetryCount,0);
});

test("管理工具结果必须匹配本回合callId，未完成或其它回合成功不冒充已执行", async () => {
  for(const result of [
    {type:"tool/result",seq:2,data:{turn:1,message:{toolCallId:"other",isError:false}}},
    {type:"tool/result",seq:2,data:{turn:0,message:{toolCallId:"apply-1",isError:false}}},
  ]){
    const corrections:any[]=[];
    const h=harness([
      {type:"tool/call",seq:1,data:{turn:1,name:"autopilot_manager_apply",callId:"apply-1"}},result,
      {...proposal,seq:3,data:{turn:1,message:{content:[{type:"text",text:"已完成安排"}]}}},{...end,seq:4},
    ],corrections);
    h.flush();await Promise.resolve();assert.equal(corrections.length,1);
    assert.equal(h.logs[0].event,"autopilot.manager_result_missing");
  }
});

test("真实宿主tool/result嵌套isError拒绝后不重放文本提案", () => {
  const corrections:any[]=[];
  const h=harness([proposal,{type:"tool/result",seq:2,data:{turn:1,message:{toolCallId:"denied",isError:true}}},{...end,seq:3}],corrections);
  h.flush();assert.equal(h.applied.length,0);assert.equal(corrections.length,0);
  assert.equal(h.logs[0].event,"autopilot.manager_turn_rejected");
});

test("跨步骤成功回执不重复回写JSON，前一步拒绝也不能被后一步文本绕过", () => {
  for(const isError of [false,true]){
    const h=harness([
      {type:"tool/call",seq:1,data:{turn:1,step:1,name:"autopilot_manager_apply",callId:"apply-1"}},
      {type:"tool/result",seq:2,data:{turn:1,step:1,message:{toolCallId:"apply-1",isError}}},
      {type:"step/end",seq:3,data:{turn:1,step:1}},
      {...proposal,seq:4,data:{...proposal.data,step:2}},
      {type:"step/end",seq:5,data:{turn:1,step:2}},{...end,seq:6},
    ]);
    h.flush();assert.equal(h.applied.length,0);
    if(isError)assert.ok(h.logs.every(e=>e.event==='autopilot.manager_turn_rejected'));
  }
});

test("宿主先移除主管再回调结束：已确认工具结果不再误报缺少结果", () => {
  const text='已完成连线安排，继续推进。';
  const h=harness([
    {type:'tool/call',seq:1,data:{turn:1,name:'autopilot_manager_apply',callId:'apply-1'}},
    {type:'tool/result',seq:2,data:{turn:1,message:{toolCallId:'apply-1',isError:false}}},
    {...proposal,seq:3,data:{turn:1,message:{content:[{type:'text',text}]}}},{...end,seq:4},
  ]);
  h.flush();h.end(text);assert.equal(h.applied.length,0);
  assert.deepEqual(h.logs.map(e=>e.event),['autopilot.manager_applied_from_tool']);
});

test("宿主移除主管后仍保留拒绝：结束回调不能从JSON旁路重放", () => {
  const text=proposal.data.message.content[0].text;
  const h=harness([proposal,{type:'tool/result',seq:2,data:{turn:1,message:{isError:true}}},{...end,seq:3}]);
  h.flush();h.end(text);assert.equal(h.applied.length,0);
  assert.deepEqual(h.logs.map(e=>e.event),['autopilot.manager_turn_rejected']);
});

test("主管只有模拟帮助工具文本：留下未交回决策诊断，不伪执行", () => {
  const invalid = { ...proposal, data: { turn: 1, message: { content: [{ type: "text", text: '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="graph_help"></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>' }] } } };
  const h = harness([invalid, end]); h.flush(); h.flush();
  assert.equal(h.applied.length, 0);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].event, "autopilot.manager_result_missing");
  assert.match(h.logs[0].details.error, /未交回有效管理结果/);
});


test("主管回复步骤结束后即可回写，后续提醒不拖住结果或重放", () => {
  const message = { ...proposal, data: { ...proposal.data, step: 1 } };
  const step = { type: "step/end", seq: 2, data: { turn: 1, step: 1 } };
  const events: any[] = [message, step, { type: "step/start", seq: 3, data: { turn: 1, step: 2 } }];
  const h = harness(events); h.flush(); h.flush();
  assert.equal(h.applied.length, 1);
  events.push({ ...end, seq: 4 }); h.flush();
  assert.equal(h.applied.length, 1, "回合结束不能重放已应用的步骤");
});

test("步骤内宿主拒绝和只有工具请求时，不应用文本提案", () => {
  const step = { type: "step/end", seq: 3, data: { turn: 1, step: 1 } };
  const denied = harness([proposal, { type: "tool/result", seq: 2, data: { turn: 1, error: { code: "permission_denied" } } }, step]);
  denied.flush(); assert.equal(denied.applied.length, 0);
  assert.equal(denied.logs[0].event, "autopilot.manager_turn_rejected");
  const calling = harness([proposal, { type: "tool/call", seq: 2, data: { turn: 1, name: "graph_help" } }, step]);
  calling.flush(); assert.equal(calling.applied.length, 0);
});


test("无效主管回复：复用同一child纠正，最多三次且不假应用", async () => {
  const events: any[] = []; const corrections: any[] = []; const h = harness(events, corrections);
  for (let turn = 1; turn <= 5; turn++) {
    events.push({ type: "assistant/message", seq: turn * 2, data: { turn, message: { content: [{ type: "text", text: "请负责人选一个方案" }] } } });
    events.push({ type: "turn/end", seq: turn * 2 + 1, data: { turn, reason: { kind: "completed" } } });
    h.flush(); h.flush(); await Promise.resolve();
  }
  assert.equal(corrections.length, 3); assert.equal(h.applied.length, 0);
  assert.ok(corrections.every(r => r.childSessionId === "child" && r.parentSessionId === "parent"));
  assert.match(corrections[0].content[0].text, /JSON/);
});


test("宿主拒绝不会触发纠正重投，主管去重不丢已应用hash与纠正预算", () => {
  const corrections: any[] = [];
  const h = harness([proposal, { type: "tool/result", seq: 2, data: { turn: 1, error: { code: "permission_denied" } } }, { ...end, seq: 3 }], corrections);
  h.flush(); assert.equal(corrections.length, 0); assert.equal(h.applied.length, 0);
  const source = readFileSync(new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("  const indexManagerChild ="); const stop = source.indexOf("\n  };", start) + 5;
  const registry = new Map([["child", { root: "root", appliedPayloadHash: "already-applied", resultRetryCount: 2 }]]);
  const index = new Function("managerChildIndex", "MANAGER_CHILD_INDEX_CAP", source.slice(start, stop) + "return indexManagerChild;")(registry, 128);
  index("child", { root: "root", source: "blocked", parentSessionId: "parent" });
  assert.equal(registry.get("child")?.appliedPayloadHash, "already-applied"); assert.equal(registry.get("child")?.resultRetryCount, 2);
});
