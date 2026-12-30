import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isMainModule(moduleUrl) {
  const entryPath = process.argv[1];
  if (!entryPath) return false;

  try {
    return realpathSync.native(entryPath) === realpathSync.native(fileURLToPath(moduleUrl));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}
