import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withTx } from "../transaction.ts";

const worker = fileURLToPath(new URL("./fixtures/transaction-recovery-worker.mjs", import.meta.url));
function unusedPid(): number {
  for (let pid = 999999; pid < 1009999; pid++) {
    try { process.kill(pid, 0); } catch (error: any) { if (error.code === "ESRCH") return pid; }
  }
  throw new Error("could not find unused fixture pid");
}
function start(root: string, mode: string, name: string, stale: number) {
  const child = spawn(process.execPath, [worker, root, mode, name, String(stale)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "", errors = "";
  child.stdout.on("data", (data) => { output += String(data); });
  child.stderr.on("data", (data) => { errors += String(data); });
  const done = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  return { child, done, output: () => output, errors: () => errors };
}
async function waitFor(path: string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (!existsSync(path) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(existsSync(path), `worker did not reach ${path}`);
}

test("dead owner recovery serializes contending processes", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "graph-stale-lock-"));
  const dead = unusedPid();
  writeFileSync(join(root, ".lock.race"), String(dead));
  writeFileSync(join(root, "counter"), "0");
  const children = Array.from({ length: 8 }, (_, i) => start(root, "race", String(i), dead));
  try {
    await Promise.all(children.map((_, i) => waitFor(join(root, `ready-${i}`))));
    writeFileSync(join(root, "continue"), "go");
    assert.deepEqual(await Promise.all(children.map((item) => item.done)), Array(8).fill(0), children.map((item) => item.errors()).join("\n"));
    const values = children.map((item) => JSON.parse(item.output()).value);
    assert.equal(new Set(values).size, 8);
    assert.equal(readFileSync(join(root, "counter"), "utf8"), "8");
  } finally {
    for (const item of children) if (item.child.exitCode === null && item.child.signalCode === null) item.child.kill();
    await Promise.allSettled(children.map((item) => item.done));
    rmSync(root, { recursive: true, force: true });
  }
});

test("a killed reclaimer releases its gate so recovery can continue", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "graph-reclaimer-crash-"));
  const dead = unusedPid();
  writeFileSync(join(root, ".lock.race"), String(dead));
  const holder = start(root, "hold-recovery", "holder", dead);
  const children = [holder];
  try {
    await waitFor(join(root, "recovering"));
    const blocked = start(root, "probe", "blocked", dead); children.push(blocked);
    assert.equal(await blocked.done, 1, blocked.errors());
    assert.equal(readFileSync(join(root, ".lock.race"), "utf8"), String(dead));
    holder.child.kill("SIGKILL");
    await holder.done;
    const retry = start(root, "probe", "retry", dead); children.push(retry);
    assert.equal(await retry.done, 0, retry.errors());
    assert.equal(JSON.parse(retry.output()).value, "entered");
  } finally {
    for (const item of children) if (item.child.exitCode === null && item.child.signalCode === null) item.child.kill();
    await Promise.allSettled(children.map((item) => item.done));
    rmSync(root, { recursive: true, force: true });
  }
});

test("crashes immediately before and after publishing a lock remain recoverable", { timeout: 30000 }, async () => {
  for (const mode of ["hold-claim-before", "hold-claim-after"]) {
    const root = mkdtempSync(join(tmpdir(), "graph-claim-crash-"));
    const holder = start(root, mode, "holder", 0);
    const children = [holder];
    try {
      await waitFor(join(root, "claim-paused"));
      if (mode === "hold-claim-before") assert.equal(existsSync(join(root, ".lock.race")), false);
      else assert.equal(readFileSync(join(root, ".lock.race"), "utf8"), String(holder.child.pid));
      holder.child.kill("SIGKILL");
      await holder.done;
      const retry = start(root, "probe", "retry", 0); children.push(retry);
      assert.equal(await retry.done, 0, retry.errors());
      assert.equal(JSON.parse(retry.output()).value, "entered");
    } finally {
      for (const item of children) if (item.child.exitCode === null && item.child.signalCode === null) item.child.kill();
      await Promise.allSettled(children.map((item) => item.done));
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a corrupt recovery database is diagnosed without changing the lock", () => {
  const root = mkdtempSync(join(tmpdir(), "graph-recovery-corrupt-"));
  try {
    const dead = unusedPid();
    writeFileSync(join(root, ".lock.race"), String(dead));
    writeFileSync(join(root, ".graph-lock-recovery.sqlite"), "not a database");
    const result = withTx({ root, actor: "test" }, { lockName: "race", lockTimeoutMs: 500 }, () => ({ value: "unsafe", events: [] }));
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("expected a recovery failure");
    assert.match(result.error, /恢复锁数据库异常/);
    assert.equal(readFileSync(join(root, ".lock.race"), "utf8"), String(dead));
    assert.equal(readFileSync(join(root, ".graph-lock-recovery.sqlite"), "utf8"), "not a database");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
