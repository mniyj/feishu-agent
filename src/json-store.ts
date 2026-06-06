import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname } from 'path';

export function readJsonFile<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;

  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch (err) {
    const backupPath = `${path}.corrupt-${Date.now()}`;
    try {
      renameSync(path, backupPath);
      console.warn(`[store] Corrupt JSON moved to ${backupPath}`);
    } catch (backupErr) {
      console.warn(`[store] Failed to back up corrupt JSON ${path}:`, backupErr);
    }
    console.warn(`[store] Falling back to empty state for ${path}:`, err);
    return fallback;
  }
}

export function writeJsonFileAtomic<T>(path: string, data: T): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  renameSync(tmpPath, path);
}
