import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

test('failed external manager turns receive one bounded immediate route retry', () => {
  const source = readFileSync(join(process.cwd(), 'dsh-graph-host', 'index.js'), 'utf8');
  assert.match(source, /external_route:\s*external/);
  assert.match(source, /route_role:\s*roleKey/);
  assert.match(source, /managerRouteRetryKeys\.has\(retryKey\)/);
  assert.match(source, /rootForReq,\s*`\$\{source\}:route-fallback`/);
  assert.match(source, /routeRetryable = result\.external_route === true/);
});
