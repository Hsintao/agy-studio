#!/usr/bin/env node
/**
 * Concurrent `node --check` sweep across all tracked source JS/MJS modules.
 */
import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectEntryExecution } from '../../core/daemon/env.mjs';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '..', '..');

function listSyntaxTargets(repoRoot = REPO_ROOT) {
  const out = execFileSync('git', ['-C', repoRoot, 'ls-files', '*.mjs', '*.js'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(
      (rel) =>
        rel &&
        !rel.startsWith('test/') &&
        !rel.startsWith('vendor/') &&
        !rel.startsWith('remote/pwa/dist/') &&
        rel !== 'user/custom.js'
    );
}

function checkSingleFile(absPath) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--check', absPath], { encoding: 'utf8', windowsHide: true }, (err, _stdout, stderr) => {
      if (!err) resolve({ ok: true });
      else resolve({ ok: false, error: (stderr || err.message || 'syntax error').trim() });
    });
  });
}

export async function runSyntaxCheck({ repoRoot = REPO_ROOT, concurrency = 8 } = {}) {
  const targets = listSyntaxTargets(repoRoot);
  const errors = [];
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, async () => {
    while (cursor < targets.length) {
      const idx = cursor++;
      const rel = targets[idx];
      const res = await checkSingleFile(path.join(repoRoot, rel));
      if (!res.ok) errors.push({ file: rel, error: res.error });
    }
  });
  await Promise.all(workers);

  if (errors.length > 0) {
    for (const e of errors) {
      console.error(`[check-syntax] FAIL ${e.file}:\n${e.error}`);
    }
    throw new Error(`Syntax check failed on ${errors.length} file(s)`);
  }
  return { ok: true, checked: targets.length };
}

if (isDirectEntryExecution(import.meta.url)) {
  const result = await runSyntaxCheck();
  console.log(JSON.stringify(result));
}
