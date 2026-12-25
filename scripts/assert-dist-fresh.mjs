import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const distRoot = join(repoRoot, 'dist');
const problems = [];

function mtime(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

function requireFresh(source, target) {
  const sourceTime = mtime(source);
  const targetTime = mtime(target);
  if (sourceTime === undefined) return;
  if (targetTime === undefined) {
    problems.push(`产物缺失：${target}（源 ${source}）`);
    return;
  }
  if (sourceTime > targetTime) {
    problems.push(`产物陈旧：${target} 早于源 ${source}`);
  }
}

for (const name of readdirSync(join(repoRoot, 'core'))) {
  if (name.endsWith('.ts')) {
    requireFresh(join(repoRoot, 'core', name), join(distRoot, 'core', name.replace(/\.ts$/, '.js')));
  }
}

const clientBundle = join(distRoot, 'lib', 'client.js');
for (const name of readdirSync(join(repoRoot, 'dsh-graph-host', 'lib', 'client'))) {
  if (name.endsWith('.js')) {
    requireFresh(join(repoRoot, 'dsh-graph-host', 'lib', 'client', name), clientBundle);
  }
}

for (const [source, target] of [
  ['dsh-graph-host/index.js', 'dist/index.js'],
  ['dsh-graph-host/lib/server-i18n.js', 'dist/lib/server-i18n.js'],
  ['dsh-graph-host/cordis.patch.yml', 'dist/cordis.patch.yml'],
  ['dsh-graph-host/package.json', 'dist/package.json'],
]) {
  const sourcePath = join(repoRoot, source);
  const targetPath = join(repoRoot, target);
  try {
    if (!readFileSync(sourcePath).equals(readFileSync(targetPath))) {
      problems.push(`内容不一致：${target} != ${source}`);
    }
  } catch {
    problems.push(`产物缺失或不可读：${target}（源 ${source}）`);
  }
}

try {
  const source = JSON.parse(readFileSync(join(repoRoot, 'dsh-graph-host', 'package.json'), 'utf8'));
  const built = JSON.parse(readFileSync(join(distRoot, 'package.json'), 'utf8'));
  if (source.version !== built.version) {
    problems.push(`版本漂移：dsh-graph-host/package.json=${source.version}，dist/package.json=${built.version}`);
  }
} catch {
  problems.push('无法读取源或 dist package.json');
}

if (problems.length) {
  console.error('dist 新鲜度检查失败：');
  for (const problem of problems) console.error(`- ${problem}`);
  console.error('请先在隔离 worktree 或私有副本运行 `bash scripts/build.sh`，再运行测试。');
  process.exit(1);
}

console.log('dist 新鲜度检查通过');
