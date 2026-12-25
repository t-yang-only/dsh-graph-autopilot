import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {init} from "../ops.ts";
import {readEvents} from "../events.ts";
import {readAutopilotState, writeAutopilotState, recordManagerWakeupFailure,
  managerWakeupSnapshot, managerWakeupDeadline, clearManagerWakeupSnapshot, recommendationScanDue} from "../autopilot.ts";

function root() { const p = mkdtempSync(join(tmpdir(), "graph-wakeup-tx-")); init(p); return p; }
const snapshot = (r: string, s: string, o: string | null) => managerWakeupSnapshot(readAutopilotState(r), s, o);

test("不同来源及主管隔离；环境失败跨主管共享，旧记录保持兼容", () => {
  const r = root();
  recordManagerWakeupFailure(r, "blocked", "owner-A", "session old not found", 1000, "owner");
  recordManagerWakeupFailure(r, "blocked", "owner-B", "session other already owned", 1000, "owner");
  recordManagerWakeupFailure(r, "recommendation-scan", "owner-A", "HTTP 429", 1000);
  assert.equal(managerWakeupDeadline(snapshot(r,"blocked","owner-A"))?.error, "session old not found");
  assert.equal(managerWakeupDeadline(snapshot(r,"blocked","owner-B"))?.error, "session other already owned");
  assert.equal(managerWakeupDeadline(snapshot(r,"blocked","owner-C")), undefined);
  assert.equal(managerWakeupDeadline(snapshot(r,"recommendation-scan","owner-B"))?.error, "HTTP 429");
  recordManagerWakeupFailure(r, "access", "owner-A", "access-policy refused", 1000);
  assert.equal(managerWakeupDeadline(snapshot(r,"access","owner-B"))?.error, "access-policy refused");
  writeAutopilotState(r, { managerWakeupBackoff: { legacy: {attempts: 1,retryAt:new Date(9000).toISOString(),error:"unknown"} } });
  assert.equal(managerWakeupDeadline(snapshot(r,"legacy","owner-B"))?.error, "unknown");
});

test("旧清理快照不能删除更新后的同来源记录，也不能删除其他来源", () => {
  const r = root();
  recordManagerWakeupFailure(r, "blocked", "A", "HTTP 429", 1000);
  const old = snapshot(r, "blocked", "A");
  recordManagerWakeupFailure(r, "blocked", "A", "HTTP 429", 1000);
  recordManagerWakeupFailure(r, "scan", "A", "HTTP 429", 1000);
  assert.equal(clearManagerWakeupSnapshot(r, old), 0);
  assert.equal(managerWakeupDeadline(snapshot(r,"blocked","A"))?.attempts, 2);
  assert.equal(clearManagerWakeupSnapshot(r, snapshot(r,"blocked","A")), 1);
  assert.equal(managerWakeupDeadline(snapshot(r,"scan","A"))?.attempts, 1);
});

test("锁内回收过期旧主管记录，保留当前主管、未过期及环境记录", () => {
  const r = root(); const now = Date.now();
  const entry = (retryAt: number) => ({attempts: 1, retryAt: new Date(retryAt).toISOString(), error: "x"});
  const old = `owner:${JSON.stringify(["scan", "old"])}`;
  const fresh = `owner:${JSON.stringify(["scan", "fresh"])}`;
  const current = `owner:${JSON.stringify(["scan", "current"])}`;
  const invalid = "owner:invalid";
  writeAutopilotState(r, {managerWakeupBackoff: {
    [old]: entry(now-1), [fresh]: entry(now+10000), [current]: entry(now-1),
    [invalid]: entry(now-1), shared: entry(now+10000)
  }});
  recordManagerWakeupFailure(r,"new","current","HTTP 429",now);
  const state = readAutopilotState(r).managerWakeupBackoff!;
  assert.equal(state[old], undefined);
  for (const k of [fresh,current,invalid,"shared"]) assert.ok(state[k], k);
});

test("未能证明主管身份的会话错误按工作区共享", () => {
  const r = root(); const now = Date.now();
  recordManagerWakeupFailure(r,"scan",null,"session old not found",now,"owner");
  assert.equal(managerWakeupDeadline(snapshot(r,"scan","new-owner"))?.error,"session old not found");
});

test("写入失败只记录意图，不报告已设置或已清除退避", () => {
  const r = root();
  writeAutopilotState(r, {});
  mkdirSync(join(r,`autopilot.json.last-good.tmp.${process.pid}`));
  assert.throws(() => recordManagerWakeupFailure(r,"blocked","A","HTTP 429"), /update failed/);
  assert.equal(managerWakeupDeadline(snapshot(r,"blocked","A")), undefined);
  const events = readEvents(r);
  assert.equal(events.filter(e => e.event === "autopilot.manager_wakeup_backoff_intent").length, 1);
  assert.equal(events.filter(e => e.event === "autopilot.manager_wakeup_backoff").length, 0);
});

test("推荐扫描遵循当前主管的会话错误及跨主管的环境错误", () => {
  const r = root(); const now = Date.now();
  writeAutopilotState(r, { steward: { enabled:true } });
  writeFileSync(join(r,"project.yaml"), "supervisor:\n  session: owner-A\n");
  recordManagerWakeupFailure(r,"recommendation-scan","owner-A","session old not found",now,"owner");
  assert.equal(recommendationScanDue(r, now), false);
  writeFileSync(join(r,"project.yaml"), "supervisor:\n  session: owner-B\n");
  assert.equal(recommendationScanDue(r, now), true);
  recordManagerWakeupFailure(r,"recommendation-scan","owner-A","HTTP 429",now);
  assert.equal(recommendationScanDue(r, now), false);
});

test("跨进程同时记录同来源时计数不丢失，其他来源同时保留", async () => {
  const r = root(); const worker = fileURLToPath(new URL("./wakeup-race-worker.mjs", import.meta.url));
  const jobs = Array.from({length: 8}, (_, i) => new Promise<void>((resolve, reject) => {
    const p = spawn(process.execPath, [worker, r, i < 6 ? "blocked" : "scan", "owner-A", "HTTP 429"], {windowsHide:true});
    let errors = ""; p.stderr.on("data", chunk => errors += chunk);
    p.on("error", reject); p.on("exit", code => code === 0 ? resolve() : reject(new Error(`worker ${code}: ${errors}`)));
  }));
  await Promise.all(jobs);
  assert.equal(managerWakeupDeadline(snapshot(r,"blocked","owner-A"))?.attempts, 6);
  assert.equal(managerWakeupDeadline(snapshot(r,"scan","owner-A"))?.attempts, 2);
});
