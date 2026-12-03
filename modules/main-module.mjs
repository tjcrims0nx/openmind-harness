import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';

export function isMainModule(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  // Earlier Node 22 releases lack import.meta.main and resolve symlinks when loading ESM.
  if (!process.argv[1]) return false;
  const entry = resolve(process.argv[1]);
  if (meta.filename === entry) return true;
  try {
    return meta.filename === realpathSync(entry);
  } catch {
    return false;
  }
}
