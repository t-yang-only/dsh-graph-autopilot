import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';

/** File-derived values only: no live agent or permission state is cached. */
export function createFileResultCache<T>(limit = 128) {
  const entries = new Map<string, { version: string; value: Promise<T> }>();
  const versionOf = async (file: string) => {
    const s = await stat(file);
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  };
  return async (file: string, load: () => Promise<T>): Promise<T> => {
    const key = resolve(file), version = await versionOf(key);
    const old = entries.get(key);
    if (old?.version === version) {
      entries.delete(key); entries.set(key, old);
      return old.value;
    }
    const entry = { version, value: Promise.resolve().then(load) };
    entries.set(key, entry);
    while (entries.size > limit) entries.delete(entries.keys().next().value!);
    try {
      const value = await entry.value;
      // A writer may have appended while the async reader was working.
      if (await versionOf(key) !== version && entries.get(key) === entry) entries.delete(key);
      return value;
    } catch (error) {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    }
  };
}
