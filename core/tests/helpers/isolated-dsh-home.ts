import { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Mock host tests may enable real recovery enrollment. Always give this test
// worker a private home, including when it is run directly from a DSH terminal.
const home = mkdtempSync(join(tmpdir(), 'graph-host-test-home-'));
process.env.DSH_HOME = home;
after(() => {
  rmSync(home, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
  // Do not restore an inherited desktop home: late test callbacks must remain
  // isolated until this worker exits, even after its temporary files are gone.
});
