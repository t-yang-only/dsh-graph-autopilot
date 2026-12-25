import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
const repo = join(import.meta.dirname, '../..');
for (const mode of ['stale', 'pending', 'live', 'stale-late']) {
  test(`stale-runner recovery keeps independent intents (${mode})`, () => {
    execFileSync(process.execPath, [join(import.meta.dirname, 'fixtures/stale-runner-fixture.mjs'), join(repo, 'dist'), mode], {
      windowsHide: true, timeout: 25_000, encoding: 'utf8', stdio: 'pipe',
    });
  });
}