import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { atomicWrite } from './transaction.ts';

const warnings = new Map<string, { file: string; source: string }>();
type Validate = (value: any) => boolean;
function parse(text: string, validate: Validate): any {
  const value = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!validate(value)) throw new Error('Invalid state structure');
  return value;
}
/** Reads never replace the damaged primary or fabricate an empty/default state. */
export function readRecoverableJson(root: string, name: string, validate: Validate): any {
  const file = join(root, name);
  try {
    const value = parse(readFileSync(file, 'utf8'), validate);
    warnings.delete(file);
    return value;
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    for (const suffix of ['.last-good', '.previous-good']) {
      try {
        const value = parse(readFileSync(file + suffix, 'utf8'), validate);
        warnings.set(file, { file: name, source: name + suffix });
        return value;
      } catch { /* Only a valid, schema-checked snapshot can recover the state. */ }
    }
    if (missing) throw error;
    throw new Error(`${name}: unreadable state; no valid recovery snapshot. Original file retained.`);
  }
}
/** Call within the existing state/outbox transaction. Both snapshots and primary are fsynced. */
export function writeRecoverableJson(root: string, name: string, value: any, validate: Validate): void {
  const file = join(root, name), content = JSON.stringify(value, null, 2) + '\n';
  parse(content, validate);
  if (existsSync(file)) {
    const previous = readFileSync(file, 'utf8');
    let valid = false;
    try { parse(previous, validate); valid = true; } catch { /* Preserve invalid bytes below. */ }
    if (valid) atomicWrite(file + '.previous-good', previous);
    else {
      const digest = createHash('sha256').update(previous).digest('hex').slice(0, 16);
      const quarantine = file + '.corrupt-' + digest;
      if (!existsSync(quarantine)) atomicWrite(quarantine, previous);
    }
  }
  atomicWrite(file + '.last-good', content);
  atomicWrite(file, content);
  warnings.delete(file);
}
export function stateRecoveryWarnings(root: string) {
  return [...warnings.entries()].filter(([file]) => file === join(root, 'autopilot.json') || file === join(root, 'autopilot-instructions.json')).map(([, warning]) => warning);
}
