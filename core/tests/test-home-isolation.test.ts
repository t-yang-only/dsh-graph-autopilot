import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const exec = promisify(execFile);

// Direct node --test is used during focused debugging as well as the safe
// suite runner. An inherited DSH_HOME must never become a mock host's home.
for (const file of ['guide-injection.test.ts', 'steward-routing-http.test.ts']) {
  test(`direct ${file} leaves the inherited recovery registry unchanged`, async () => {
    const decoy = mkdtempSync(join(tmpdir(), 'graph-inherited-home-'));
    try {
      const registryDir = join(decoy, 'graph-recovery');
      mkdirSync(registryDir);
      const registry = join(registryDir, 'workspaces.json');
      const original = '{"schema":1,"roots":[]}\n';
      writeFileSync(registry, original);
      const env = { ...process.env, DSH_HOME: decoy };
      // A nested test runner must not inherit the outer worker protocol.
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await exec(process.execPath, ['--test', '--test-reporter=tap', join(import.meta.dirname, file)], {
        env, windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      assert.match(stdout, /^# tests [1-9]\d*$/m, 'the child must execute the actual tests');
      assert.equal(readFileSync(registry, 'utf8'), original,
        'mock boards must use their own DSH_HOME even when a parent home is configured');
    } finally {
      rmSync(decoy, { recursive: true, force: true });
    }
  });
}
