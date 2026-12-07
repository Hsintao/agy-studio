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
  evaluateRepoAccess,
  readCodexConfig,
  redactMaskedOutput,
  resolvePolicyPaths,
} from './codex-policy.mjs';

export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_KILL_GRACE_MS = 1500;
export const DEFAULT_MODEL = 'gpt-5.4';
export const DEFAULT_REASONING_EFFORT = 'high';

const VALID_VERDICTS = new Set(['APPROVE', 'REVISE', 'HOLD']);
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2']);
const VALID_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const ROOT_KEYS = new Set(['verdict', 'summary', 'findings', 'commands_run']);
const FINDING_KEYS = new Set(['severity', 'line_range', 'title', 'failure_scenario', 'minimal_fix']);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REVIEW_SCHEMA_PATH = path.join(__dirname, 'review-schema.json');
export const defaultActiveJobs = new Map();

const isPlainObject = (val) => Boolean(val) && typeof val === 'object' && !Array.isArray(val);
const sanitizeCliToken = (val, fallback) => String(val || '').replace(/[\r\n"'`\\]/g, '').trim() || fallback;

export function resolveEffectiveTimeoutMs(timeoutSec, opts = {}) {
  if (Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0) return Math.max(10, Math.round(opts.timeoutMs));
  const sec = Number(timeoutSec);
  if (!Number.isFinite(sec) || sec <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(sec * 1000)));
}

export function buildCodexReviewPrompt(userPrompt, files = []) {
  const cleanPrompt = String(userPrompt || '').trim();
  const focusFiles = Array.isArray(files)
    ? files.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 64)
    : [];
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
  for (const key of Object.keys(obj)) {
    if (!ROOT_KEYS.has(key)) errors.push(`Unexpected root property: ${key}`);
  }
  for (const reqKey of ROOT_KEYS) {
    if (!(reqKey in obj)) errors.push(`Missing required root property: ${reqKey}`);
  }
  if (!VALID_VERDICTS.has(obj.verdict)) errors.push(`Invalid verdict '${String(obj.verdict)}'`);
  if (typeof obj.summary !== 'string' || !obj.summary.trim()) errors.push('summary must be a non-empty string');

  if (!Array.isArray(obj.findings)) {
    errors.push('findings must be an array');
  } else {
    obj.findings.forEach((item, idx) => {
      if (!isPlainObject(item)) {
        errors.push(`findings[${idx}] must be an object`);
        return;
      }
      for (const key of Object.keys(item)) {
        if (!FINDING_KEYS.has(key)) errors.push(`findings[${idx}] has unexpected property: ${key}`);
      }
      for (const reqKey of FINDING_KEYS) {
        if (!(reqKey in item)) errors.push(`findings[${idx}] missing required property: ${reqKey}`);
      }
      if (!VALID_SEVERITIES.has(item.severity)) errors.push(`findings[${idx}].severity must be P0 | P1 | P2`);
      for (const strKey of ['line_range', 'title', 'failure_scenario', 'minimal_fix']) {
        if (typeof item[strKey] !== 'string' || !item[strKey].trim()) {
          errors.push(`findings[${idx}].${strKey} must be a non-empty string`);
        }
      }
    });
  }
  if (!Array.isArray(obj.commands_run) || obj.commands_run.some((c) => typeof c !== 'string')) {
    errors.push('commands_run must be an array of strings');
  }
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
  const m = String(model || '').toLowerCase();
  const rates = m.includes('astra')
    ? { uncachedInput: 8.0, cachedInput: 0.8, output: 40.0 }
    : { uncachedInput: 2.0, cachedInput: 0.2, output: 10.0 };
  const input = Math.max(0, Number(usage.input_tokens) || 0);
  const cached = Math.min(input, Math.max(0, Number(usage.cached_input_tokens) || 0));
  const uncached = Math.max(0, input - cached);
  const output = Math.max(0, Number(usage.output_tokens) || 0);
  const usd = (uncached * rates.uncachedInput + cached * rates.cachedInput + output * rates.output) / 1_000_000;
  return Number(usd.toFixed(6));
}

function extractUsageFromEvent(ev) {
  const raw = ev?.usage || ev?.response?.usage || ev?.token_usage || null;
  if (!raw || typeof raw !== 'object') return null;
  const input = Number(raw.input_tokens ?? raw.prompt_tokens ?? 0);
  const cached = Number(raw.cached_input_tokens ?? raw.input_tokens_details?.cached_tokens ?? 0);
  const output = Number(raw.output_tokens ?? raw.completion_tokens ?? 0);
  const reasoning = Number(raw.reasoning_output_tokens ?? raw.output_tokens_details?.reasoning_tokens ?? 0);
  if (![input, cached, output, reasoning].some((n) => Number.isFinite(n) && n > 0)) return null;
  return {
    input_tokens: Number.isFinite(input) ? Math.max(0, Math.round(input)) : 0,
    cached_input_tokens: Number.isFinite(cached) ? Math.max(0, Math.round(cached)) : 0,
    output_tokens: Number.isFinite(output) ? Math.max(0, Math.round(output)) : 0,
    reasoning_output_tokens: Number.isFinite(reasoning) ? Math.max(0, Math.round(reasoning)) : 0,
  };
}

export function probeCodexBinary(opts = {}) {
  const codexBin = opts.codexBin || 'codex';
  if (typeof opts.checkBinaryFn === 'function') return opts.checkBinaryFn(codexBin, opts);
  const execFn = opts.execFileSyncFn || execFileSync;
  try {
    const out = execFn(codexBin, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { available: true, bin: codexBin, version: String(out || '').trim().split(/\r?\n/)[0] || 'unknown' };
  } catch (err) {
    return { available: false, bin: codexBin, version: null, error: String(err?.code || err?.message || 'codex_binary_missing') };
  }
}

export function collectGitStat(cwd, opts = {}) {
  const execFn = opts.execFileSyncFn || execFileSync;
  const execOpts = { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] };
  try {
    execFn('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], execOpts);
  } catch {
    return { is_git_repo: false, status_short: '', diff_stat: '' };
  }
  let statusShort = '';
  let diffStat = '';
  try {
    statusShort = String(execFn('git', ['-C', cwd, 'status', '--short'], execOpts) || '').trim().slice(0, 4000);
  } catch {}
  try {
    diffStat = String(execFn('git', ['-C', cwd, 'diff', '--stat'], execOpts) || '').trim().slice(0, 4000);
  } catch {}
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
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const done = (detail) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(detail);
      };
      try {
        const killer = spawnFn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer?.once?.('close', (code) => done({ killed: true, method: 'taskkill', code }));
        killer?.once?.('error', () => {
          try {
            killFn(pid, 'SIGTERM');
          } catch {}
          done({ killed: true, method: 'kill_fallback' });
        });
        timer = setTimeout(() => done({ killed: true, method: 'taskkill_timeout' }), Math.max(200, graceMs));
      } catch {
        try {
          killFn(pid, 'SIGTERM');
        } catch {}
        done({ killed: true, method: 'kill_fallback' });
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
      try {
        killFn(-pid, sig);
        return 'group';
      } catch (err) {
        if (err?.code === 'ESRCH') return 'gone';
        try {
          killFn(pid, sig);
          return 'pid';
        } catch (err2) {
          return err2?.code === 'ESRCH' ? 'gone' : 'failed';
        }
      }
    };

    if (sendGroupOrPid('SIGTERM') === 'gone') {
      finish({ killed: true, method: 'already_exited' });
      return;
    }
    timer = setTimeout(() => {
      const res = sendGroupOrPid('SIGKILL');
      finish({ killed: true, method: res === 'gone' ? 'sigterm_group' : 'sigkill_escalation' });
    }, graceMs);
  });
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

function triggerJobKill(job, opts = {}) {
  if (!job.killPromise) {
    job.killPromise = killProcessTree(job.pid, {
      platform: job.platform || opts.platform || process.platform,
      killFn: job.killFn || opts.killFn || process.kill,
      spawnFn: job.spawnFn || opts.spawnFn || spawn,
      killGraceMs: opts.killGraceMs ?? job.killGraceMs,
      child: job.child,
    }).then((res) => {
      if (typeof job.onAfterKill === 'function') job.onAfterKill();
      return res;
    });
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
  if (!fsMod.existsSync(outPath)) {
    return { ok: false, details: ['Codex exited 0 without writing -o result.json'] };
  }
  let parsed;
  try {
    parsed = JSON.parse(fsMod.readFileSync(outPath, 'utf8'));
  } catch (err) {
    return { ok: false, details: [`Malformed JSON in result file: ${err?.message || err}`] };
  }
  const validation = validateReviewPayload(parsed);
  return validation.valid ? { ok: true, value: validation.value } : { ok: false, details: validation.errors };
}

function appendTelemetryReceipt(entry, opts = {}) {
  const fsMod = opts.fsMod || fs;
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

  if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
    return { ok: false, error: 'invalid_prompt', message: 'prompt must be a non-empty string' };
  }

  // Enforce relay repository allowlist BEFORE probing or spawning codex.
  const access = evaluateRepoAccess(params.cwd, opts);
  if (!access.allowed) {
    return { ok: false, error: access.code, message: access.reason, repo_access: access };
  }

  const binProbe = probeCodexBinary({ ...opts, codexBin });
  if (!binProbe.available) {
    return {
      ok: false,
      error: 'codex_binary_missing',
      message: `Codex CLI binary '${codexBin}' is not available (${binProbe.error || 'not found'}).`,
      repo_access: access,
    };
  }

  const { config } = readCodexConfig(opts);
  const model = sanitizeCliToken(params.model || config.model || DEFAULT_MODEL, DEFAULT_MODEL);
  const rawEffort = sanitizeCliToken(
    params.reasoning_effort || config.model_reasoning_effort || DEFAULT_REASONING_EFFORT,
    DEFAULT_REASONING_EFFORT
  ).toLowerCase();
  const effort = VALID_EFFORTS.has(rawEffort) ? rawEffort : DEFAULT_REASONING_EFFORT;
  const timeoutMs = resolveEffectiveTimeoutMs(params.timeout_sec, opts);
  const jobId = opts.jobId || `cdx-${crypto.randomBytes(6).toString('hex')}`;
  const startedAt = nowFn();

  const schemaPath = opts.schemaPath || DEFAULT_REVIEW_SCHEMA_PATH;
  const tmpDir = fsMod.mkdtempSync(path.join(opts.tmpBaseDir || os.tmpdir(), `maga-codex-job-${jobId}-`));
  const outPath = path.join(tmpDir, 'result.json');
  const args = [
    'exec', '-m', model,
    '-c', `model_reasoning_effort="${effort}"`,
    '-c', 'approval_policy="never"',
    '--sandbox', 'read-only',
    '--ephemeral',
    '--output-schema', schemaPath,
    '--json',
    '-o', outPath,
    '-C', access.cwd,
    buildCodexReviewPrompt(params.prompt, params.files),
  ];

  const childEnv = { ...env };
  if (opts.codexHome) childEnv.CODEX_HOME = opts.codexHome;

  const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 };
  let lastAnyUsage = null;
  let turnUsageCount = 0;
  let stdoutLineBuf = '';
  let stderrBuf = '';
  let spawnError = null;
  let timedOut = false;

  const job = {
    jobId,
    pid: null,
    cwd: access.cwd,
    model,
    startedAt,
    status: 'running',
    cancelReason: null,
    killPromise: null,
    child: null,
    platform,
    killFn,
    spawnFn,
    killGraceMs: opts.killGraceMs,
    onAfterKill: null,
  };
  registry.set(jobId, job);

  const consumeJsonlLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const ev = JSON.parse(trimmed);
      const u = extractUsageFromEvent(ev);
      if (u) {
        lastAnyUsage = u;
        if (ev?.type === 'turn.completed') {
          turnUsageCount += 1;
          usage.input_tokens += u.input_tokens;
          usage.cached_input_tokens += u.cached_input_tokens;
          usage.output_tokens += u.output_tokens;
          usage.reasoning_output_tokens += u.reasoning_output_tokens;
        }
      }
      // Discard all reasoning / thinking / CoT fields immediately (I12).
    } catch {}
  };

  try {
    const exitInfo = await new Promise((resolve) => {
      let settled = false;
      let timeoutHandle = null;
      let postKillTimer = null;
      const done = (info) => {
        if (settled) return;
        settled = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (postKillTimer) clearTimeout(postKillTimer);
        resolve(info);
      };

      let child;
      try {
        child = spawnFn(codexBin, args, {
          cwd: access.cwd,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: platform !== 'win32',
          windowsHide: true,
        });
      } catch (err) {
        spawnError = err;
        done({ code: null, signal: null });
        return;
      }

      job.child = child;
      job.pid = Number.isInteger(child?.pid) ? child.pid : null;
      job.onAfterKill = () => {
        if (settled || postKillTimer) return;
        postKillTimer = setTimeout(() => {
          try { child?.stdout?.destroy?.(); } catch {}
          try { child?.stderr?.destroy?.(); } catch {}
          done({ code: null, signal: 'SIGKILL' });
        }, 15);
      };

      child.stdout?.on?.('data', (chunk) => {
        stdoutLineBuf += String(chunk);
        const parts = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = parts.pop() || '';
        for (const p of parts) consumeJsonlLine(p);
      });
      child.stderr?.on?.('data', (chunk) => {
        if (stderrBuf.length < 4096) stderrBuf += String(chunk).slice(0, 4096 - stderrBuf.length);
      });
      child.once?.('error', (err) => {
        spawnError = err;
        done({ code: null, signal: null });
      });
      child.once?.('close', (code, signal) => {
        if (stdoutLineBuf) {
          consumeJsonlLine(stdoutLineBuf);
          stdoutLineBuf = '';
        }
        done({ code, signal });
      });

      timeoutHandle = setTimeout(() => {
        timedOut = true;
        job.cancelReason = job.cancelReason || 'timeout';
        job.status = 'timed_out';
        void triggerJobKill(job, opts);
      }, timeoutMs);
    });

    if (turnUsageCount === 0 && lastAnyUsage) Object.assign(usage, lastAnyUsage);
    const wallMs = Math.max(0, nowFn() - startedAt);
    const estimatedCostUsd = estimateCodexCostUsd(model, usage);
    const gitStat = collectGitStat(access.cwd, opts);
    const fail = (error, extra = {}) => ({
      ok: false,
      error,
      job_id: jobId,
      wall_ms: wallMs,
      usage,
      estimated_cost_usd: estimatedCostUsd,
      git_stat: gitStat,
      ...extra,
    });

    let result;
    if (spawnError) {
      result = fail(spawnError.code === 'ENOENT' ? 'codex_binary_missing' : 'codex_spawn_failed', {
        message: redactMaskedOutput(spawnError.message || String(spawnError)),
      });
    } else if (timedOut) {
      result = fail('codex_timeout', { message: `Codex review timed out after ${timeoutMs}ms and process tree was terminated.` });
    } else if (job.cancelReason) {
      result = fail(job.cancelReason === 'mcp_disconnect' ? 'codex_aborted' : 'codex_cancelled', { reason: job.cancelReason });
    } else if (exitInfo.code !== 0) {
      result = fail('codex_exec_failed', {
        exit_code: exitInfo.code,
        signal: exitInfo.signal,
        stderr_excerpt: redactMaskedOutput(stderrBuf).slice(0, 500),
      });
    } else {
      const checked = readAndValidateOutputFile(outPath, fsMod);
      result = checked.ok
        ? {
            ok: true,
            job_id: jobId,
            model,
            reasoning_effort: effort,
            ...checked.value,
            git_stat: gitStat,
            usage,
            estimated_cost_usd: estimatedCostUsd,
            wall_ms: wallMs,
            transport: access.transport,
          }
        : fail('invalid_review_schema', { details: checked.details });
    }

    appendTelemetryReceipt(
      {
        ts: new Date(nowFn()).toISOString(),
        job_id: jobId,
        ok: result.ok,
        error: result.ok ? null : result.error,
        cwd: access.cwd,
        model,
        reasoning_effort: effort,
        provider_id: access.transport.providerId,
        is_third_party_relay: access.transport.isThirdPartyRelay,
        verdict: result.ok ? result.verdict : null,
        findings_count: result.ok ? result.findings.length : 0,
        wall_ms: result.wall_ms,
        usage: result.usage,
        estimated_cost_usd: result.estimated_cost_usd,
      },
      opts
    );
    return result;
  } finally {
    registry.delete(jobId);
    try {
      fsMod.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}
