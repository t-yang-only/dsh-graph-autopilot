import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Host harnesses exercise real enrollment and timer recovery. They must never
// read the desktop user's registry, even when a developer runs tests locally.
const home = mkdtempSync(join(tmpdir(), 'dsh-graph-test-home-'));
const repoRoot = join(fileURLToPath(new URL('..', import.meta.url)));
const freshness = spawn(process.execPath, [join(repoRoot, 'scripts', 'assert-dist-fresh.mjs')], {
  stdio: 'inherit',
  cwd: repoRoot,
  env: { ...process.env },
});
freshness.on('error', error => { console.error(error); process.exitCode = 1; });
freshness.on('close', code => {
  if (code !== 0) {
    rmSync(home, { recursive: true, force: true });
    process.exitCode = code ?? 1;
    return;
  }
  const child = spawn(process.execPath, ['--test', ...(process.argv.slice(2).length ? process.argv.slice(2) : ['core/tests/*.test.ts'])], {
    cwd: repoRoot,
    stdio: 'inherit', env: { ...process.env, DSH_HOME: home },
  });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('close', childCode => {
    rmSync(home, { recursive: true, force: true });
    process.exitCode = childCode ?? 1;
  });
});
