/**
 * AGY Studio Codex Quota & Telemetry Summary.
 * Pure Node built-ins + sibling ./codex-policy.mjs & ./codex-runner.mjs only (I5).
 * Probes official ChatGPT quota via `codex app-server --stdio` (never on third-party relays)
 * and summarizes local `codex-telemetry.jsonl` (max 2MB tail read, fail-soft).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { resolvePolicyPaths } from './codex-policy.mjs';
import { killProcessTree, resolveCodexSpawnSpec } from './codex-runner.mjs';

const MAX_TELEMETRY_READ_BYTES = 2 * 1024 * 1024;
const roundUsd = (n) => Number((Number.isFinite(n) ? n : 0).toFixed(6));

function parseRateLimitWindow(win) {
  if (!win || typeof win !== 'object') return null;
  const usedRaw = Number(win.usedPercent);
  if (!Number.isFinite(usedRaw)) return null;
  const usedPercent = Math.max(0, Math.min(100, usedRaw));
  const remainingPct = Math.max(0, Math.min(100, 100 - usedPercent));
  const winMins = Number(win.windowDurationMins);
  const resets = Number(win.resetsAt);
  return {
    usedPercent,
    remainingPct,
    windowDurationMins: Number.isFinite(winMins) ? winMins : null,
    resetsAt: Number.isFinite(resets) ? resets : null,
  };
}

function emptyQuotaResult(reason, extra = {}) {
  return {
    available: false,
    reason,
    accountType: null,
    planType: null,
    primary: null,
    secondary: null,
    credits: null,
    ...extra,
  };
}

/**
 * Probe official ChatGPT rate limits via `codex app-server --stdio`.
 * Short-circuits immediately when `transport.isThirdPartyRelay === true`.
 */
export async function probeOfficialCodexQuota({
  timeoutMs = 4000,
  transport = null,
  spawnFn = spawn,
  env = process.env,
  codexBin = null,
  platform = process.platform,
  fsImpl = fs,
  fsMod,
  codexHome,
  killFn = process.kill,
  killGraceMs = 200,
  signal = null,
} = {}) {
  if (transport?.isThirdPartyRelay === true) {
    return emptyQuotaResult('third_party_relay', { accountType: 'apiKey' });
  }
  if (signal?.aborted) {
    return emptyQuotaResult('aborted');
  }

  const fsUse = fsImpl || fsMod || fs;
  const bin = codexBin || 'codex';
  const spawnSpec = resolveCodexSpawnSpec(bin, ['app-server', '--stdio'], { env, platform, fsMod: fsUse });
  const childEnv = codexHome ? { ...env, CODEX_HOME: codexHome } : { ...env };

  let child;
  try {
    child = spawnFn(spawnSpec.command, spawnSpec.args, {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: platform !== 'win32',
      windowsHide: true,
      ...spawnSpec.spawnOptsPatch,
    });
  } catch (err) {
    return emptyQuotaResult(err?.code === 'ENOENT' ? 'binary_missing' : 'probe_error');
  }

  let accountMsg = null;
  let rateMsg = null;
  let initSentFollowups = false;
  let lineBuf = '';
  const stdoutDecoder = new StringDecoder('utf8');
  let finished = false;
  let childClosed = false;
  let timer = null;
  let killPromise = null;

  const ensureKilled = () => {
    if (!killPromise && !childClosed && Number.isInteger(child?.pid) && child.pid > 0) {
      killPromise = killProcessTree(child.pid, { platform, killFn, spawnFn, killGraceMs, child });
    }
    return killPromise || Promise.resolve();
  };

  let onAbort = null;
  const outcome = await new Promise((resolve) => {
    const settle = (res) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener?.('abort', onAbort);
      resolve(res);
    };

    onAbort = () => {
      settle(emptyQuotaResult('aborted'));
      try { child.stdin?.end?.(); } catch {}
      void ensureKilled();
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });

    const writeMsg = (obj) => {
      try { child.stdin?.write?.(`${JSON.stringify(obj)}\n`); } catch {}
    };

    const tryFinalize = (force = false) => {
      if (!force && (!accountMsg || !rateMsg)) return;
      if (!accountMsg && !rateMsg) return settle(emptyQuotaResult('probe_error'));
      const acct = accountMsg?.result?.account || null;
      const rateErrMsg = String(rateMsg?.error?.message || '');
      if (acct?.type === 'apiKey' || /chatgpt auth/i.test(rateErrMsg)) {
        return settle(emptyQuotaResult('api_key_auth', { accountType: 'apiKey' }));
      }
      if (!rateMsg || rateMsg.error) {
        const reason = /account auth/i.test(rateErrMsg) || acct === null ? 'auth_required' : 'probe_error';
        return settle(emptyQuotaResult(reason, { accountType: acct?.type || null }));
      }
      const res = rateMsg.result || {};
      const snap = res.rateLimits || res.rateLimitsByLimitId?.codex || res;
      const creditsRaw = snap?.credits;
      const credits = creditsRaw && typeof creditsRaw === 'object'
        ? { hasCredits: Boolean(creditsRaw.hasCredits), unlimited: Boolean(creditsRaw.unlimited), balance: creditsRaw.balance ?? null }
        : null;
      settle({
        available: true,
        reason: 'ok',
        accountType: acct?.type || 'chatgpt',
        planType: snap?.planType ?? acct?.planType ?? null,
        primary: parseRateLimitWindow(snap?.primary),
        secondary: parseRateLimitWindow(snap?.secondary),
        credits,
      });
    };

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.id === 1) {
        if (msg.error) return settle(emptyQuotaResult('probe_error'));
        if (!initSentFollowups) {
          initSentFollowups = true;
          writeMsg({ jsonrpc: '2.0', id: 2, method: 'account/read', params: { refreshToken: false } });
          writeMsg({ jsonrpc: '2.0', id: 3, method: 'account/rateLimits/read', params: {} });
        }
        return;
      }
      if (msg.id === 2) { accountMsg = msg; tryFinalize(false); return; }
      if (msg.id === 3) { rateMsg = msg; tryFinalize(false); }
    };

    child.stdin?.on?.('error', () => {});
    child.stdout?.on?.('data', (chunk) => {
      lineBuf += typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() || '';
      for (const p of parts) handleLine(p);
    });
    child.once?.('error', (err) => settle(emptyQuotaResult(err?.code === 'ENOENT' ? 'binary_missing' : 'probe_error')));
    child.once?.('close', () => {
      childClosed = true;
      lineBuf += stdoutDecoder.end();
      if (lineBuf) { handleLine(lineBuf); lineBuf = ''; }
      tryFinalize(true);
    });

    if (signal?.aborted) return onAbort();
    timer = setTimeout(() => settle(emptyQuotaResult('timeout')), Math.max(25, Number(timeoutMs) || 4000));
    writeMsg({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'maga-codex', version: '1.0.0' } } });
  });

  try { child.stdin?.end?.(); } catch {}
  await ensureKilled();
  return outcome;
}

function readTelemetryTailUtf8(filePath, fsUse) {
  if (typeof fsUse.statSync === 'function' && typeof fsUse.openSync === 'function' && typeof fsUse.readSync === 'function' && typeof fsUse.closeSync === 'function') {
    const stat = fsUse.statSync(filePath);
    if (stat.size > MAX_TELEMETRY_READ_BYTES) {
      const fd = fsUse.openSync(filePath, 'r');
      try {
        const buf = Buffer.allocUnsafe(MAX_TELEMETRY_READ_BYTES);
        const bytesRead = fsUse.readSync(fd, buf, 0, MAX_TELEMETRY_READ_BYTES, stat.size - MAX_TELEMETRY_READ_BYTES);
        const raw = buf.subarray(0, bytesRead).toString('utf8');
        const nl = raw.indexOf('\n');
        return nl === -1 ? '' : raw.slice(nl + 1);
      } finally {
        try { fsUse.closeSync(fd); } catch {}
      }
    }
  }
  return fsUse.readFileSync(filePath, 'utf8');
}

/** Summarize local `codex-telemetry.jsonl` across review/exec/resume runs. */
export function summarizeCodexTelemetry({ stateDir, windowDays = 7, nowMs = Date.now(), fsImpl = fs, fsMod, env = process.env, homeDir, platform } = {}) {
  const fsUse = fsImpl || fsMod || fs;
  const resolved = resolvePolicyPaths({ stateDir, env, homeDir, platform });
  const telemetryPath = resolved.pathMod.join(resolved.stateDir, 'codex-telemetry.jsonl');

  const empty = {
    ok: true,
    totalRuns: 0,
    last7dRuns: 0,
    reviewRuns: 0,
    execRuns: 0,
    resumeRuns: 0,
    totalEstimatedUsd: 0,
    last7dEstimatedUsd: 0,
    todayEstimatedUsd: 0,
    lastRunAt: null,
    lastModel: null,
    lastProvider: null,
  };

  try {
    if (!fsUse.existsSync(telemetryPath)) return empty;
    const raw = readTelemetryTailUtf8(telemetryPath, fsUse);
    if (!raw) return empty;

    const refNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    const d = new Date(refNow);
    const todayStartMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Number.isFinite(Number(windowDays)) && Number(windowDays) > 0 ? Number(windowDays) : 7;
    const windowStartMs = refNow - days * 86_400_000;

    let totalRuns = 0, last7dRuns = 0, reviewRuns = 0, execRuns = 0, resumeRuns = 0;
    let totalUsd = 0, last7dUsd = 0, todayUsd = 0;
    let lastRunMs = -Infinity, lastRunAt = null, lastModel = null, lastProvider = null;

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry;
      try { entry = JSON.parse(trimmed); } catch { continue; }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

      totalRuns += 1;
      const kind = typeof entry.kind === 'string' ? entry.kind : 'review';
      if (kind === 'exec') execRuns += 1;
      else if (kind === 'resume') resumeRuns += 1;
      else reviewRuns += 1;

      const cost = Number(entry.estimated_cost_usd);
      const validCost = Number.isFinite(cost) && cost >= 0 ? cost : 0;
      totalUsd += validCost;

      const tsMs = typeof entry.ts === 'string' && entry.ts.trim() ? Date.parse(entry.ts) : NaN;
      if (Number.isFinite(tsMs)) {
        if (tsMs >= windowStartMs) { last7dRuns += 1; last7dUsd += validCost; }
        if (tsMs >= todayStartMs) todayUsd += validCost;
        if (tsMs >= lastRunMs) {
          lastRunMs = tsMs;
          lastRunAt = entry.ts;
          lastModel = typeof entry.model === 'string' ? entry.model : lastModel;
          lastProvider = typeof entry.provider_id === 'string' ? entry.provider_id : typeof entry.provider === 'string' ? entry.provider : lastProvider;
        }
      } else if (lastRunMs === -Infinity) {
        if (typeof entry.model === 'string') lastModel = entry.model;
        if (typeof entry.provider_id === 'string') lastProvider = entry.provider_id;
      }
    }

    return {
      ok: true,
      totalRuns,
      last7dRuns,
      reviewRuns,
      execRuns,
      resumeRuns,
      totalEstimatedUsd: roundUsd(totalUsd),
      last7dEstimatedUsd: roundUsd(last7dUsd),
      todayEstimatedUsd: roundUsd(todayUsd),
      lastRunAt,
      lastModel,
      lastProvider,
    };
  } catch {
    return empty;
  }
}
