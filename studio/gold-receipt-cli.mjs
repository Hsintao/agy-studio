#!/usr/bin/env node
/**
 * AGY Studio — Gold Receipt CLI
 *
 * Subcommands:
 *   node studio/gold-receipt-cli.mjs verify-diff --dir <wt> --base <ref> [--readonly-tests a,b] [--baseline-fail]
 *   node studio/gold-receipt-cli.mjs scalpel-brief --input <json-path> [--include-conclusion]
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDirectEntryExecution } from '../core/daemon/env.mjs';
import {
  auditTestDiffAntiCheat,
  buildOpusScalpelBrief,
  computeTestManifest,
  evaluateGoldReceiptStatus,
  verifyTestManifest,
} from './daemon/gold-receipt.mjs';

function buildManifestFromGitBase(dir, baseRef, relPaths) {
  const entries = [];
  for (const rawRel of relPaths) {
    const relPath = String(rawRel || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!relPath || relPath.split('/').includes('..') || path.isAbsolute(relPath)) {
      return { ok: false, error: 'path_escapes_worktree' };
    }
    try {
      const buf = execFileSync('git', ['-C', dir, 'show', `${baseRef}:${relPath}`], {
        maxBuffer: 16 * 1024 * 1024,
      });
      entries.push({
        relPath,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        bytes: buf.length,
      });
    } catch {
      return { ok: false, error: `base_ref_missing:${relPath}` };
    }
  }
  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  const manifestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(entries.map((f) => [f.relPath, f.sha256, f.bytes])), 'utf8')
    .digest('hex');
  return { ok: true, manifestHash, files: entries };
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const hit = args.find((a) => typeof a === 'string' && a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

export function runGoldReceiptCli(argv = process.argv.slice(2)) {
  const [cmd = 'verify-diff', ...args] = argv;
  if (cmd === 'verify-diff') {
    const dir = path.resolve(getArg(args, '--dir') || '.');
    const baseRef = getArg(args, '--base') || 'main';
    const rawRo = getArg(args, '--readonly-tests');
    const manifestPath = getArg(args, '--manifest');
    const readOnlyTestPaths = rawRo
      ? rawRo.split(',').map((s) => s.trim()).filter(Boolean)
      : [];

    const diffText = execFileSync(
      'git',
      ['-C', dir, '-c', 'core.quotePath=false', 'diff', '--unified=3', '--no-color', baseRef],
      {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      }
    );

    let manifest;
    if (manifestPath) {
      try {
        manifest = JSON.parse(fs.readFileSync(path.resolve(dir, manifestPath), 'utf8'));
      } catch {
        manifest = { ok: false, error: 'invalid_manifest_file' };
      }
    } else if (readOnlyTestPaths.length > 0) {
      const fromBase = buildManifestFromGitBase(dir, baseRef, readOnlyTestPaths);
      manifest = fromBase.ok ? fromBase : computeTestManifest(dir, readOnlyTestPaths);
    } else {
      manifest = { ok: true, manifestHash: '', files: [] };
    }

    const manifestCheck =
      manifest && manifest.ok !== false && Array.isArray(manifest.files)
        ? verifyTestManifest(dir, manifest)
        : {
            ok: false,
            passed: false,
            violations: [{ code: manifest?.error || 'manifest_error', relPath: '', detail: manifest?.error || '' }],
          };
    const hasVerifiedReadOnlyFiles = manifestCheck.passed && Array.isArray(manifest?.files) && manifest.files.length > 0;
    const diffAntiCheat = auditTestDiffAntiCheat(diffText, { readOnlyTestPaths });
    const status = evaluateGoldReceiptStatus({
      baseReceipt: { verificationState: 'passed', editedAfterLastTest: false },
      manifestCheck,
      diffAntiCheat,
      baselineFailProof:
        hasVerifiedReadOnlyFiles && args.includes('--baseline-fail')
          ? { failedOnBaseline: true, passedOnCandidate: true }
          : null,
    });
    return {
      ok: true,
      cmd,
      dir,
      baseRef,
      manifestHash: manifest.manifestHash || '',
      manifestCheck,
      diffAntiCheat,
      status,
    };
  }

  if (cmd === 'scalpel-brief') {
    const inputPath = getArg(args, '--input');
    if (!inputPath || !fs.existsSync(inputPath)) {
      return { ok: false, error: 'missing_input_json' };
    }
    const payload = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
    const includeConclusion = args.includes('--include-conclusion');
    return buildOpusScalpelBrief(payload, { includeConclusion });
  }

  return { ok: false, error: `unknown_command:${cmd}` };
}

if (isDirectEntryExecution(import.meta.url)) {
  const res = runGoldReceiptCli(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  if (!res.ok || res.diffAntiCheat?.passed === false || res.manifestCheck?.passed === false) {
    process.exitCode = 1;
  }
}
