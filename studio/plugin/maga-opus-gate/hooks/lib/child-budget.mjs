/**
 * Stateful Per-Child Polling Budget & Context-Pressure Guard for subagent sessions.
 * Standalone hook helper (Node built-ins + `./{git-landing,quota-probe,escalation,fleet-nudges}.mjs` only).
 *
 * - Stores compact numeric/boolean state in `pluginDataDir/child-budgets/<cid>.json`
 *   (outside parent's 32-file prune pool; pruned independently at 128 files / 24h)
 * - Uses `wx` lockfile + atomic tmp-rename for serialized updates; persists ZERO transcript text
 */
import fs from 'node:fs';
import path from 'node:path';
import { readTranscriptTailUtf8 } from './escalation.mjs';
import { estimateWaitCommandSeconds, getPromptContextTokens } from './fleet-nudges.mjs';
import { pruneDirFiles, readJsonSafe, sha1Short } from './git-landing.mjs';
import { writeAtomicJson } from './quota-probe.mjs';

export const CHILD_BUDGETS_SUBDIR = 'child-budgets';
export const CHILD_BUDGET_MAX_FILES = 128;
export const CHILD_BUDGET_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_CHILD_POLLS_SOFT = 10;
export const MAX_CHILD_POLLS_HARD = 15;
export const MAX_CHILD_POLL_EPISODE_MS = 25 * 60 * 1000;
export const CHILD_POLL_IDLE_GAP_MS = 10 * 60 * 1000;
export const CHILD_CTX_320K_TOKENS = 320_000;

const MAX_RECENT_DEDUP_KEYS = 24;
const LOCK_RETRY_MS = 15;
const LOCK_MAX_RETRIES = 100;
const STALE_LOCK_MS = 5000;
const NEUTRAL_CHILD_TOOLS = new Set(['update_focus', 'update_steps']);

const LOCK_SLEEP_BUF =
  typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSyncMs(ms) {
  if (!LOCK_SLEEP_BUF || ms <= 0) return;
  try {
    Atomics.wait(LOCK_SLEEP_BUF, 0, 0, ms);
  } catch {}
}

export function getChildBudgetPaths(pluginDataDir, cid) {
  const budgetsDir = path.join(pluginDataDir, CHILD_BUDGETS_SUBDIR);
  const safeName = path.basename(String(cid || ''));
  return {
    budgetsDir,
    stateFile: path.join(budgetsDir, `${safeName}.json`),
    lockFile: path.join(budgetsDir, `${safeName}.lock`),
  };
}

export function normalizeChildBudgetState(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawPoll = Number(src.pollCount);
  const rawStart = Number(src.episodeStartAt);
  const rawLastPoll = Number(src.lastPollAt);
  const rawActiveMs = Number(src.activePollMs);
  const recentKeys = Array.isArray(src.recentKeys)
    ? src.recentKeys.filter((k) => typeof k === 'string' && k.length > 0 && k.length <= 96).slice(-MAX_RECENT_DEDUP_KEYS)
    : [];
  return {
    pollCount: Number.isFinite(rawPoll) && rawPoll >= 0 ? Math.floor(rawPoll) : 0,
    episodeStartAt: Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart) : 0,
    lastPollAt: Number.isFinite(rawLastPoll) && rawLastPoll > 0 ? Math.floor(rawLastPoll) : 0,
    activePollMs: Number.isFinite(rawActiveMs) && rawActiveMs >= 0 ? Math.floor(rawActiveMs) : 0,
    softPollNudgeSent: Boolean(src.softPollNudgeSent),
    ctx320kSent: Boolean(src.ctx320kSent),
    recentKeys,
  };
}

export function isChildPollToolCall(toolName, args) {
  const name = String(toolName || '').trim().toLowerCase();
  if (name === 'manage_task') {
    const action = String(args?.Action ?? args?.action ?? '').trim().toLowerCase();
    return action === 'status';
  }
  if (name === 'run_command') {
    if (
      args?.IsDaemon === true ||
      args?.isDaemon === true ||
      String(args?.IsDaemon ?? args?.isDaemon ?? '').toLowerCase() === 'true'
    ) {
      return false;
    }
    const cmdLine = String(args?.CommandLine ?? args?.command ?? '').trim();
    if (!cmdLine) return false;
    return estimateWaitCommandSeconds(cmdLine) >= 30;
  }
  return false;
}

function buildDedupKey(event, toolName, args, payload) {
  const stepIdx = payload?.stepIdx;
  if (!Number.isInteger(stepIdx)) return '';
  let argsJson = '{}';
  try {
    argsJson = JSON.stringify(args && typeof args === 'object' ? args : {});
  } catch {}
  const argsHash = event === 'PreToolUse' ? sha1Short(argsJson).slice(0, 8) : '';
  return `${stepIdx}:${event}:${String(toolName || '').trim()}:${argsHash}`;
}

function recordDedupKey(state, key) {
  if (!key) return;
  if (!state.recentKeys.includes(key)) {
    state.recentKeys = state.recentKeys.concat(key).slice(-MAX_RECENT_DEDUP_KEYS);
  }
}

function withChildBudgetLock(lockFile, fn, fsModule = fs) {
  fsModule.mkdirSync(path.dirname(lockFile), { recursive: true });
  let acquired = false;
  for (let attempt = 0; attempt < LOCK_MAX_RETRIES; attempt += 1) {
    try {
      const fd = fsModule.openSync(lockFile, 'wx');
      acquired = true;
      try {
        fsModule.writeSync(fd, `${process.pid}\n`);
      } finally {
        fsModule.closeSync(fd);
      }
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = fsModule.statSync(lockFile);
        if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
          fsModule.rmSync(lockFile, { force: true });
          continue;
        }
      } catch {}
      sleepSyncMs(LOCK_RETRY_MS);
    }
  }
  if (!acquired) return null;
  try {
    return fn();
  } finally {
    try {
      fsModule.rmSync(lockFile, { force: true });
    } catch {}
  }
}

function readLatestChildContextTokens(transcriptPath, fsModule = fs) {
  if (!transcriptPath || typeof transcriptPath !== 'string' || !fsModule.existsSync(transcriptPath)) {
    return 0;
  }
  let text = '';
  try {
    text = readTranscriptTailUtf8(transcriptPath, fsModule);
  } catch {
    return 0;
  }
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      if (row && typeof row === 'object' && row.type === 'PLANNER_RESPONSE') {
        const tok = getPromptContextTokens(row);
        if (tok > 0) return tok;
      }
    } catch {}
  }
  return 0;
}

function persistChildState(budgetsDir, stateFile, state, now) {
  writeAtomicJson(stateFile, state);
  pruneDirFiles(budgetsDir, {
    maxFiles: CHILD_BUDGET_MAX_FILES,
    maxAgeMs: CHILD_BUDGET_MAX_AGE_MS,
    pruneNow: now,
  });
}

function buildPollBudgetDeny() {
  return {
    decision: 'deny',
    reason:
      '[MAGA Fleet · Subagent Poll Budget] Exceeded active polling budget in this episode (15 polls or 25m). ' +
      'End this turn and wait for background notification, or return the log path and check command to the parent session.',
  };
}

/**
 * Evaluate and persist per-child polling episode budget & PreInvocation soft nudges.
 * Returns null when allowed / no nudge needed; never denies non-poll tools.
 */
export function evaluateChildBudget(event, ctx, { fsModule = fs } = {}) {
  const { cid, pluginDataDir, toolName, args, payload } = ctx || {};
  if (!cid || !pluginDataDir) return null;
  const now = Number(ctx.now) > 0 ? Number(ctx.now) : Date.now();

  if (event === 'PreToolUse' && NEUTRAL_CHILD_TOOLS.has(String(toolName || '').trim())) {
    return null;
  }

  const { budgetsDir, stateFile, lockFile } = getChildBudgetPaths(pluginDataDir, cid);
  const dedupKey = buildDedupKey(event, toolName, args, payload);

  return withChildBudgetLock(
    lockFile,
    () => {
      const fileExists = fsModule.existsSync(stateFile);
      const rawState = fileExists ? readJsonSafe(stateFile, null, fsModule) : null;
      const state = normalizeChildBudgetState(rawState);
      const dedupHit = Boolean(dedupKey && state.recentKeys.includes(dedupKey));

      if (event === 'PreToolUse') {
        if (isChildPollToolCall(toolName, args)) {
          if (!dedupHit) {
            if (state.lastPollAt > 0 && now - state.lastPollAt > CHILD_POLL_IDLE_GAP_MS) {
              state.pollCount = 0;
              state.episodeStartAt = 0;
              state.lastPollAt = 0;
              state.activePollMs = 0;
              state.softPollNudgeSent = false;
            }
            if (state.pollCount === 0 || state.episodeStartAt <= 0) {
              state.episodeStartAt = now;
              state.activePollMs = 0;
            } else if (state.lastPollAt > 0) {
              const gap = Math.max(0, now - state.lastPollAt);
              state.activePollMs += Math.min(CHILD_POLL_IDLE_GAP_MS, gap);
            }
            state.lastPollAt = now;
            state.pollCount += 1;
            recordDedupKey(state, dedupKey);
            persistChildState(budgetsDir, stateFile, state, now);
          }
          if (
            state.pollCount >= MAX_CHILD_POLLS_HARD ||
            state.activePollMs >= MAX_CHILD_POLL_EPISODE_MS
          ) {
            return buildPollBudgetDeny();
          }
          return null;
        }

        if (!dedupHit) {
          const hadEpisode =
            state.pollCount > 0 ||
            state.episodeStartAt > 0 ||
            state.lastPollAt > 0 ||
            state.activePollMs > 0 ||
            state.softPollNudgeSent;
          const corruptExisting = fileExists && rawState === null;
          state.pollCount = 0;
          state.episodeStartAt = 0;
          state.lastPollAt = 0;
          state.activePollMs = 0;
          state.softPollNudgeSent = false;
          recordDedupKey(state, dedupKey);
          if (hadEpisode || corruptExisting || (dedupKey && fileExists)) {
            persistChildState(budgetsDir, stateFile, state, now);
          }
        }
        return null;
      }

      if (event === 'PreInvocation') {
        if (dedupHit) return null;
        const episodeActive = !(state.lastPollAt > 0 && now - state.lastPollAt > CHILD_POLL_IDLE_GAP_MS);

        if (episodeActive && state.pollCount >= MAX_CHILD_POLLS_SOFT && !state.softPollNudgeSent) {
          state.softPollNudgeSent = true;
          recordDedupKey(state, dedupKey);
          persistChildState(budgetsDir, stateFile, state, now);
          return {
            injectSteps: [
              {
                systemMessage: {
                  systemMessage:
                    `[MAGA Fleet · Subagent Poll Budget] This subagent has polled ${state.pollCount} times in the current episode (limit: 15 polls or 25m). ` +
                    'Stop polling; end this turn to wait for background completion or return the log path and check command to the parent session.',
                },
              },
            ],
          };
        }

        if (!state.ctx320kSent) {
          const latestTokens = readLatestChildContextTokens(payload?.transcriptPath, fsModule);
          if (latestTokens >= CHILD_CTX_320K_TOKENS) {
            state.ctx320kSent = true;
            recordDedupKey(state, dedupKey);
            persistChildState(budgetsDir, stateFile, state, now);
            return {
              injectSteps: [
                {
                  systemMessage: {
                    systemMessage:
                      `[MAGA Fleet · Subagent Context ${Math.round(latestTokens / 1000)}k] Subagent context reached ${Math.round(latestTokens / 1000)}k (>=320k). ` +
                      'Wrap up current checks and return a concise summary with modified files, observed results, and any remaining commands to the parent session.',
                  },
                },
              ],
            };
          }
        }
      }

      return null;
    },
    fsModule
  );
}
