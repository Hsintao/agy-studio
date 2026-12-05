#!/usr/bin/env node
/**
 * Release verification & GitHub Release publisher for `v*` tags.
 * Verifies tag == package.json version, packs macOS + Windows archives, checks SHA-256 & PWA assets,
 * extracts CHANGELOG release notes, and creates/updates the GitHub Release via `gh`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectEntryExecution } from '../../core/daemon/env.mjs';
import { extractChangelogNotes, packRelease } from '../../studio/pack-release.mjs';
import { listTarGzEntries } from '../../studio/tar-gz.mjs';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '..', '..');

function listZipEntries(archivePath) {
  if (process.platform === 'win32') {
    const zipExpr = archivePath.replace(/'/g, "''");
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [System.IO.Compression.ZipFile]::OpenRead('${zipExpr}'); try { $z.Entries | ForEach-Object { $_.FullName -replace '\\\\', '/' } } finally { $z.Dispose() }`,
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    return out.split(/\r?\n/).filter(Boolean);
  }
  try {
    const out = execFileSync('unzip', ['-Z1', archivePath], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter(Boolean);
  } catch {
    const out = execFileSync('tar', ['-tf', archivePath], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter(Boolean);
  }
}

export function verifyReleaseArchives({ distDir, version }) {
  const cleanVer = String(version || '').replace(/^v/i, '').trim();
  const assets = [
    path.join(distDir, `agy-studio-v${cleanVer}-macos.tar.gz`),
    path.join(distDir, `agy-studio-v${cleanVer}-macos.tar.gz.sha256`),
    path.join(distDir, `agy-studio-v${cleanVer}-windows.zip`),
    path.join(distDir, `agy-studio-v${cleanVer}-windows.zip.sha256`),
  ];
  for (const asset of assets) {
    if (!existsSync(asset)) {
      throw new Error(`Missing expected release asset: ${asset}`);
    }
  }

  for (const archivePath of [assets[0], assets[2]]) {
    const shaPath = `${archivePath}.sha256`;
    const shaLine = readFileSync(shaPath, 'utf8').trim();
    const expectedHash = shaLine.split(/\s+/)[0];
    const actualHash = crypto.createHash('sha256').update(readFileSync(archivePath)).digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error(`SHA-256 mismatch for ${path.basename(archivePath)}: expected ${expectedHash}, got ${actualHash}`);
    }
  }

  const macEntries = listTarGzEntries(assets[0]);
  if (!macEntries.some((e) => e.endsWith('remote/pwa/dist/app.js'))) {
    throw new Error('macOS release archive missing remote/pwa/dist/app.js');
  }
  const winEntries = listZipEntries(assets[2]);
  if (!winEntries.some((e) => e.endsWith('remote/pwa/dist/app.js'))) {
    throw new Error('Windows release archive missing remote/pwa/dist/app.js');
  }
  return assets;
}

function defaultRunGh(args, { allowFail = false } = {}) {
  const res = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true });
  if (res.error) throw res.error;
  if (!allowFail && res.status !== 0) {
    throw new Error(`gh ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return { status: res.status ?? 0, stdout: res.stdout || '', stderr: res.stderr || '' };
}

export function publishGitHubRelease({
  tag,
  distDir,
  changelogPath = path.join(REPO_ROOT, 'CHANGELOG.md'),
  runGh = defaultRunGh,
} = {}) {
  if (!tag || !String(tag).startsWith('v')) {
    throw new Error(`Expected v* release tag, got '${tag}'`);
  }
  const cleanVer = String(tag).slice(1);
  const assets = [
    path.join(distDir, `agy-studio-v${cleanVer}-macos.tar.gz`),
    path.join(distDir, `agy-studio-v${cleanVer}-macos.tar.gz.sha256`),
    path.join(distDir, `agy-studio-v${cleanVer}-windows.zip`),
    path.join(distDir, `agy-studio-v${cleanVer}-windows.zip.sha256`),
  ];

  const isPrerelease = tag.includes('-');
  const prereleaseFlags = isPrerelease ? ['--prerelease', '--latest=false'] : [];
  const viewRes = runGh(['release', 'view', tag], { allowFail: true });

  if (viewRes.status === 0) {
    if (isPrerelease) {
      runGh(['release', 'edit', tag, '--prerelease', '--latest=false']);
    }
    runGh(['release', 'upload', tag, ...assets, '--clobber']);
    return { action: 'updated', tag, isPrerelease, assets };
  }

  const changelogMd = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';
  const notes = extractChangelogNotes(changelogMd, tag);
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'agy-rel-notes-'));
  try {
    let notesArgs = ['--generate-notes'];
    if (notes) {
      const notesFile = path.join(tmpDir, 'release-notes.md');
      writeFileSync(notesFile, `${notes}\n`, 'utf8');
      notesArgs = ['--notes-file', notesFile];
    }
    runGh([
      'release',
      'create',
      tag,
      ...assets,
      '--title',
      `AGY Studio ${tag}`,
      ...notesArgs,
      ...prereleaseFlags,
    ]);
    return { action: 'created', tag, isPrerelease, hasNotes: Boolean(notes), assets };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseStableSemver(tag) {
  const m = String(tag || '').trim().match(/^v(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
  };
}

export function selectSupersededPatchReleases(currentTag, releases = []) {
  const cur = parseStableSemver(currentTag);
  if (!cur || cur.patch !== 0) return [];
  const candidates = [];
  const seen = new Set();
  for (const item of releases || []) {
    const tagName = typeof item === 'string' ? item : String(item?.tagName || item?.tag_name || '').trim();
    if (!tagName || seen.has(tagName)) continue;
    if (typeof item === 'object' && item !== null && (item.isDraft || item.draft || item.isPrerelease || item.prerelease)) {
      continue;
    }
    const ver = parseStableSemver(tagName);
    if (!ver || ver.patch <= 0) continue;
    if (ver.major < cur.major || (ver.major === cur.major && ver.minor < cur.minor)) {
      seen.add(tagName);
      candidates.push({ tagName, ver });
    }
  }
  candidates.sort((a, b) => (
    b.ver.major - a.ver.major ||
    b.ver.minor - a.ver.minor ||
    b.ver.patch - a.ver.patch
  ));
  return candidates.map((c) => c.tagName);
}

export function pruneSupersededPatchReleases({
  tag,
  repo = '',
  dryRun = false,
  runGh = defaultRunGh,
} = {}) {
  const cur = parseStableSemver(tag);
  if (!cur || cur.patch !== 0) {
    return { skipped: true, reason: 'not_minor_release', pruned: [], failed: [] };
  }
  const repoArgs = repo ? ['-R', String(repo).trim()] : [];
  const listRes = runGh(
    ['release', 'list', ...repoArgs, '--limit', '200', '--json', 'tagName,isDraft,isPrerelease'],
    { allowFail: true }
  );
  if (listRes.status !== 0) {
    return {
      skipped: false,
      dryRun,
      pruned: [],
      failed: [{ tag: '*', error: listRes.stderr || listRes.stdout || `gh release list exited ${listRes.status}` }],
    };
  }
  let releases = [];
  try {
    releases = JSON.parse(listRes.stdout || '[]');
  } catch (err) {
    return {
      skipped: false,
      dryRun,
      pruned: [],
      failed: [{ tag: '*', error: `Invalid release list JSON: ${err?.message || err}` }],
    };
  }
  const targets = selectSupersededPatchReleases(tag, releases);
  if (dryRun) {
    return { skipped: false, dryRun: true, wouldPrune: targets, pruned: [], failed: [] };
  }
  const pruned = [];
  const failed = [];
  for (const oldTag of targets) {
    const delRes = runGh(['release', 'delete', oldTag, '--yes', ...repoArgs], { allowFail: true });
    if (delRes.status === 0) {
      pruned.push(oldTag);
    } else {
      failed.push({ tag: oldTag, error: delRes.stderr || delRes.stdout || `gh release delete exited ${delRes.status}` });
    }
  }
  return { skipped: false, dryRun: false, pruned, failed };
}

export async function runRelease({
  tag = process.env.GITHUB_REF_NAME || '',
  repo = '',
  repoRoot = REPO_ROOT,
  distDir = path.join(REPO_ROOT, 'dist'),
  dryRun = false,
  runGh = defaultRunGh,
} = {}) {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const pkgVer = String(pkg.version || '').trim();
  const cleanTagVer = String(tag || '').replace(/^v/, '').trim();
  if (!tag || cleanTagVer !== pkgVer) {
    throw new Error(`Tag '${tag}' does not match package.json version '${pkgVer}'.`);
  }

  mkdirSync(distDir, { recursive: true });
  await packRelease({ outDir: distDir, versionOverride: cleanTagVer, platform: 'all' });
  const assets = verifyReleaseArchives({ distDir, version: cleanTagVer });
  if (dryRun) {
    return { ok: true, dryRun: true, tag, assets };
  }
  const published = publishGitHubRelease({
    tag,
    distDir,
    changelogPath: path.join(repoRoot, 'CHANGELOG.md'),
    runGh,
  });
  const prune = pruneSupersededPatchReleases({ tag, repo, dryRun: false, runGh });
  return { ok: true, ...published, prune };
}

if (isDirectEntryExecution(import.meta.url)) {
  const args = process.argv.slice(2);
  let tag = process.env.GITHUB_REF_NAME || '';
  let repo = '';
  let dryRun = false;
  let pruneOnly = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--tag' && args[i + 1]) tag = args[++i];
    else if (args[i] === '--repo' && args[i + 1]) repo = args[++i];
    else if (args[i] === '--dry-run') dryRun = true;
    else if (args[i] === '--prune-only') pruneOnly = true;
  }
  const result = pruneOnly
    ? pruneSupersededPatchReleases({ tag, repo, dryRun })
    : await runRelease({ tag, repo, dryRun });
  console.log(JSON.stringify(result));
}
