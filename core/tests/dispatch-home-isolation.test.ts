import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("direct dispatch tests never enroll workspaces in the caller's DSH_HOME", () => {
  const decoy = mkdtempSync(join(tmpdir(), "dsh-graph-decoy-home-"));
  const registryDir = join(decoy, "graph-recovery");
  const registry = join(registryDir, "workspaces.json");
  const original = '{"schema":1,"roots":[]}\n';
  try {
    mkdirSync(registryDir);
    writeFileSync(registry, original);
    const target = fileURLToPath(new URL("./dispatch-execution-service.test.ts", import.meta.url));
    const env = { ...process.env, DSH_HOME: decoy };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, [
      "--test",
      "--test-name-pattern=scheduler: start-to-start dispatch tells",
      target,
    ], {
      env,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /pass 1\b/, "the enrollment scenario must actually execute");
    assert.equal(readFileSync(registry, "utf8"), original);
  } finally {
    rmSync(decoy, { recursive: true, force: true });
  }
});
