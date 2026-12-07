/**
 * AGY Studio Codex Review — Orphan-Proof Execution, Schema Validation & Telemetry.
 * Pure Node built-ins + sibling ./codex-policy.mjs only (I5 standalone plugin invariant).
 * Enforces I12 CoT privacy (never returns or logs internal reasoning traces).
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalizeMaybeMissingPath,
  evaluateRepoAccess,
  isPathWithin,
  readCodexConfig,
  redactMaskedOutput,
  resolvePolicyPaths,
} from './codex-policy.mjs';

export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_KILL_GRACE_MS = 1500;
export const DEFAULT_MODEL = 'gpt-6.2-sol';
export const DEFAULT_REASONING_EFFORT = 'high';
export const MAX_CONCURRENT_JOBS = 2;

export const MODEL_ID_RE = /^[A-Za-z0-9][\w.:-]{0,127}$/;
export const PROVIDER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const VALID_VERDICTS = new Set(['APPROVE', 'REVISE', 'HOLD']);
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2']);
export const VALID_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const ROOT_KEYS = new Set(['verdict', 'summary', 'findings', 'commands_run']);
const FINDING_KEYS = new Set(['severity', 'line_range', 'title', 'failure_scenario', 'minimal_fix']);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REVIEW_SCHEMA_PATH = path.join(__dirname, 'review-schema.json');
export const defaultActiveJobs = new Map();
export const ACTIVE_JOBS = defaultActiveJobs;

const isPlainObject = (val) => Boolean(val) && typeof val === 'object' && !Array.isArray(val);
export const sanitizeEffortToken = (val, fallback = DEFAULT_REASONING_EFFORT) =>
  String(val || '').replace(/[\r\n"'`\\]/g, '').trim().toLowerCase() || fallback;

export function validateModelId(rawModel, fallback = DEFAULT_MODEL) {
  const candidate = rawModel !== undefined && rawModel !== null && rawModel !== '' ? rawModel : fallback;
  if (typeof candidate !== 'string' || !MODEL_ID_RE.test(candidate.trim())) {
    return { ok: false, error: 'invalid_model', model: String(candidate) };
  }
  return { ok: true, model: candidate.trim() };
}

export function resolveEffectiveTimeoutMs(timeoutSec, opts = {}) {
  if (Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0) return Math.max(10, Math.round(opts.timeoutMs));
  const sec = Number(timeoutSec);
  if (!Number.isFinite(sec) || sec <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(sec * 1000)));
}

export function validateFocusFiles(files, cwd, opts = {}) {
  if (files === undefined || files === null) return { ok: true, files: [] };
  if (!Array.isArray(files)) return { ok: false, error: 'file_outside_cwd', path: String(files) };
  const fsMod = opts.fsMod || fs;
  const platform = opts.platform || process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const canonicalCwd = canonicalizeMaybeMissingPath(pathMod.resolve(cwd), fsMod, pathMod);
  if (!canonicalCwd) return { ok: false, error: 'file_outside_cwd', path: String(cwd) };
  const normalized = [];

  for (const rawEntry of files.slice(0, 64)) {
    if (typeof rawEntry !== 'string') return { ok: false, error: 'file_outside_cwd', path: String(rawEntry) };
    const trimmed = rawEntry.trim();
    if (!trimmed) continue;
    const canonicalFile = canonicalizeMaybeMissingPath(pathMod.resolve(canonicalCwd, trimmed), fsMod, pathMod);
    if (!canonicalFile || !isPathWithin(canonicalFile, canonicalCwd, platform)) return { ok: false, error: 'file_outside_cwd', path: rawEntry };
    const rel = pathMod.relative(canonicalCwd, canonicalFile);
    normalized.push(rel ? rel.split(pathMod.sep).join('/') : '.');
  }
  return { ok: true, files: normalized };
}

export function buildCodexReviewPrompt(userPrompt, files = []) {
  const cleanPrompt = String(userPrompt || '').trim();
  const focusFiles = Array.isArray(files) ? files.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 64) : [];
  const header = [
    'You are performing a read-only adversarial backend code review.',
    'Constraints (MANDATORY):',
    '- Report real, reproducible bugs and concrete design/concurrency/security defects ONLY.',
    '- Cite exact `file:line` or `file:start-end` in each finding `line_range`.',
    '- Emit at most 8 findings ordered by severity (P0 > P1 > P2); zero speculative defensive guards or style nits.',
    '- Keep each `failure_scenario` and `minimal_fix` concise and actionable.',
    '- When discussing live Windows desktop behavior that was not executed live, include `win32: unverified-live`.',
    '- Record every read-only verification command you ran in `commands_run` (or `[]` if none).',
  ];
  if (focusFiles.length > 0) header.push('', 'Focus Files:', ...focusFiles.map((f) => `- ${f}`));
  header.push('', 'Review Request:', cleanPrompt);
  return header.join('\n');
}

/** Strict server-side JSON Schema validator matching review-schema.json. */
export function validateReviewPayload(obj) {
  const errors = [];
  if (!isPlainObject(obj)) return { valid: false, errors: ['Root payload must be a JSON object'] };
  for (const key of Object.keys(obj)) if (!ROOT_KEYS.has(key)) errors.push(`Unexpected root property: ${key}`);
  for (const reqKey of ROOT_KEYS) if (!(reqKey in obj)) errors.push(`Missing required root property: ${reqKey}`);
  if (!VALID_VERDICTS.has(obj.verdict)) errors.push(`Invalid verdict '${String(obj.verdict)}'`);
  if (typeof obj.summary !== 'string' || !obj.summary.trim()) errors.push('summary must be a non-empty string');

  if (!Array.isArray(obj.findings)) {
    errors.push('findings must be an array');
  } else {
    obj.findings.forEach((item, idx) => {
      if (!isPlainObject(item)) return errors.push(`findings[${idx}] must be an object`);
      for (const key of Object.keys(item)) if (!FINDING_KEYS.has(key)) errors.push(`findings[${idx}] has unexpected property: ${key}`);
      for (const reqKey of FINDING_KEYS) if (!(reqKey in item)) errors.push(`findings[${idx}] missing required property: ${reqKey}`);
      if (!VALID_SEVERITIES.has(item.severity)) errors.push(`findings[${idx}].severity must be P0 | P1 | P2`);
      for (const strKey of ['line_range', 'title', 'failure_scenario', 'minimal_fix']) {
        if (typeof item[strKey] !== 'string' || !item[strKey].trim()) errors.push(`findings[${idx}].${strKey} must be a non-empty string`);
      }
    });
  }
  if (!Array.isArray(obj.commands_run) || obj.commands_run.some((c) => typeof c !== 'string')) errors.push('commands_run must be an array of strings');
  if (errors.length > 0) return { valid: false, errors };
  return {
    valid: true,
    value: {
      verdict: obj.verdict,
      summary: obj.summary.trim(),
      findings: obj.findings.map((f) => ({
        severity: f.severity,
        line_range: f.line_range.trim(),
        title: f.title.trim(),
        failure_scenario: f.failure_scenario.trim(),
        minimal_fix: f.minimal_fix.trim(),
      })),
      commands_run: obj.commands_run.map((c) => c.trim()).filter(Boolean),
    },
  };
}

export function estimateCodexCostUsd(model, usage = {}) {
  const rates = String(model || '').toLowerCase().includes('astra')
    ? { uncachedInput: 8.0, cachedInput: 0.8, output: 40.0 }
    : { uncachedInput: 2.0, cachedInput: 0.2, output: 10.0 };
  const input = Math.max(0, Number(usage.input_tokens) || 0);
  const cached = Math.min(input, Math.max(0, Number(usage.cached_input_tokens) || 0));
  const uncached = Math.max(0, input - cached);
  const output = Math.max(0, Number(usage.output_tokens) || 0);
  return Number(((uncached * rates.uncachedInput + cached * rates.cachedInput + output * rates.output) / 1_000_000).toFixed(6));
}

function extractUsageFromEvent(ev) {
  const raw = ev?.usage || ev?.response?.usage || ev?.token_usage || null;
  if (!raw || typeof raw !== 'object') return null;
  const input = Number(raw.input_tokens ?? raw.prompt_tokens ?? 0);
  const cached = Number(raw.cached_input_tokens ?? raw.input_tokens_details?.cached_tokens ?? 0);
  const output = Number(raw.output_tokens ?? raw.completion_tokens ?? 0);
  const reasoning = Number(raw.reasoning_output_tokens ?? raw.output_tokens_details?.reasoning_tokens ?? 0);
  if (![input, cached, output, reasoning].some((n) => Number.isFinite(n) && n > 0)) return null;
  const clamp0 = (n) => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
  return { input_tokens: clamp0(input), cached_input_tokens: clamp0(cached), output_tokens: clamp0(output), reasoning_output_tokens: clamp0(reasoning) };
}

export function createJsonlAccumulator() {
  return { thread_id: null, usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 }, _lastAnyUsage: null, _turnUsageCount: 0, _seenCmds: new Set(), commands_run: [] };
}

export function consumeJsonlEvent(rawLineOrObj, acc) {
  let ev = rawLineOrObj;
  if (typeof rawLineOrObj === 'string') {
    const trimmed = rawLineOrObj.trim();
    if (!trimmed) return;
    try { ev = JSON.parse(trimmed); } catch { return; }
  }
  if (!ev || typeof ev !== 'object') return;
  if (!acc.thread_id && typeof ev.thread_id === 'string' && ev.thread_id.trim()) acc.thread_id = ev.thread_id.trim();
  if (!acc.thread_id && typeof ev.thread?.id === 'string' && ev.thread.id.trim()) acc.thread_id = ev.thread.id.trim();
  const u = extractUsageFromEvent(ev);
  if (u) {
    acc._lastAnyUsage = u;
    if (ev.type === 'turn.completed') {
      acc._turnUsageCount += 1;
      acc.usage.input_tokens += u.input_tokens;
      acc.usage.cached_input_tokens += u.cached_input_tokens;
      acc.usage.output_tokens += u.output_tokens;
      acc.usage.reasoning_output_tokens += u.reasoning_output_tokens;
    }
  }
  const item = ev.item;
  if (item && typeof item === 'object' && item.type !== 'reasoning' && item.type !== 'thinking') {
    const isCmdItem = item.type === 'command_execution' || item.type === 'exec_command' || item.type === 'shell_command';
    if (isCmdItem && ev.type === 'item.completed') {
      const rawCmd = Array.isArray(item.command) ? item.command.join(' ') : typeof item.command === 'string' ? item.command : typeof item.cmd === 'string' ? item.cmd : '';
      const clean = redactMaskedOutput(rawCmd);
      if (clean && !acc._seenCmds.has(clean) && acc.commands_run.length < 128) { acc._seenCmds.add(clean); acc.commands_run.push(clean); }
    }
  }
  if (ev.type === 'exec_command_end' && ev.command) {
    const rawCmd = Array.isArray(ev.command) ? ev.command.join(' ') : String(ev.command);
    const clean = redactMaskedOutput(rawCmd);
    if (clean && !acc._seenCmds.has(clean) && acc.commands_run.length < 128) { acc._seenCmds.add(clean); acc.commands_run.push(clean); }
  }
}

export function finalizeJsonlAccumulator(acc) {
  const usage = { ...acc.usage };
  if (acc._turnUsageCount === 0 && acc._lastAnyUsage) Object.assign(usage, acc._lastAnyUsage);
  return { thread_id: acc.thread_id, usage, commands_run: [...acc.commands_run] };
}

/** Parse Codex `--json` JSONL events without ever retaining CoT/reasoning traces. */
export function parseJsonlEvents(input) {
  const acc = createJsonlAccumulator();
  const lines = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/\r?\n/) : [];
  for (const line of lines) consumeJsonlEvent(line, acc);
  return finalizeJsonlAccumulator(acc);
}

export function resolveCodexExecutable(codexBin = 'codex', opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const fsMod = opts.fsMod || fs;
  const rawBin = String(codexBin || 'codex').trim() || 'codex';
  const envBin = typeof env.CODEX_BIN === 'string' ? env.CODEX_BIN.trim() : '';

  if (platform !== 'win32') return rawBin === 'codex' && envBin ? envBin : rawBin;
  const pathMod = path.win32;
  const firstExisting = (list) => list.find((c) => { try { return fsMod.existsSync(c); } catch { return false; } });
  if (rawBin === 'codex' && envBin && firstExisting([envBin])) return envBin;
  if (rawBin.includes('\\') || rawBin.includes('/') || /\.(?:exe|cmd|bat|com)$/i.test(rawBin)) return rawBin;

  const pathDirs = String(env.PATH || env.Path || '').split(';').map((d) => d.trim()).filter(Boolean);
  const localAppData = String(env.LOCALAPPDATA || '').trim();
  const appData = String(env.APPDATA || '').trim();
  const exeCandidates = localAppData
    ? [pathMod.join(localAppData, 'Programs', 'codex', `${rawBin}.exe`), pathMod.join(localAppData, 'OpenAI', 'Codex', `${rawBin}.exe`), pathMod.join(localAppData, 'npm', `${rawBin}.exe`)]
    : [];
  for (const dir of pathDirs) exeCandidates.push(pathMod.join(dir, `${rawBin}.exe`));
  const foundExe = firstExisting(exeCandidates);
  if (foundExe) return foundExe;

  const shimCandidates = pathDirs.flatMap((dir) => [pathMod.join(dir, `${rawBin}.cmd`), pathMod.join(dir, `${rawBin}.bat`)]);
  if (appData) shimCandidates.push(pathMod.join(appData, 'npm', `${rawBin}.cmd`));
  return firstExisting(shimCandidates) || rawBin;
}

function quoteWinCmdToken(arg) {
  const s = String(arg);
  if (!s) return '""';
  if (!/[\s"&|<>()^%!']/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

export function resolveCodexSpawnSpec(codexBin = 'codex', args = [], opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const resolvedBin = resolveCodexExecutable(codexBin, opts);
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(resolvedBin)) {
    const comSpec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    const cmdLine = [quoteWinCmdToken(resolvedBin), ...args.map(quoteWinCmdToken)].join(' ');
    return { command: comSpec, args: ['/d', '/s', '/c', `"${cmdLine}"`], spawnOptsPatch: { windowsVerbatimArguments: true }, resolvedBin, usedCmdShim: true };
  }
  return { command: resolvedBin, args, spawnOptsPatch: {}, resolvedBin, usedCmdShim: false };
}

export function probeCodexBinary(opts = {}) {
  const codexBin = opts.codexBin || 'codex';
  if (typeof opts.checkBinaryFn === 'function') return opts.checkBinaryFn(codexBin, opts);
  const execFn = opts.execFileSyncFn || execFileSync;
  const spec = opts.execFileSyncFn ? { command: codexBin, args: ['--version'], spawnOptsPatch: {} } : resolveCodexSpawnSpec(codexBin, ['--version'], opts);
  try {
    const out = execFn(spec.command, spec.args, {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...spec.spawnOptsPatch,
    });
    return { available: true, bin: spec.resolvedBin || codexBin, version: String(out || '').trim().split(/\r?\n/)[0] || 'unknown' };
  } catch (err) {
    return { available: false, bin: spec.resolvedBin || codexBin, version: null, error: String(err?.code || err?.message || 'codex_binary_missing') };
  }
}

export function collectGitStat(cwd, opts = {}) {
  const execFn = opts.execFileSyncFn || execFileSync;
  const execOpts = { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] };
  try { execFn('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], execOpts); } catch {
    return { is_git_repo: false, status_short: '', diff_stat: '' };
  }
  let statusShort = '';
  let diffStat = '';
  try { statusShort = String(execFn('git', ['-C', cwd, 'status', '--short'], execOpts) || '').trim().slice(0, 4000); } catch {}
  try { diffStat = String(execFn('git', ['-C', cwd, 'diff', '--stat'], execOpts) || '').trim().slice(0, 4000); } catch {}
  return { is_git_repo: true, status_short: statusShort, diff_stat: diffStat };
}

export function killProcessTree(pid, opts = {}) {
  const platform = opts.platform || process.platform;
  const killFn = opts.killFn || process.kill;
  const spawnFn = opts.spawnFn || spawn;
  const graceMs = Number.isFinite(opts.killGraceMs) ? Math.max(0, opts.killGraceMs) : DEFAULT_KILL_GRACE_MS;
  const child = opts.child || null;
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve({ killed: false, reason: 'invalid_pid' });

  if (platform === 'win32') {
    const isAliveWin = () => defaultIsPidAlive(pid, killFn);
    return new Promise((resolve) => {
      let settled = false, timer = null;
      const done = (detail) => { if (!settled) { settled = true; if (timer) clearTimeout(timer); resolve(detail); } };
      try {
        const killer = spawnFn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer?.once?.('close', (code) => {
          if (code === 0) return done({ killed: true, method: 'taskkill', code: 0 });
          if (!isAliveWin()) return done({ killed: true, method: 'already_exited', code });
          done({ killed: false, method: 'taskkill_failed', reason: 'taskkill_failed', code });
        });
        killer?.once?.('error', () => {
          try { killFn(pid, 'SIGTERM'); } catch {}
          done(isAliveWin() ? { killed: false, method: 'taskkill_error', reason: 'taskkill_error' } : { killed: true, method: 'kill_fallback' });
        });
        timer = setTimeout(() => {
          done(isAliveWin() ? { killed: false, method: 'taskkill_timeout', reason: 'taskkill_timeout' } : { killed: true, method: 'already_exited' });
        }, Math.max(200, graceMs));
      } catch {
        try { killFn(pid, 'SIGTERM'); } catch {}
        done(isAliveWin() ? { killed: false, method: 'taskkill_error', reason: 'taskkill_error' } : { killed: true, method: 'kill_fallback' });
      }
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (detail) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      child?.removeListener?.('close', onChildClose);
      resolve(detail);
    };
    const onChildClose = () => finish({ killed: true, method: 'sigterm_group' });
    child?.once?.('close', onChildClose);
    const sendGroupOrPid = (sig) => {
      try { killFn(-pid, sig); return 'group'; } catch (err) {
        if (err?.code === 'ESRCH') return 'gone';
        try { killFn(pid, sig); return 'pid'; } catch (err2) { return err2?.code === 'ESRCH' ? 'gone' : 'failed'; }
      }
    };
    if (sendGroupOrPid('SIGTERM') === 'gone') return finish({ killed: true, method: 'already_exited' });
    timer = setTimeout(() => {
      const res = sendGroupOrPid('SIGKILL');
      finish({
        killed: res !== 'failed',
        method: res === 'gone' ? 'sigterm_group' : res === 'failed' ? 'sigkill_failed' : 'sigkill_escalation',
        ...(res === 'failed' ? { reason: 'sigkill_failed' } : {}),
      });
    }, graceMs);
  });
}

function getPidLedgerPath(opts = {}) {
  const { stateDir, pathMod } = resolvePolicyPaths(opts);
  return { stateDir, ledgerPath: pathMod.join(stateDir, 'codex-active-pids.json') };
}

function readPidLedger(ledgerPath, fsMod) {
  try {
    if (!fsMod.existsSync(ledgerPath)) return {};
    const parsed = JSON.parse(fsMod.readFileSync(ledgerPath, 'utf8'));
    return isPlainObject(parsed?.entries) ? parsed.entries : {};
  } catch { return {}; }
}

function mutatePidLedger(opts, mutator) {
  const fsMod = opts.fsMod || opts.fsImpl || fs;
  const { stateDir, ledgerPath } = getPidLedgerPath(opts);
  const entries = readPidLedger(ledgerPath, fsMod);
  mutator(entries);
  try {
    fsMod.mkdirSync(stateDir, { recursive: true });
    const body = `${JSON.stringify({ schema: 1, entries }, null, 2)}\n`;
    const tmp = `${ledgerPath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
    if (typeof fsMod.renameSync === 'function') {
      fsMod.writeFileSync(tmp, body, 'utf8');
      fsMod.renameSync(tmp, ledgerPath);
    } else {
      fsMod.writeFileSync(ledgerPath, body, 'utf8');
    }
  } catch {}
}

export function recordActivePid(jobId, entry, opts = {}) {
  if (!jobId || !Number.isInteger(entry?.pid) || entry.pid <= 0) return;
  mutatePidLedger(opts, (entries) => { entries[jobId] = { jobId, ...entry }; });
}

export function removeActivePid(jobId, opts = {}) {
  if (!jobId) return;
  mutatePidLedger(opts, (entries) => { delete entries[jobId]; });
}

const REAP_STALE_WINDOW_MS = MAX_TIMEOUT_MS + 5 * 60_000;

function defaultIsPidAlive(pid, killFn = process.kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { killFn(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

function defaultIsCodexProcess(pid, platform, execFn = execFileSync) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const execOpts = { encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] };
  try {
    if (platform === 'win32') {
      const out = String(execFn('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], execOpts) || '');
      return /codex/i.test(out);
    }
    const comm = String(execFn('ps', ['-o', 'comm=', '-p', String(pid)], execOpts) || '').trim();
    if (/codex/i.test(comm)) return true;
    if (/^node(?:\.exe)?$/i.test(path.basename(comm))) {
      const args = String(execFn('ps', ['-o', 'args=', '-p', String(pid)], execOpts) || '');
      return /\bcodex\b/i.test(args);
    }
    return false;
  } catch {
    return false;
  }
}

export async function reapStaleRecordedPids(opts = {}) {
  const fsMod = opts.fsMod || fs;
  const killFn = opts.killFn || process.kill;
  const spawnFn = opts.spawnFn || spawn;
  const execFn = opts.execFileSyncFn || execFileSync;
  const nowFn = opts.now || Date.now;
  const platform = opts.platform || process.platform;
  const registry = opts.jobRegistry || defaultActiveJobs;
  const currentServerPid = opts.serverPid ?? process.pid;
  const staleWindowMs = Number.isFinite(opts.staleWindowMs) ? Math.max(0, opts.staleWindowMs) : REAP_STALE_WINDOW_MS;
  const isAlive = opts.isPidAliveFn || ((p) => defaultIsPidAlive(p, killFn));
  const isCodexProc = opts.isCodexProcessFn || ((p, plat) => defaultIsCodexProcess(p, plat, execFn));
  const { stateDir, ledgerPath } = getPidLedgerPath(opts);

  if (!fsMod.existsSync(ledgerPath)) return { ok: true, reaped: [], removed: [], skipped: [] };
  const snapshot = readPidLedger(ledgerPath, fsMod);
  const reaped = [];
  const removed = [];
  const skipped = [];
  const now = nowFn();

  for (const [jobId, entry] of Object.entries(snapshot)) {
    if (registry.has(jobId)) continue;
    const ownerAlive = entry?.serverPid && entry.serverPid !== currentServerPid ? isAlive(entry.serverPid) : false;
    if (ownerAlive) continue;
    const childPid = Number(entry?.pid);
    const entryPlat = entry?.platform || platform;
    const startedAt = Number(entry?.startedAt || 0);
    const ageMs = startedAt > 0 ? now - startedAt : Infinity;
    if (ageMs < 0 || ageMs > staleWindowMs) {
      skipped.push({ jobId, pid: childPid || null, reason: 'expired_window' });
      removed.push(jobId);
      continue;
    }
    if (Number.isInteger(childPid) && childPid > 0 && isAlive(childPid)) {
      if (isCodexProc(childPid, entryPlat)) {
        await killProcessTree(childPid, { platform: entryPlat, killFn, spawnFn, killGraceMs: opts.killGraceMs });
        reaped.push({ jobId, pid: childPid, serverPid: entry?.serverPid || null });
      } else {
        skipped.push({ jobId, pid: childPid, reason: 'non_codex_pid_reused' });
      }
    }
    removed.push(jobId);
  }
  if (removed.length > 0) mutatePidLedger(opts, (entries) => { for (const id of removed) delete entries[id]; });
  return { ok: true, reaped, removed, skipped, ledgerPath, stateDir };
}

export function listActiveJobs(registry = defaultActiveJobs, nowFn = Date.now) {
  const now = nowFn();
  return [...registry.values()].map((job) => ({
    job_id: job.jobId,
    pid: job.pid || null,
    cwd: job.cwd,
    model: job.model,
    started_at: job.startedAt,
    elapsed_ms: Math.max(0, now - job.startedAt),
    status: job.status,
  }));
}

export function triggerJobKill(job, opts = {}) {
  if (!job.killPromise) {
    job.killPromise = killProcessTree(job.pid, {
      platform: job.platform || opts.platform || process.platform,
      killFn: job.killFn || opts.killFn || process.kill,
      spawnFn: job.spawnFn || opts.spawnFn || spawn,
      killGraceMs: opts.killGraceMs ?? job.killGraceMs,
      child: job.child,
    }).then((res) => { if (typeof job.onAfterKill === 'function') job.onAfterKill(res); return res; });
  }
  return job.killPromise;
}

export async function cancelJob(jobId, reason = 'cancelled', opts = {}) {
  const registry = opts.jobRegistry || defaultActiveJobs;
  const job = registry.get(jobId);
  if (!job) return { ok: false, error: 'job_not_found', job_id: jobId };
  job.cancelReason = job.cancelReason || reason;
  job.status = 'cancelling';
  const killResult = await triggerJobKill(job, opts);
  return { ok: true, job_id: jobId, pid: job.pid, reason: job.cancelReason, kill: killResult };
}

export async function killAllActiveJobs(reason = 'shutdown', opts = {}) {
  const registry = opts.jobRegistry || defaultActiveJobs;
  const results = await Promise.all([...registry.keys()].map((id) => cancelJob(id, reason, opts)));
  return { ok: true, count: results.length, killed: results };
}

function readAndValidateOutputFile(outPath, fsMod) {
  if (!fsMod.existsSync(outPath)) return { ok: false, details: ['Codex exited 0 without writing -o result.json'] };
  try {
    const parsed = JSON.parse(fsMod.readFileSync(outPath, 'utf8'));
    const v = validateReviewPayload(parsed);
    return v.valid ? { ok: true, value: v.value } : { ok: false, details: v.errors };
  } catch (err) {
    return { ok: false, details: [`Malformed JSON in result file: ${err?.message || err}`] };
  }
}

export function appendTelemetryReceipt(entry, opts = {}) {
  const fsMod = opts.fsMod || opts.fsImpl || fs;
  const { stateDir, pathMod } = resolvePolicyPaths(opts);
  try {
    fsMod.mkdirSync(stateDir, { recursive: true });
    fsMod.appendFileSync(pathMod.join(stateDir, 'codex-telemetry.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {}
}

export async function runCodexReview(params = {}, opts = {}) {
  const fsMod = opts.fsMod || fs;
  const spawnFn = opts.spawnFn || spawn;
  const killFn = opts.killFn || process.kill;
  const nowFn = opts.now || Date.now;
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const registry = opts.jobRegistry || defaultActiveJobs;
  const codexBin = opts.codexBin || 'codex';
  const maxConcurrent = Number.isFinite(opts.maxConcurrentJobs) && opts.maxConcurrentJobs >= 1 ? Math.floor(opts.maxConcurrentJobs) : MAX_CONCURRENT_JOBS;

  if (typeof params.prompt !== 'string' || !params.prompt.trim()) return { ok: false, error: 'invalid_prompt', message: 'prompt must be a non-empty string' };
  const access = evaluateRepoAccess(params.cwd, opts);
  if (!access.allowed) return { ok: false, error: access.code, message: access.reason, repo_access: access };

  const providerId = String(access.transport?.providerId || '').trim();
  if (providerId && !PROVIDER_ID_RE.test(providerId)) return { ok: false, error: 'invalid_provider_id', message: `Invalid model_provider '${providerId}'.`, repo_access: access };

  const filesCheck = validateFocusFiles(params.files, access.cwd, opts);
  if (!filesCheck.ok) return { ok: false, error: filesCheck.error, path: filesCheck.path, message: `Focus file resolves outside cwd: ${filesCheck.path}` };

  const { config } = readCodexConfig(opts);
  const modelCheck = validateModelId(params.model, config.model || DEFAULT_MODEL);
  if (!modelCheck.ok) {
    return { ok: false, error: 'invalid_model_id', model: modelCheck.model, message: `Invalid Codex model identifier: ${modelCheck.model}` };
  }
  const model = modelCheck.model;

  if (registry.size >= maxConcurrent) {
    return { ok: false, error: 'codex_concurrency_limit', message: `Maximum concurrent Codex reviews reached (${registry.size}/${maxConcurrent}).`, active_jobs: registry.size, max_concurrent_jobs: maxConcurrent };
  }
  if (!probeCodexBinary({ ...opts, codexBin }).available) {
    return { ok: false, error: 'codex_binary_missing', message: `Codex CLI binary '${codexBin}' is not available.`, repo_access: access };
  }

  const rawEffort = sanitizeEffortToken(params.reasoning_effort || config.model_reasoning_effort || DEFAULT_REASONING_EFFORT, DEFAULT_REASONING_EFFORT);
  const effort = VALID_EFFORTS.has(rawEffort) ? rawEffort : DEFAULT_REASONING_EFFORT;
  const timeoutMs = resolveEffectiveTimeoutMs(params.timeout_sec, opts);
  const jobId = opts.jobId || `cdx-${crypto.randomBytes(6).toString('hex')}`;
  const startedAt = nowFn();
  const tmpDir = fsMod.mkdtempSync(path.join(opts.tmpBaseDir || os.tmpdir(), `maga-codex-job-${jobId}-`));
  const outPath = path.join(tmpDir, 'result.json');
  const fullPrompt = buildCodexReviewPrompt(params.prompt, filesCheck.files);

  const rawArgs = ['exec', '-m', model];
  if (providerId) rawArgs.push('-c', `model_provider="${providerId}"`);
  rawArgs.push('-c', `model_reasoning_effort="${effort}"`, '-c', 'approval_policy="never"', '--sandbox', 'read-only', '--ephemeral', '--output-schema', opts.schemaPath || DEFAULT_REVIEW_SCHEMA_PATH, '--json', '-o', outPath, '-C', access.cwd, '--', '-');
  const spawnSpec = !opts.spawnFn || opts.resolveSpawnSpec ? resolveCodexSpawnSpec(codexBin, rawArgs, opts) : { command: codexBin, args: rawArgs, spawnOptsPatch: {} };
  const childEnv = opts.codexHome ? { ...env, CODEX_HOME: opts.codexHome } : { ...env };

  const jsonlAcc = createJsonlAccumulator();
  let stdoutLineBuf = '', stderrBuf = '', spawnError = null, timedOut = false, childExited = false, cleanupUnresolved = false, activeChild = null;
  const job = { jobId, pid: null, cwd: access.cwd, model, startedAt, status: 'running', cancelReason: null, killPromise: null, child: null, platform, killFn, spawnFn, killGraceMs: opts.killGraceMs, onAfterKill: null };
  registry.set(jobId, job);

  try {
    const exitInfo = await new Promise((resolve) => {
      let settled = false, timeoutHandle = null, postKillTimer = null;
      const done = (info) => {
        if (settled) return;
        settled = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (postKillTimer) clearTimeout(postKillTimer);
        resolve(info);
      };
      let child;
      try {
        child = spawnFn(spawnSpec.command, spawnSpec.args, { cwd: access.cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32', windowsHide: true, ...spawnSpec.spawnOptsPatch });
      } catch (err) { spawnError = err; return done({ code: null, signal: null }); }
      activeChild = child;
      job.child = child;
      job.pid = Number.isInteger(child?.pid) ? child.pid : null;
      if (job.pid) recordActivePid(jobId, { pid: job.pid, pgid: job.pid, serverPid: opts.serverPid ?? process.pid, startedAt, platform }, opts);
      job.onAfterKill = (killRes) => {
        if (killRes?.killed === false && !childExited) cleanupUnresolved = true;
        if (settled || postKillTimer) return;
        postKillTimer = setTimeout(() => { try { child?.stdout?.destroy?.(); } catch {} try { child?.stderr?.destroy?.(); } catch {} done({ code: null, signal: 'SIGKILL' }); }, 15);
      };
      if (child.stdin) { child.stdin.on?.('error', () => {}); try { child.stdin.end?.(fullPrompt, 'utf8'); } catch {} }
      child.stdout?.on?.('data', (chunk) => {
        stdoutLineBuf += String(chunk);
        const parts = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = parts.pop() || '';
        for (const p of parts) consumeJsonlEvent(p, jsonlAcc);
      });
      child.stderr?.on?.('data', (chunk) => { if (stderrBuf.length < 4096) stderrBuf += String(chunk).slice(0, 4096 - stderrBuf.length); });
      child.once?.('error', (err) => { spawnError = err; done({ code: null, signal: null }); });
      child.once?.('exit', () => { childExited = true; });
      child.once?.('close', (code, signal) => { childExited = true; if (stdoutLineBuf) { consumeJsonlEvent(stdoutLineBuf, jsonlAcc); stdoutLineBuf = ''; } done({ code, signal }); });
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        job.cancelReason = job.cancelReason || 'timeout';
        job.status = 'timed_out';
        void triggerJobKill(job, opts);
      }, timeoutMs);
    });

    const { usage } = finalizeJsonlAccumulator(jsonlAcc);
    const wallMs = Math.max(0, nowFn() - startedAt);
    const estimatedCostUsd = estimateCodexCostUsd(model, usage);
    const gitStat = collectGitStat(access.cwd, opts);
    const unresolvedNow = Boolean(cleanupUnresolved && !childExited);
    const fail = (error, extra = {}) => ({ ok: false, error, job_id: jobId, wall_ms: wallMs, usage, estimated_cost_usd: estimatedCostUsd, git_stat: gitStat, ...(unresolvedNow ? { cleanup_unresolved: true } : {}), ...extra });

    let result;
    if (spawnError) result = fail(spawnError.code === 'ENOENT' ? 'codex_binary_missing' : 'codex_spawn_failed', { message: redactMaskedOutput(spawnError.message || String(spawnError)) });
    else if (timedOut) result = fail('codex_timeout', { message: `Codex review timed out after ${timeoutMs}ms and process tree was terminated.` });
    else if (job.cancelReason) result = fail(job.cancelReason === 'mcp_disconnect' ? 'codex_aborted' : 'codex_cancelled', { reason: job.cancelReason });
    else if (exitInfo.code !== 0) result = fail('codex_exec_failed', { exit_code: exitInfo.code, signal: exitInfo.signal, stderr_excerpt: redactMaskedOutput(stderrBuf).slice(0, 500) });
    else {
      const checked = readAndValidateOutputFile(outPath, fsMod);
      result = checked.ok
        ? { ok: true, job_id: jobId, model, reasoning_effort: effort, ...checked.value, git_stat: gitStat, usage, estimated_cost_usd: estimatedCostUsd, wall_ms: wallMs, transport: access.transport }
        : fail('invalid_review_schema', { details: checked.details });
    }

    appendTelemetryReceipt({
      ts: new Date(nowFn()).toISOString(), kind: 'review', job_id: jobId, ok: result.ok, error: result.ok ? null : result.error,
      cwd: access.cwd, model, reasoning_effort: effort, provider_id: access.transport.providerId,
      is_third_party_relay: access.transport.isThirdPartyRelay, verdict: result.ok ? result.verdict : null,
      findings_count: result.ok ? result.findings.length : 0, wall_ms: result.wall_ms, usage: result.usage, estimated_cost_usd: result.estimated_cost_usd,
    }, opts);
    return result;
  } finally {
    if (cleanupUnresolved && !childExited && activeChild) {
      job.status = 'cleanup_unresolved';
      let lateCleaned = false;
      const lateClean = () => {
        if (lateCleaned) return;
        lateCleaned = true;
        registry.delete(jobId);
        removeActivePid(jobId, opts);
      };
      activeChild.once?.('exit', lateClean);
      activeChild.once?.('close', lateClean);
      if (childExited) lateClean();
    } else {
      registry.delete(jobId);
      removeActivePid(jobId, opts);
    }
    try { fsMod.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}
