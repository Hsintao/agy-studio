import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
export const REPO = fs.realpathSync.native(path.resolve(path.dirname(__filename), '..', '..'));

export function gitLsFiles(patterns = []) {
  const args = ['-C', REPO, 'ls-files', ...(Array.isArray(patterns) ? patterns : [patterns])];
  const out = execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function readSrc(rel) {
  return fs.readFileSync(path.join(REPO, rel), 'utf8');
}
