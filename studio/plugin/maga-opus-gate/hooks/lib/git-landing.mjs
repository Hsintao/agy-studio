/**
 * Git Diff Inspection, Landing Command Detection (`git merge` / `git push` / `npm run deploy`),
 * and Worktree Root Attribution Helpers for `maga-opus-gate`.
 * Zero third-party dependencies (Node >= 22 built-ins only).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HIGH_RISK_PATH_RE =
  /(?:^|[\\/])(?:kernel|dom|cdp-[^\\/]+|daemon|prefs-bundle|build|cli|auth|security|migration|schema)\.(?:m?js|ts|sql)$|package\.json$|hooks\.json$/i;
const GIT_DEADLINE_MS = 3000;
const realpathNative = fs.realpathSync.native || fs.realpathSync;

export function normFsPathKey(p) {
  const s = String(p || '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

export function sha1Short(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 16);
}

export function realpathSafe(p) {
  if (!p) return '';
  try {
    return realpathNative(p);
  } catch {
    return path.resolve(p);
  }
}

export function resolveAbsPath(rawPath, cwd = '') {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  const candidate = path.isAbsolute(s) ? path.normalize(s) : path.resolve(cwd || process.cwd(), s);
  try {
    if (fs.existsSync(candidate)) return realpathNative(candidate);
  } catch {}
  let cur = path.dirname(candidate);
  const tail = [path.basename(candidate)];
  while (cur) {
    try {
      if (fs.existsSync(cur)) return path.join(realpathNative(cur), ...tail);
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  return candidate;
}

export function findGitRootSync(startPath) {
  if (!startPath) return '';
  let cur = path.resolve(startPath);
  try {
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) cur = path.dirname(cur);
    else if (!fs.existsSync(cur)) cur = path.dirname(cur);
  } catch {
    cur = path.dirname(cur);
  }
  for (let i = 0; i < 24 && cur; i++) {
    try {
      if (fs.existsSync(path.join(cur, '.git'))) return realpathSafe(cur);
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

function parsePorcelainZ(bufText) {
  const rels = [];
  const parts = String(bufText || '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const status = rec.slice(0, 2);
    const rel = rec.slice(3);
    if (rel) rels.push(rel);
    if ((status[0] === 'R' || status[0] === 'C') && i + 1 < parts.length) {
      i += 1;
    }
  }
  return rels;
}

function parseNumstatLines(text) {
  const byRel = new Map();
  let total = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line) continue;
    const cols = line.split('\t');
    if (cols.length < 3) continue;
    const a = parseInt(cols[0], 10);
    const d = parseInt(cols[1], 10);
    const sum = (Number.isFinite(a) ? a : 0) + (Number.isFinite(d) ? d : 0);
    total += sum;
    const rel = cols.slice(2).join('\t').trim();
    if (rel) byRel.set(rel, (byRel.get(rel) || 0) + sum);
  }
  return { byRel, total };
}

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=.*$/;
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--exec-path',
  '--config-env',
]);
const GIT_MERGE_VALUE_FLAGS = new Set([
  '-m',
  '--message',
  '-F',
  '--file',
  '-s',
  '--strategy',
  '-X',
  '--strategy-option',
  '--into-name',
  '--cleanup',
]);

function stripHeredocBodies(cmd) {
  const src = String(cmd || '');
  if (!src.includes('<<')) return src;
  const lines = src.split(/\r?\n/);
  const out = [];
  const pendingDelims = [];

  for (const line of lines) {
    if (pendingDelims.length > 0) {
      const cur = pendingDelims[0];
      const check = cur.stripTabs ? line.replace(/^\t+/, '') : line;
      if (check === cur.delim) {
        pendingDelims.shift();
      }
      continue;
    }
    out.push(line);
    let quote = '';
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote === "'") {
        if (ch === "'") quote = '';
        continue;
      }
      if (quote === '"') {
        if (ch === '\\' && i + 1 < line.length) i += 1;
        else if (ch === '"') quote = '';
        continue;
      }
      if (ch === '\\' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
        const m = line.slice(i).match(/^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_-]*))/);
        if (m) {
          const delim = m[2] || m[3] || m[4] || '';
          if (delim) pendingDelims.push({ delim, stripTabs: m[1] === '-' });
          i += m[0].length - 1;
        }
      }
    }
  }
  return out.join('\n');
}

function splitCommandSegments(cmd, platform = process.platform) {
  const isWin = platform === 'win32';
  const segs = [];
  const src = stripHeredocBodies(cmd);
  let cur = '';
  let quote = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = '';
      continue;
    }
    if (quote === '"') {
      cur += ch;
      if (!isWin && ch === '\\' && i + 1 < src.length) {
        cur += src[++i];
      } else if (isWin && ch === '`' && i + 1 < src.length) {
        cur += src[++i];
      } else if (ch === '"') {
        quote = '';
      }
      continue;
    }
    if (!isWin && ch === '\\' && i + 1 < src.length) {
      cur += ch + src[++i];
      continue;
    }
    if (isWin && ch === '`' && i + 1 < src.length) {
      cur += ch + src[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === '&' && src[i + 1] === '&') || (ch === '|' && src[i + 1] === '|')) {
      segs.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '&') {
      const prev = i > 0 ? src[i - 1] : '';
      const next = src[i + 1] || '';
      if (prev !== '>' && prev !== '<' && next !== '>') {
        segs.push(cur);
        cur = '';
        continue;
      }
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      segs.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) segs.push(cur);
  return segs;
}

function tokenizeSegment(seg, platform = process.platform) {
  const isWin = platform === 'win32';
  const tokens = [];
  const src = String(seg || '');
  let cur = '';
  let inTok = false;
  let quote = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote === "'") {
      inTok = true;
      if (ch === "'") quote = '';
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      inTok = true;
      if (!isWin && ch === '\\' && i + 1 < src.length) {
        const next = src[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`' || next === '\n') {
          cur += next;
          i += 1;
          continue;
        }
      }
      if (isWin && ch === '`' && i + 1 < src.length) {
        cur += src[++i];
        continue;
      }
      if (ch === '"') quote = '';
      else cur += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inTok) {
        tokens.push(cur);
        cur = '';
        inTok = false;
      }
      continue;
    }
    if (!isWin && ch === '\\' && i + 1 < src.length) {
      inTok = true;
      cur += src[++i];
      continue;
    }
    if (isWin && ch === '`' && i + 1 < src.length) {
      inTok = true;
      cur += src[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      inTok = true;
      quote = ch;
      continue;
    }
    inTok = true;
    cur += ch;
  }
  if (inTok) tokens.push(cur);
  return tokens;
}

function resolveCdTarget(baseDir, rawTarget, platform = process.platform) {
  const s = String(rawTarget || '').trim();
  if (!s || s === '-') return baseDir;
  let expanded = s;
  if (expanded === '~') expanded = os.homedir();
  else if (expanded.startsWith('~/') || expanded.startsWith('~\\') || expanded.startsWith(`~${path.sep}`)) {
    expanded = path.join(os.homedir(), expanded.slice(2));
  }
  if (platform === 'win32') {
    if (/^[A-Za-z]:$/.test(expanded)) return `${expanded}\\`;
    if (/^[A-Za-z]:[\\/]/.test(expanded)) return path.win32.normalize(expanded);
    if (/^[A-Za-z]:[\\/]/.test(String(baseDir || ''))) return path.win32.resolve(baseDir, expanded);
  }
  return path.resolve(baseDir || process.cwd(), expanded);
}

/**
 * Inspect a shell command string for high-impact landing operations (`git merge`, `git push`, `npm run deploy`).
 */
export function detectLandingAction(commandLine, fallbackCwd = '', platform = process.platform) {
  const raw = String(commandLine || '');
  if (!raw.trim()) return null;
  const isWin = platform === 'win32';
  let curDir =
    isWin && /^[A-Za-z]:[\\/]/.test(String(fallbackCwd || ''))
      ? path.win32.normalize(fallbackCwd)
      : fallbackCwd
        ? resolveAbsPath(fallbackCwd) || fallbackCwd
        : '';
  const segs = splitCommandSegments(raw, platform);

  for (const seg of segs) {
    let tokens = tokenizeSegment(seg, platform);
    let idx = 0;
    while (idx < tokens.length && ENV_ASSIGN_RE.test(tokens[idx])) idx += 1;
    while (idx < tokens.length && (tokens[idx] === 'env' || tokens[idx] === 'command' || tokens[idx] === 'exec')) {
      idx += 1;
      while (idx < tokens.length && (ENV_ASSIGN_RE.test(tokens[idx]) || tokens[idx] === '-u')) {
        if (tokens[idx] === '-u') idx += 1;
        idx += 1;
      }
    }
    tokens = tokens.slice(idx);
    if (tokens.length === 0) continue;

    const rawBase = isWin ? path.win32.basename(tokens[0]) : path.basename(tokens[0]);
    const cmdBase = isWin ? rawBase.replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase() : rawBase;
    const isDirCmd =
      cmdBase === 'cd' ||
      cmdBase === 'pushd' ||
      (isWin && (cmdBase === 'chdir' || cmdBase === 'set-location' || cmdBase === 'sl' || cmdBase === 'push-location'));
    if (isDirCmd) {
      let arg = '';
      for (let i = 1; i < tokens.length; i++) {
        const tok = tokens[i];
        const lowerTok = isWin ? tok.toLowerCase() : tok;
        if (tok === '--' && i + 1 < tokens.length) {
          arg = tokens[i + 1];
          break;
        }
        if (isWin && (lowerTok.startsWith('-path:') || lowerTok.startsWith('-literalpath:'))) {
          arg = tok.slice(tok.indexOf(':') + 1);
          break;
        }
        if (isWin && (lowerTok === '/d' || lowerTok === '-path' || lowerTok === '-literalpath')) {
          continue;
        }
        if (!tok.startsWith('-')) {
          arg = tok;
          break;
        }
      }
      if (arg) curDir = resolveCdTarget(curDir, arg, platform);
      continue;
    }

    if (cmdBase === 'git') {
      let repoDir = curDir;
      let sub = '';
      let subStart = -1;
      for (let i = 1; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok === '-C' && i + 1 < tokens.length) {
          repoDir = resolveCdTarget(curDir, tokens[++i], platform);
          continue;
        }
        if (tok.startsWith('-C') && tok.length > 2) {
          repoDir = resolveCdTarget(curDir, tok.slice(2), platform);
          continue;
        }
        if (tok === '--work-tree' && i + 1 < tokens.length) {
          repoDir = resolveCdTarget(curDir, tokens[++i], platform);
          continue;
        }
        if (tok.startsWith('--work-tree=')) {
          repoDir = resolveCdTarget(curDir, tok.slice('--work-tree='.length), platform);
          continue;
        }
        if (GIT_GLOBAL_VALUE_FLAGS.has(tok) && i + 1 < tokens.length) {
          i += 1;
          continue;
        }
        if (tok.startsWith('-')) continue;
        sub = tok;
        subStart = i + 1;
        break;
      }
      if (!sub) continue;
      const subNorm = isWin ? sub.toLowerCase() : sub;
      const subArgs = tokens.slice(subStart);
      if (subNorm === 'merge') {
        if (subArgs.includes('--abort') || subArgs.includes('--quit')) continue;
        let sourceRef = '';
        for (let j = 0; j < subArgs.length; j++) {
          const a = subArgs[j];
          if (a === '--') {
            if (j + 1 < subArgs.length && !subArgs[j + 1].startsWith('-')) {
              sourceRef = subArgs[j + 1];
            }
            break;
          }
          if (GIT_MERGE_VALUE_FLAGS.has(a) && j + 1 < subArgs.length) {
            j += 1;
            continue;
          }
          if (a.startsWith('-')) continue;
          sourceRef = a;
          break;
        }
        return { action: 'merge', repoDir, sourceRef, label: 'git merge' };
      }
      if (subNorm === 'push') {
        if (subArgs.includes('--dry-run') || subArgs.includes('-n')) continue;
        return { action: 'push', repoDir, sourceRef: '', label: 'git push' };
      }
      continue;
    }

    if (cmdBase === 'npm' || cmdBase === 'pnpm' || cmdBase === 'yarn' || cmdBase === 'bun') {
      let deployDir = curDir;
      const pos = [];
      for (let i = 1; i < tokens.length; i++) {
        const tok = tokens[i];
        if ((tok === '--prefix' || tok === '-C' || tok === '--cwd') && i + 1 < tokens.length) {
          deployDir = resolveCdTarget(curDir, tokens[++i], platform);
          continue;
        }
        if (tok.startsWith('--prefix=')) {
          deployDir = resolveCdTarget(curDir, tok.slice('--prefix='.length), platform);
          continue;
        }
        if (tok === '--') break;
        if (tok.startsWith('-')) continue;
        pos.push(tok);
      }
      const p0 = isWin ? (pos[0] || '').toLowerCase() : pos[0];
      const p1 = isWin ? (pos[1] || '').toLowerCase() : pos[1];
      if ((p0 === 'run' && p1 === 'deploy') || p0 === 'deploy') {
        const label =
          cmdBase === 'npm' && p0 === 'run'
            ? 'npm run deploy'
            : `${cmdBase} ${p0 === 'run' ? 'run deploy' : 'deploy'}`;
        return { action: 'deploy', repoDir: deployDir, sourceRef: '', label };
      }
    }
  }
  return null;
}

export function getGitCommonDirNoSpawn(dir) {
  const root = findGitRootSync(dir);
  if (!root) return '';
  const dotGit = path.join(root, '.git');
  try {
    const st = fs.lstatSync(dotGit);
    if (st.isDirectory()) return realpathSafe(dotGit);
    if (st.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = content.match(/^gitdir:\s*(.+)$/m);
      if (m && m[1]) {
        const gitdir = path.resolve(root, m[1].trim());
        const commondirFile = path.join(gitdir, 'commondir');
        try {
          if (fs.existsSync(commondirFile)) {
            const relCommon = fs.readFileSync(commondirFile, 'utf8').trim();
            if (relCommon) return realpathSafe(path.resolve(gitdir, relCommon));
          }
        } catch {}
        const wtMatch = gitdir.match(/^(.*[/\\]\.git)[/\\]worktrees[/\\][^/\\]+[/\\]?$/);
        if (wtMatch) return realpathSafe(wtMatch[1]);
        return realpathSafe(gitdir);
      }
    }
  } catch {}
  return '';
}

export function resolveEffectiveGitRoot(touchedAbsFiles, fallbackCwd = '') {
  if (Array.isArray(touchedAbsFiles)) {
    for (let i = touchedAbsFiles.length - 1; i >= 0; i--) {
      const p = touchedAbsFiles[i];
      if (!p) continue;
      const root = findGitRootSync(p);
      if (root) return root;
    }
  }
  return findGitRootSync(fallbackCwd || '');
}

export function resolveLandingGitRoot(touchedAbsFiles, landingRepoDir, fallbackCwd = '') {
  const landingRoot = findGitRootSync(landingRepoDir || fallbackCwd || '');
  if (landingRoot) {
    const landingCommon = normFsPathKey(getGitCommonDirNoSpawn(landingRoot));
    if (landingCommon && Array.isArray(touchedAbsFiles)) {
      for (let i = touchedAbsFiles.length - 1; i >= 0; i--) {
        const p = touchedAbsFiles[i];
        if (!p) continue;
        const root = findGitRootSync(p);
        if (root && normFsPathKey(getGitCommonDirNoSpawn(root)) === landingCommon) return root;
      }
    }
    return landingRoot;
  }
  return resolveEffectiveGitRoot(touchedAbsFiles, fallbackCwd);
}

export function inspectGitSummary(
  gitRoot,
  { includeBranchDiff = false, mergeRepoDir = '', mergeSourceRef = '', includeUpstreamOnMain = false } = {}
) {
  if (!gitRoot || !fs.existsSync(gitRoot)) {
    return {
      gitRoot: '',
      changedAbsFiles: [],
      changedRelByAbs: {},
      perFileLines: {},
      changedFiles: 0,
      changedLines: 0,
      gitHighRisk: [],
      diffHash: sha1Short(''),
    };
  }
  const deadline = Date.now() + GIT_DEADLINE_MS;
  const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  const execGitIn = (dir, args) => {
    const rem = deadline - Date.now();
    if (rem < 150 || !dir || !fs.existsSync(dir)) return null;
    try {
      return execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        timeout: Math.min(1500, rem),
        maxBuffer: 256 * 1024,
        windowsHide: true,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return null;
    }
  };
  const execGit = (args) => execGitIn(gitRoot, args);

  const statusZ = execGit(['status', '--porcelain', '-z']);
  if (statusZ === null) {
    return {
      gitRoot,
      changedAbsFiles: [],
      changedRelByAbs: {},
      perFileLines: {},
      changedFiles: 0,
      changedLines: 0,
      gitHighRisk: [],
      diffHash: sha1Short('git-timeout'),
    };
  }

  let numstat = execGit(['diff', 'HEAD', '--numstat']);
  if (numstat === null) numstat = execGit(['diff', '--cached', '--numstat']) || '';

  const relList = parsePorcelainZ(statusZ);
  let branchNumstat = '';
  let branchMeta = '';
  if (includeBranchDiff) {
    const safeRef =
      typeof mergeSourceRef === 'string' &&
      mergeSourceRef &&
      !/^-/.test(mergeSourceRef) &&
      !/[\u0000-\u001F\s]/.test(mergeSourceRef)
        ? mergeSourceRef
        : '';
    if (safeRef) {
      const targetRepo = mergeRepoDir && fs.existsSync(mergeRepoDir) ? mergeRepoDir : gitRoot;
      const headSha = (execGitIn(targetRepo, ['rev-parse', '--verify', '--quiet', 'HEAD']) || '').trim();
      const srcSha = (execGitIn(targetRepo, ['rev-parse', '--verify', '--quiet', safeRef]) || '').trim();
      const wtHeadSha = (execGit(['rev-parse', '--verify', '--quiet', 'HEAD']) || '').trim();
      let handledUnified = false;
      if (statusZ && wtHeadSha && srcSha && wtHeadSha === srcSha && headSha) {
        const mb = (execGit(['merge-base', headSha, 'HEAD']) || '').trim();
        const unified = mb ? execGit(['diff', '--numstat', mb, '--']) : null;
        if (unified !== null) {
          numstat = unified;
          branchMeta = `${mb}..wt(${srcSha})`;
          handledUnified = true;
        }
      }
      if (!handledUnified) {
        if (headSha && srcSha) {
          branchNumstat = execGitIn(targetRepo, ['diff', '--numstat', `${headSha}...${srcSha}`, '--']) || '';
          branchMeta = `${headSha}..${srcSha}`;
        } else if (srcSha) {
          branchNumstat = execGitIn(targetRepo, ['diff', '--numstat', `HEAD...${safeRef}`, '--']) || '';
          branchMeta = safeRef;
        }
      }
    } else {
      const curBranch = (execGit(['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim();
      const headSha = (execGit(['rev-parse', '--verify', '--quiet', 'HEAD']) || '').trim();
      let baseRef = '';
      if (curBranch && curBranch !== 'main' && curBranch !== 'master') {
        for (const cand of ['main', 'master', '@{upstream}']) {
          const sha = (execGit(['rev-parse', '--verify', '--quiet', cand]) || '').trim();
          if (sha && (!headSha || sha !== headSha)) {
            baseRef = cand;
            break;
          }
        }
      } else if ((curBranch === 'main' || curBranch === 'master') && includeUpstreamOnMain) {
        const upSha = (execGit(['rev-parse', '--verify', '--quiet', '@{upstream}']) || '').trim();
        if (upSha && (!headSha || upSha !== headSha)) baseRef = '@{upstream}';
      }
      if (baseRef) {
        const mb = (execGit(['merge-base', baseRef, 'HEAD']) || '').trim();
        const unified = mb ? execGit(['diff', '--numstat', mb, '--']) : null;
        if (unified !== null) {
          numstat = unified;
          branchMeta = `${baseRef}@${mb}..wt`;
        } else {
          branchNumstat = execGit(['diff', '--numstat', `${baseRef}...HEAD`, '--']) || '';
          branchMeta = `${baseRef}..${headSha}`;
        }
      }
    }
  }

  const { byRel } = parseNumstatLines(numstat);
  const { byRel: branchByRel } = parseNumstatLines(branchNumstat);

  const changedAbsFiles = [];
  const changedRelByAbs = {};
  const perFileLines = {};
  const gitHighRisk = [];
  const seenAbs = new Set();

  for (const rel of relList) {
    const abs = realpathSafe(path.join(gitRoot, rel));
    if (!seenAbs.has(abs)) {
      seenAbs.add(abs);
      changedAbsFiles.push(abs);
    }
    const cleanRel = rel.split(path.sep).join('/');
    changedRelByAbs[abs] = cleanRel;
    if (byRel.has(rel)) perFileLines[abs] = byRel.get(rel);
    if (HIGH_RISK_PATH_RE.test(cleanRel) && !gitHighRisk.includes(cleanRel)) gitHighRisk.push(cleanRel);
  }
  for (const [rel, lines] of byRel.entries()) {
    const abs = realpathSafe(path.join(gitRoot, rel));
    perFileLines[abs] = Math.max(perFileLines[abs] || 0, lines);
    const cleanRel = rel.split(path.sep).join('/');
    if (!seenAbs.has(abs)) {
      seenAbs.add(abs);
      changedAbsFiles.push(abs);
      changedRelByAbs[abs] = cleanRel;
    }
    if (HIGH_RISK_PATH_RE.test(cleanRel) && !gitHighRisk.includes(cleanRel)) gitHighRisk.push(cleanRel);
  }
  for (const [rel, lines] of branchByRel.entries()) {
    const abs = realpathSafe(path.join(gitRoot, rel));
    perFileLines[abs] = Math.max(perFileLines[abs] || 0, lines);
    const cleanRel = rel.split(path.sep).join('/');
    if (!seenAbs.has(abs)) {
      seenAbs.add(abs);
      changedAbsFiles.push(abs);
      changedRelByAbs[abs] = cleanRel;
    }
    if (HIGH_RISK_PATH_RE.test(cleanRel) && !gitHighRisk.includes(cleanRel)) gitHighRisk.push(cleanRel);
  }

  let total = 0;
  for (const lines of Object.values(perFileLines)) total += Number(lines || 0);

  return {
    gitRoot,
    changedAbsFiles,
    changedRelByAbs,
    perFileLines,
    changedFiles: changedAbsFiles.length,
    changedLines: total,
    gitHighRisk,
    diffHash: sha1Short(
      branchNumstat || branchMeta
        ? `${statusZ}\n--\n${numstat}\n--\n${branchMeta}\n${branchNumstat}`
        : `${statusZ}\n--\n${numstat}`
    ),
  };
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeRelPath(absPath, rootDir) {
  if (!absPath || !rootDir) return '';
  const rootReal = realpathSafe(rootDir);
  const absReal = realpathSafe(absPath);
  const rel = path.relative(rootReal, absReal);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return '';
  return rel.split(path.sep).join('/');
}

export function sanitizePromptText(str, maxLen = 200) {
  return String(str || '')
    .replace(/`/g, "'")
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function sanitizePathDisplay(str) {
  return String(str || '')
    .replace(/\\/g, '/')
    .replace(/[`'"\r\n\t\u0000-\u001F\u007F]/g, '')
    .replace(/[^\p{L}\p{N}_./@:+() -]/gu, '_')
    .slice(0, 220);
}

export function pruneDirFiles(dir, { maxFiles = 32, maxAgeMs = 24 * 60 * 60 * 1000, pruneNow = Date.now() } = {}) {
  try {
    if (!dir || !fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const alive = [];
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!/\.(?:json|log|md)$/i.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      try {
        const st = fs.statSync(full);
        if (pruneNow - st.mtimeMs > maxAgeMs) {
          fs.rmSync(full, { force: true });
        } else {
          alive.push({ full, mtimeMs: st.mtimeMs });
        }
      } catch {}
    }
    if (alive.length > maxFiles) {
      alive.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of alive.slice(0, alive.length - maxFiles)) {
        try {
          fs.rmSync(item.full, { force: true });
        } catch {}
      }
    }
  } catch {}
}

/**
 * Structural complexity filter for `exit_plan_mode` payloads.
 * Passes trivial follow-ups while catching architectural / multi-file plans.
 */
export function isComplexPlanText(rawPlan, exitPlanCalls = 0) {
  const text = typeof rawPlan === 'string' ? rawPlan.trim() : '';
  if (!text) return false;
  if (Number(exitPlanCalls) > 0 && text.length < 600) return false;
  if (text.length > 1200) return true;
  const pathMatches = text.match(/(?:[A-Za-z]:[\\/]|[./~])?(?:[\w.-]+[\\/])+[\w.-]+\.[A-Za-z0-9]{1,8}\b/g) || [];
  const distinctPaths = new Set(pathMatches.map((p) => p.replace(/\\/g, '/').toLowerCase()));
  if (distinctPaths.size >= 3) return true;
  if (/^#{1,4}\s+\S/m.test(text) && (text.match(/^\s*(?:\d+[.)]|[-*])\s+\S/gm) || []).length >= 4) {
    return true;
  }
  return false;
}

function normPolicyPathKey(p) {
  const s = String(p || '').replace(/\\/g, '/');
  return process.platform === 'darwin' || process.platform === 'win32'
    ? s.toLowerCase()
    : s.replace(/^[A-Z]:(?=\/)/, (m) => m.toLowerCase());
}

/**
 * Resolve effective review gate mode (`off` | `semi` | `auto`) across global prefs and project policy.
 * Precedence: global off -> project off -> user-pinned project semi/auto -> global opusGateMode.
 */
export function resolveEffectiveGateMode(basePrefs, cwd, stateDir) {
  const globalMode = ['off', 'semi', 'auto'].includes(basePrefs?.opusGateMode) ? basePrefs.opusGateMode : 'semi';
  if (globalMode === 'off') return { mode: 'off', source: 'global', projectMode: '' };
  if (!cwd || !stateDir) return { mode: globalMode, source: 'global', projectMode: '' };

  const policy = readJsonSafe(path.join(stateDir, 'git-workflow-policy.json'), null);
  const projects = policy?.projects && typeof policy.projects === 'object' ? policy.projects : null;
  if (!projects) return { mode: globalMode, source: 'global', projectMode: '' };

  const gitRoot = findGitRootSync(cwd);
  if (!gitRoot) return { mode: globalMode, source: 'global', projectMode: '' };
  const commonDir = getGitCommonDirNoSpawn(gitRoot) || path.join(gitRoot, '.git');
  const mainRoot = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : gitRoot;
  const commonKey = normPolicyPathKey(realpathSafe(commonDir));
  const rootKey = normPolicyPathKey(realpathSafe(mainRoot));

  let matched = projects[commonKey] || projects[rootKey] || null;
  if (!matched) {
    for (const [k, entry] of Object.entries(projects)) {
      if (!entry || typeof entry !== 'object') continue;
      const cmpK = normPolicyPathKey(k);
      const disp = entry.displayRoot ? normPolicyPathKey(realpathSafe(entry.displayRoot)) : '';
      if (cmpK === commonKey || cmpK === rootKey || (disp && disp === rootKey)) {
        matched = entry;
        break;
      }
    }
  }
  if (!matched) {
    let bestLen = -1;
    for (const [k, entry] of Object.entries(projects)) {
      if (!entry || typeof entry !== 'object') continue;
      const cmpK = normPolicyPathKey(k);
      if (commonKey && cmpK && commonKey.startsWith(`${cmpK}/modules/`)) {
        if (cmpK.length > bestLen) {
          matched = entry;
          bestLen = cmpK.length;
        }
        continue;
      }
      const entryRoot = entry.displayRoot
        ? normPolicyPathKey(realpathSafe(entry.displayRoot))
        : cmpK.endsWith('/.git')
          ? cmpK.slice(0, -'/.git'.length)
          : cmpK;
      if (rootKey && entryRoot && entryRoot.length > 1 && rootKey !== entryRoot && rootKey.startsWith(`${entryRoot}/`)) {
        if (entryRoot.length > bestLen) {
          matched = entry;
          bestLen = entryRoot.length;
        }
      }
    }
  }

  if (!matched || typeof matched !== 'object') {
    const researchKey = normPolicyPathKey(realpathSafe(path.join(os.homedir(), 'Research')));
    if (rootKey && (rootKey === researchKey || rootKey.startsWith(`${researchKey}/`))) {
      return { mode: 'off', source: 'project', projectMode: 'off' };
    }
    return { mode: globalMode, source: 'global', projectMode: '' };
  }

  const rawReview =
    matched.gates && typeof matched.gates === 'object' && typeof matched.gates.review === 'string'
      ? matched.gates.review.trim()
      : '';
  const reviewSource =
    matched.gates && typeof matched.gates === 'object' && typeof matched.gates.reviewSource === 'string'
      ? matched.gates.reviewSource.trim()
      : '';
  const overrideReason = typeof matched.overrideReason === 'string' ? matched.overrideReason.trim() : '';

  if (rawReview === 'off') return { mode: 'off', source: 'project', projectMode: 'off' };
  if (rawReview === 'inherit') return { mode: globalMode, source: 'global', projectMode: '' };
  if (rawReview === 'semi' || rawReview === 'auto') {
    if (reviewSource === 'auto' || (!reviewSource && rawReview === 'semi' && /^evolution:/i.test(overrideReason))) {
      return { mode: globalMode, source: 'global', projectMode: '' };
    }
    return { mode: rawReview, source: 'project', projectMode: rawReview };
  }
  if (matched.mode === 'observe' || matched.profile === 'research-cluster') {
    return { mode: 'off', source: 'project', projectMode: 'off' };
  }
  return { mode: globalMode, source: 'global', projectMode: '' };
}
